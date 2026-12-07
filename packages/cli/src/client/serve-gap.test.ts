import { describe, expect, it } from "vitest";

import { RingBuffer } from "../serve/buffer.ts";
import { envelopeFrame, gapFrame } from "../serve/frames.ts";
import { scripted, sse, virtualClock } from "../test-helpers/client.ts";
import { ev } from "../test-helpers/watch.ts";
import { decodeCursor, encodeCursor, resume } from "../watch/cursor.ts";
import { pollEvents } from "./poll.ts";
import type { EventSourceConfig } from "./source.ts";
import { waitForEvents } from "./wait.ts";

const serve: EventSourceConfig = { kind: "serve", url: "http://127.0.0.1:7391", token: "" };
const T0 = Date.parse("2026-11-09T00:00:00Z");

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
    expect(decodeCursor(gapped.cursor)).toEqual({ sk: bSk, seen: ["e5"] });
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

describe("resume", () => {
  it("keeps the cursor without a readable checkpoint, and drops owners from one", () => {
    const cursor = { sk: "a", seen: ["x"] };
    expect(resume(cursor)).toBe(cursor);
    expect(resume(cursor, "not-a-cursor")).toBe(cursor);
    const owners = { o: { sk: "1", seen: ["a"] }, p: { sk: "2", seen: ["b"] } };
    const multi = encodeCursor({ sk: "1", seen: ["a", "b"], owners });
    expect(resume(cursor, multi)).toEqual({ sk: "1", seen: ["a", "b"] });
  });
});
