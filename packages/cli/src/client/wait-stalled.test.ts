import { describe, expect, it } from "vitest";

import { frame, virtualClock } from "../test-helpers/client.ts";
import type { EventSourceConfig } from "./source.ts";
import { waitForEvents } from "./wait.ts";

const serve: EventSourceConfig = { kind: "serve", url: "http://127.0.0.1:7391", token: "" };

/** A stream that sends `chunks`, then stays open and silent until the request aborts. */
const silentStream =
  (...chunks: string[]): typeof fetch =>
  async (_input, init) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

/** A fetch that never answers until the request aborts. */
const stalledFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) =>
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
  );

const clock = virtualClock();
const base = { sleep: clock.sleep, now: clock.now };

describe("waitForEvents while every poll is blocked", () => {
  it("times out on a serve stream that goes silent", async () => {
    const options = { ...base, source: serve, fetch: silentStream(": connected\n\n") };
    const result = await waitForEvents({ ...options, timeoutMs: 30 });
    expect(result).toMatchObject({ events: [], timedOut: true });
  });

  it("returns a lone match once the settle window ends, though the stream is silent", async () => {
    const fetch = silentStream(frame("a", "s1"));
    const result = await waitForEvents({ ...base, source: serve, fetch, settleMs: 30 });
    expect(result.events.map((event) => event.id)).toEqual(["a"]);
    expect(result.timedOut).toBe(false);
  });

  it("times out on a relay fetch that never answers", async () => {
    const options = { ...base, url: "https://relay.example", token: "t", owner: "o" };
    const result = await waitForEvents({ ...options, fetch: stalledFetch, timeoutMs: 30 });
    expect(result).toMatchObject({ events: [], timedOut: true });
  });

  it("rejects with the abort reason when the caller aborts during a stalled fetch", async () => {
    const stop = new AbortController();
    const reason = new Error("stop");
    setTimeout(() => stop.abort(reason), 10);
    const options = { ...base, url: "https://relay.example", token: "t", owner: "o" };
    const waiting = waitForEvents({ ...options, fetch: stalledFetch, signal: stop.signal });
    await expect(waiting).rejects.toBe(reason);
  });

  it("rejects at once for a signal that is already aborted", async () => {
    const stop = new AbortController();
    stop.abort(new Error("done"));
    const options = { ...base, source: serve, fetch: silentStream(), signal: stop.signal };
    await expect(waitForEvents(options)).rejects.toThrow("done");
  });

  it("throws the last transient error when the deadline passes with nothing matched", async () => {
    const failing: typeof fetch = async () => new Response("", { status: 503 });
    const options = { ...base, url: "https://relay.example", token: "t", owner: "o" };
    const slow = { sleep: () => new Promise<void>(() => undefined), now: clock.now };
    const waiting = waitForEvents({ ...options, ...slow, fetch: failing, timeoutMs: 30 });
    await expect(waiting).rejects.toThrow();
  });

  it("throws one owner's failure at the deadline though another owner's polls succeed", async () => {
    const byOwner: typeof fetch = async (input) => {
      const owner = new URL(String(input)).searchParams.get("owner");
      if (owner === "a") return new Response("", { status: 503 });
      return Response.json({ events: [], cursor: "1", gap: false });
    };
    const options = { ...base, url: "https://relay.example", token: "t", owner: ["a", "b"] };
    const waiting = waitForEvents({ ...options, fetch: byOwner, timeoutMs: 30 });
    await expect(waiting).rejects.toThrow("503");
  });
});
