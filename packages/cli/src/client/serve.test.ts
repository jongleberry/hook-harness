import { describe, expect, it, vi } from "vitest";

import { frame, scripted, sse, virtualClock, type Reply } from "../test-helpers/client.ts";
import { combine, decodeCursor, encodeCursor } from "../watch/cursor.ts";
import { AuthError, InvalidCursorError } from "./errors.ts";
import { pollEvents, type EventsBatch } from "./poll.ts";
import type { EventSourceConfig } from "./source.ts";
import { waitForEvents } from "./wait.ts";

const serve: EventSourceConfig = { kind: "serve", url: "http://127.0.0.1:7391", token: "" };

function setup(replies: Reply[]) {
  const clock = virtualClock();
  const relay = scripted((_url, call) => replies[Math.min(call - 1, replies.length - 1)]!);
  return {
    clock,
    relay,
    options: { source: serve, fetch: relay.fetch, sleep: clock.sleep, now: clock.now },
  };
}

describe("waitForEvents on a serve", () => {
  it("reads the stream, narrowed by filters and repos, resuming from Last-Event-ID", async () => {
    const { options, relay } = setup([
      sse(": connected\n\n", frame("a", "s1"), frame("x", "s1", { event: "push" })),
    ]);
    const after = encodeCursor({ sk: "s0", seen: [] });
    const result = await waitForEvents({
      ...options,
      after,
      settleMs: 0,
      repos: ["o/r"],
      filters: [{ event: ["pull_request"] }],
    });
    expect(result.events.map((event) => event.id)).toEqual(["a"]);
    expect(decodeCursor(result.cursor)).toMatchObject({ sk: "s1", seen: ["a"] });
    const call = relay.calls[0]!;
    expect(call.url.searchParams.getAll("filter").map((f) => JSON.parse(f))).toEqual([
      { repo: ["o/r"], event: ["pull_request"] },
    ]);
    expect(call.headers["last-event-id"]).toBe(after);
    expect(call.headers.authorization).toBeUndefined();
  });

  it("matches repos case-insensitively against the envelope", async () => {
    const { options } = setup([sse(frame("a", "s1", { repo: "Acme/API" }))]);
    const result = await waitForEvents({ ...options, settleMs: 0, repos: ["acme/api"] });
    expect(result.events.map((event) => event.id)).toEqual(["a"]);
  });

  it("retries a dropped connection and times out on heartbeats alone", async () => {
    const recovered = setup([new Response("", { status: 500 }), sse(frame("a", "s1"))]);
    const found = await waitForEvents({ ...recovered.options, settleMs: 0, owner: "o" });
    expect(found.events).toHaveLength(1);
    const idle = setup([sse(": hb\n\n")]);
    const result = await waitForEvents({ ...idle.options, timeoutMs: 10_000 });
    expect(result).toMatchObject({ events: [], timedOut: true });
  });

  it("refuses a cursor that covers several owners", async () => {
    const { options } = setup([sse()]);
    const after = encodeCursor(combine({ a: { sk: "1", seen: [] }, b: { sk: "2", seen: [] } }));
    await expect(waitForEvents({ ...options, after })).rejects.toBeInstanceOf(InvalidCursorError);
    await expect(waitForEvents({ ...options, after })).rejects.toThrow(/has one position/);
  });

  it("reports every requested owner uncovered when serve refuses the token", async () => {
    const refused = new Response("", { status: 401 });
    const { options } = setup([refused]);
    const source = { ...serve, token: "secret" };
    const owned = await waitForEvents({ ...options, source, owner: ["A", "b"] });
    expect(owned.uncovered.map((u) => u.owner)).toEqual(["a", "b"]);
    expect(owned.uncovered[0]!.error).toBeInstanceOf(AuthError);
    const bare = setup([new Response("", { status: 403 })]);
    const result = await waitForEvents({ ...bare.options, source });
    expect(result.uncovered.map((u) => u.owner)).toEqual([""]);
    expect(result.events).toEqual([]);
  });

  it("applies the cleartext rule to the serve URL", async () => {
    const { options } = setup([sse()]);
    const remote = { kind: "serve" as const, url: "http://example.com", token: "t" };
    await expect(waitForEvents({ ...options, source: remote })).rejects.toBeInstanceOf(TypeError);
  });
});

describe("pollEvents on a source", () => {
  const take = async (poll: AsyncGenerator<EventsBatch>, count: number) => {
    const out: EventsBatch[] = [];
    for await (const batch of poll) {
      out.push(batch);
      if (out.length === count) break;
    }
    return out;
  };

  it("streams a serve as batches, retrying a dropped connection", async () => {
    const { options } = setup([new Response("", { status: 500 }), sse(frame("a", "s1"))]);
    const [dropped, batch] = await take(pollEvents({ ...options, owner: "o" }), 2);
    expect(dropped).toMatchObject({ owner: "o", error: expect.any(Error) });
    expect(batch).toMatchObject({ owner: "o", gap: false, events: [{ id: "a" }] });
    const [bare] = await take(pollEvents({ ...setup([sse(frame("b", "s2"))]).options }), 1);
    expect(bare).toMatchObject({ owner: "", events: [{ id: "b" }] });
  });

  it("survives a dropped stream with sleep explicitly undefined", async () => {
    const { options } = setup([new Response("", { status: 500 }), sse(frame("a", "s1"))]);
    const [dropped, batch] = await take(
      pollEvents({ ...options, sleep: undefined as never, intervalMs: 1 }),
      2,
    );
    expect(dropped).toMatchObject({ error: expect.any(Error) });
    expect(batch).toMatchObject({ events: [{ id: "a" }] });
  });

  it("throws when serve refuses the token or the cursor spans owners", async () => {
    const { options } = setup([new Response("", { status: 401 })]);
    await expect(take(pollEvents(options), 1)).rejects.toBeInstanceOf(AuthError);
    const after = encodeCursor(combine({ a: { sk: "1", seen: [] }, b: { sk: "2", seen: [] } }));
    await expect(take(pollEvents({ ...options, after }), 1)).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });

  it("treats a relay source like url and token", async () => {
    const clock = virtualClock();
    const relay = scripted(() => Response.json({ events: [], cursor: "c", gap: false }));
    const source = { kind: "relay" as const, url: "https://relay.example", token: "hh_t" };
    const options = { source, fetch: relay.fetch, sleep: clock.sleep };
    const [batch] = await take(pollEvents({ ...options, owner: "o" }), 1);
    expect(batch).toMatchObject({ owner: "o", cursor: expect.any(String) });
    expect(relay.calls[0]!.headers.authorization).toBe("Bearer hh_t");
    await expect(take(pollEvents(options), 1)).rejects.toThrow("owner is required");
  });
});

describe("defaults", () => {
  it("uses the global fetch and the real clock, and honours a signal on pollEvents", async () => {
    const { relay } = setup([sse(frame("a", "s1"))]);
    vi.stubGlobal("fetch", relay.fetch);
    try {
      const result = await waitForEvents({ source: serve, settleMs: 0 });
      expect(result.events).toHaveLength(1);
      const stop = new AbortController();
      const polled = pollEvents({ source: serve, signal: stop.signal });
      expect((await polled.next()).value).toMatchObject({ events: [{ id: "a" }] });
      stop.abort();
      expect((await polled.next()).done).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
