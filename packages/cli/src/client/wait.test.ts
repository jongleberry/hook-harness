import { describe, expect, it } from "vitest";

import { json, scripted, virtualClock, type Reply } from "../test-helpers/client.ts";
import { ev } from "../test-helpers/watch.ts";
import { decodeCursor, encodeCursor } from "../watch/cursor.ts";
import {
  BadRequestError,
  InvalidCursorError,
  OutOfScopeError,
  RelayError,
  UnauthorizedError,
} from "./errors.ts";
import { waitForEvents, type WaitResult } from "./wait.ts";

const unauthorized = (): Reply => new Response("", { status: 401 });

/** A relay answering each owner from its own replies (the last repeats). */
function perOwner(replies: Record<string, Reply[]>) {
  const counts: Record<string, number> = {};
  return scripted((url) => {
    const owner = url.searchParams.get("owner")!;
    counts[owner] = (counts[owner] ?? 0) + 1;
    return replies[owner]![Math.min(counts[owner]! - 1, replies[owner]!.length - 1)]!;
  });
}

function setup(replies: Reply[]) {
  const clock = virtualClock();
  const relay = scripted((_url, call) => replies[Math.min(call - 1, replies.length - 1)]!);
  const options = {
    url: "https://relay.example",
    token: "hh_t",
    owner: "o",
    fetch: relay.fetch,
    sleep: clock.sleep,
    now: clock.now,
    intervalMs: 5000,
  };
  return { clock, relay, options };
}

const ids = (result: WaitResult): string[] => result.events.map((event) => event.id);

describe("waitForEvents on a relay", () => {
  it("resolves at once with the first match when settleMs is 0", async () => {
    const { options, relay } = setup([json({ events: [ev("a", 1)], cursor: "c1" })]);
    const result = await waitForEvents({ ...options, settleMs: 0 });
    expect(ids(result)).toEqual(["a"]);
    expect(result).toMatchObject({ gap: false, timedOut: false, uncovered: [] });
    expect(decodeCursor(result.cursor)).toMatchObject({ sk: "c1", seen: ["a"] });
    expect(relay.calls[0]!.headers.authorization).toBe("Bearer hh_t");
  });

  it("lets a burst settle, waking exactly when the window ends", async () => {
    const { options, clock } = setup([
      json({ events: [ev("a", 1)], cursor: "c1" }),
      json({ events: [ev("b", 2)], cursor: "c2" }),
      json({ cursor: "c2" }),
    ]);
    const result = await waitForEvents({ ...options, settleMs: 8000 });
    expect(ids(result)).toEqual(["a", "b"]);
    expect(clock.sleeps).toEqual([5000, 2000, 1000]);
  });

  it("times out with the advanced cursor and does not sleep past the deadline", async () => {
    const { options, clock } = setup([json({ cursor: "c9" })]);
    const result = await waitForEvents({ ...options, timeoutMs: 12_000 });
    expect(result).toMatchObject({ events: [], timedOut: true, gap: false });
    expect(decodeCursor(result.cursor).sk).toBe("c9");
    expect(clock.sleeps).toEqual([5000, 5000, 2000]);
  });

  it("returns a relay history gap at once", async () => {
    const { options } = setup([json({ events: [ev("a", 1)], cursor: "c1", gap: true })]);
    expect(await waitForEvents(options)).toMatchObject({ gap: true, timedOut: false });
  });

  it("only returns events matching the filters, and skips ones it was told it saw", async () => {
    const after = encodeCursor({ sk: "c0", seen: ["a"] });
    const { options, relay } = setup([
      json({ events: [ev("a", 1), ev("b", 2, { event: "push" }), ev("c", 3)], cursor: "c1" }),
    ]);
    const result = await waitForEvents({ ...options, after, filters: [{ event: "push" }] });
    expect(ids(result)).toEqual(["b"]);
    expect(relay.calls[0]!.url.searchParams.get("after")).toBe("c0");
  });

  it("retries a transient error until the timeout, then throws it", async () => {
    const recovered = setup([new Response("", { status: 500 }), json({ events: [ev("a", 1)] })]);
    expect(ids(await waitForEvents({ ...recovered.options, settleMs: 0 }))).toEqual(["a"]);
    const down = setup([new Response("", { status: 503 })]);
    const failed = waitForEvents({ ...down.options, intervalMs: 1000, timeoutMs: 5000 });
    await expect(failed).rejects.toBeInstanceOf(RelayError);
    expect(down.clock.sleeps).toEqual([2000, 3000]);
  });

  it("returns what it has when a transient error follows a match", async () => {
    const { options } = setup([
      json({ events: [ev("a", 1)], cursor: "c1", more: true }),
      new Response("", { status: 500 }),
    ]);
    expect(ids(await waitForEvents({ ...options, settleMs: 5000 }))).toEqual(["a"]);
  });

  it("throws what retrying cannot fix", async () => {
    const bad = setup([json({ error: "invalid after" } as never, 400)]);
    await expect(waitForEvents(bad.options)).rejects.toBeInstanceOf(BadRequestError);
    const { options } = setup([json({})]);
    await expect(waitForEvents({ ...options, after: "nope" })).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
    await expect(waitForEvents({ ...options, owner: [] })).rejects.toThrow("owner is required");
    await expect(waitForEvents({ ...options, on: ["nope"] })).rejects.toBeInstanceOf(TypeError);
    const cleartext = { ...options, url: "http://relay.example" };
    await expect(waitForEvents(cleartext)).rejects.toBeInstanceOf(TypeError);
  });

  it("rejects with the abort reason when the signal aborts", async () => {
    const stop = new AbortController();
    const reason = new Error("stop");
    const { options } = setup([json({})]);
    const sleep = async (): Promise<void> => stop.abort(reason);
    await expect(waitForEvents({ ...options, sleep, signal: stop.signal })).rejects.toBe(reason);
  });

  it("retries a request that carried filters without them, for the rest of the wait", async () => {
    const relay = scripted((url, call) =>
      url.searchParams.has("filters")
        ? json({ error: "invalid filters" } as never, 400)
        : json(call < 3 ? { cursor: "c1" } : { events: [ev("a", 1, { event: "push" })] }),
    );
    const clock = virtualClock();
    const result = await waitForEvents({
      url: "https://relay.example",
      token: "t",
      owner: "o",
      fetch: relay.fetch,
      sleep: clock.sleep,
      now: clock.now,
      settleMs: 0,
      filters: [{ event: "push" }],
    });
    expect(ids(result)).toEqual(["a"]);
    expect(relay.calls.map((call) => call.url.searchParams.has("filters"))).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("waitForEvents with several owners", () => {
  const base = { token: "t", url: "https://relay.example", settleMs: 0 };

  it("stops an owner the token does not cover and carries on with the rest", async () => {
    const relay = perOwner({
      a: [unauthorized()],
      b: [json({}), json({ events: [ev("x", 1)], cursor: "b2" })],
    });
    const clock = virtualClock();
    const options = { ...base, fetch: relay.fetch, sleep: clock.sleep, now: clock.now };
    const result = await waitForEvents({ ...options, owner: ["a", "B"] });
    expect(ids(result)).toEqual(["x"]);
    expect(result.uncovered).toHaveLength(1);
    expect(result.uncovered[0]).toMatchObject({ owner: "a" });
    expect(result.uncovered[0]!.error).toBeInstanceOf(UnauthorizedError);
    expect(Object.keys(decodeCursor(result.cursor).owners!)).toEqual(["a", "b"]);
  });

  it("returns at once when every owner is uncovered", async () => {
    const scope = Response.json({ scopes: ["x/*"] }, { status: 403 });
    const relay = perOwner({ a: [unauthorized()], b: [scope] });
    const clock = virtualClock();
    const options = { ...base, fetch: relay.fetch, sleep: clock.sleep, now: clock.now };
    const result = await waitForEvents({ ...options, owner: ["a", "b"], timeoutMs: 60_000 });
    expect(result).toMatchObject({ events: [], timedOut: false, gap: false });
    expect(result.uncovered.map((u) => u.owner).toSorted()).toEqual(["a", "b"]);
    expect(result.uncovered.some((u) => u.error instanceof OutOfScopeError)).toBe(true);
    expect(clock.sleeps).toEqual([]);
  });

  it("orders the events of several owners by time", async () => {
    const relay = perOwner({
      a: [json({ events: [ev("late", 20)], cursor: "a1" })],
      b: [json({ events: [ev("early", 10)], cursor: "b1" })],
    });
    const clock = virtualClock();
    const options = { ...base, fetch: relay.fetch, sleep: clock.sleep, now: clock.now };
    const result = await waitForEvents({ ...options, owner: ["a", "b"], settleMs: 1000 });
    expect(ids(result)).toEqual(["early", "late"]);
  });
});
