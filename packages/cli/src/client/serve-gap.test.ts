import { describe, expect, it } from "vitest";

import { RingBuffer } from "../serve/buffer.ts";
import { envelopeFrame, gapFrame } from "../serve/frames.ts";
import { frame, scripted, sse, virtualClock } from "../test-helpers/client.ts";
import { ev } from "../test-helpers/watch.ts";
import { decodeCursor, encodeCursor, resume } from "../watch/cursor.ts";
import { pollEvents } from "./poll.ts";
import type { EventSourceConfig } from "./source.ts";
import { waitForEvents } from "./wait.ts";

const serve: EventSourceConfig = { kind: "serve", url: "http://127.0.0.1:7391", token: "" };
const T0 = Date.parse("2026-11-09T00:00:00Z");
const serveOptions = (fetch: typeof globalThis.fetch) => {
  const clock = virtualClock();
  return { source: serve, fetch, sleep: clock.sleep, now: clock.now };
};

/**
 * Owner A is busy and owner B is quiet, so every buffered id carries B's old sort key (the
 * earliest owner's). Two of five events were evicted, so the floor is past B's key.
 */
function quietOwnerServe() {
  const buffer = new RingBuffer({ maxEvents: 3, maxAgeMs: 60_000, floorMs: T0 });
  const bSk = String(T0 + 100);
  const push = (n: number) => buffer.push(ev(`e${n}`, n), bSk, T0 + n);
  for (const n of [1, 2, 3, 4, 5]) push(n);
  const clock = virtualClock();
  // `serve`'s stream handler: a gap frame, or the replay after the cursor.
  const relay = scripted((_url, call) => {
    const after = decodeCursor(relay.calls[call - 1]!.headers["last-event-id"]!);
    const replay = buffer.replay(after);
    return sse(
      ...(replay.gap ? [gapFrame(buffer.head!)] : []),
      ...replay.entries.map((entry) => envelopeFrame(entry)),
    );
  });
  const options = { source: serve, fetch: relay.fetch, sleep: clock.sleep, now: clock.now };
  const before = encodeCursor({ sk: String(T0 + 500), seen: [] });
  return { buffer, push, options, before, bSk };
}

describe("resuming a serve gap with several owners", () => {
  it("waitForEvents returns the gap checkpoint, so resuming gets no gap", async () => {
    const { push, options, before, bSk, buffer } = quietOwnerServe();
    const gapped = await waitForEvents({ ...options, after: before, settleMs: 0 });
    expect(gapped).toMatchObject({ gap: true, events: [] });
    expect(decodeCursor(gapped.cursor)).toEqual({ sk: bSk, seen: ["e5"], times: [T0 + 5000] });
    // The stale sort key alone is still below the floor: it is the delivery id that resumes.
    expect(buffer.replay({ sk: bSk, seen: [] }).gap).toBe(true);
    push(6);
    const resumed = await waitForEvents({ ...options, after: gapped.cursor, settleMs: 0 });
    expect(resumed).toMatchObject({ gap: false, timedOut: false });
    expect(resumed.events.map((event) => event.id)).toEqual(["e6"]);
  });

  it("pollEvents yields the checkpoint as the cursor", async () => {
    const { push, options, before } = quietOwnerServe();
    const first = await pollEvents({ ...options, after: before }).next();
    expect(first.value).toMatchObject({ gap: true, events: [] });
    const { cursor } = first.value as { cursor: string };
    expect(decodeCursor(cursor).seen).toEqual(["e5"]);
    push(6);
    const polling = pollEvents({ ...options, after: cursor });
    const second = await polling.next();
    expect(second.value).toMatchObject({ gap: false, events: [{ id: "e6" }] });
    await polling.return(undefined);
  });
});

describe("a live gap", () => {
  const start = encodeCursor({ sk: String(T0 + 500), seen: [] });

  it("does not hide the page's events when the gap frame arrives in the same chunk", async () => {
    const buffer = new RingBuffer({ maxEvents: 10, maxAgeMs: 60_000, floorMs: T0 });
    buffer.push(ev("e1", 1), "s1", T0);
    const head = buffer.head!;
    const entry = buffer.push(ev("e2", 2), "s2", T0);
    const chunk = gapFrame(head) + envelopeFrame(entry);
    const fetch = scripted(() => sse(chunk)).fetch;
    const result = await waitForEvents({ ...serveOptions(fetch), after: start, settleMs: 0 });
    expect(result).toMatchObject({ gap: true });
    expect(result.events.map((event) => event.id)).toEqual(["e2"]);
  });

  it("delivers the events after a gap-only chunk when the client reconnects", async () => {
    const buffer = new RingBuffer({ maxEvents: 10, maxAgeMs: 60_000, floorMs: T0 });
    buffer.push(ev("e1", 1), "s1", T0);
    const gapped = await waitForEvents({
      ...serveOptions(scripted(() => sse(gapFrame(buffer.head))).fetch),
      after: start,
      settleMs: 0,
    });
    expect(gapped).toMatchObject({ gap: true, events: [] });
    buffer.push(ev("e2", 2), "s2", T0);
    const replay = scripted((_url, call) => {
      const after = decodeCursor(replay.calls[call - 1]!.headers["last-event-id"]!);
      return sse(...buffer.replay(after).entries.map((entry) => envelopeFrame(entry)));
    });
    const resumed = await waitForEvents({
      ...serveOptions(replay.fetch),
      after: gapped.cursor,
      settleMs: 0,
    });
    expect(resumed.events.map((event) => event.id)).toEqual(["e2"]);
  });

  it("delivers events on both sides of a gap frame in one chunk, resuming after the last", async () => {
    const gap = gapFrame(encodeCursor({ sk: "s2", seen: ["e2"] }));
    const chunk = frame("e2", "s2") + gap + frame("e3", "s3");
    const fetch = scripted(() => sse(chunk)).fetch;
    const result = await waitForEvents({ ...serveOptions(fetch), after: start, settleMs: 0 });
    expect(result).toMatchObject({ gap: true, timedOut: false });
    expect(result.events.map((event) => event.id)).toEqual(["e2", "e3"]);
    expect(decodeCursor(result.cursor)).toMatchObject({ sk: "s3", seen: ["e3"] });
  });

  it("delivers the events that came before a gap frame at the end of a chunk", async () => {
    const head = encodeCursor({ sk: "s9", seen: ["head"] });
    const fetch = scripted(() => sse(frame("e1", "s1") + gapFrame(head))).fetch;
    const result = await waitForEvents({ ...serveOptions(fetch), after: start, settleMs: 0 });
    expect(result).toMatchObject({ gap: true });
    expect(result.events.map((event) => event.id)).toEqual(["e1"]);
    expect(decodeCursor(result.cursor)).toEqual({ sk: "s9", seen: ["head"] });
  });

  it("keeps the client's cursor when the buffer was empty and the gap has no id", async () => {
    const fetch = scripted(() => sse(gapFrame())).fetch;
    const result = await waitForEvents({ ...serveOptions(fetch), after: start, settleMs: 0 });
    expect(result).toMatchObject({ gap: true, events: [] });
    expect(decodeCursor(result.cursor)).toEqual(decodeCursor(start));
  });
});

describe("resume", () => {
  it("keeps the cursor unless the checkpoint is the bounded single-position form", () => {
    const cursor = { sk: "a", seen: ["x"] };
    expect(resume(cursor)).toBe(cursor);
    expect(resume(cursor, "not-a-cursor")).toBe(cursor);
    const owners = { o: { sk: "1", seen: ["a"] }, p: { sk: "2", seen: ["b"] } };
    expect(resume(cursor, encodeCursor({ sk: "1", seen: ["a", "b"], owners }))).toBe(cursor);
    const long = encodeCursor({ sk: "1", seen: ["a", "b"] });
    expect(resume(cursor, long)).toBe(cursor);
    expect(resume(cursor, encodeCursor({ sk: "1", seen: ["a"] }))).toEqual({
      sk: "1",
      seen: ["a"],
    });
    expect(resume(cursor, encodeCursor({ sk: "1", seen: [] }))).toEqual({ sk: "1", seen: [] });
  });
});
