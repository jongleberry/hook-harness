import { describe, expect, it, vi } from "vitest";

import { frame, json, scripted, sse, virtualClock, type Reply } from "../test-helpers/client.ts";
import { ev } from "../test-helpers/watch.ts";
import { RelayError } from "./errors.ts";
import { waitForEvents } from "./wait.ts";

const clock = virtualClock();
const relayBase = { url: "https://relay.example", token: "t", sleep: clock.sleep, now: clock.now };
const serveBase = {
  source: { kind: "serve" as const, url: "http://127.0.0.1:7391", token: "" },
  sleep: clock.sleep,
  now: clock.now,
};
const answering = (replies: Reply[]) =>
  scripted((_url, call) => replies[Math.min(call - 1, replies.length - 1)]!).fetch;

describe("waitForEvents onError", () => {
  it("is called once per transient error, with the owner, and the wait still retries", async () => {
    const onError = vi.fn();
    const fetch = answering([
      new Response("", { status: 500 }),
      new Response("", { status: 502 }),
      json({ events: [ev("a", 1)] }),
    ]);
    const result = await waitForEvents({ ...relayBase, owner: "o", fetch, settleMs: 0, onError });
    expect(result.events.map((event) => event.id)).toEqual(["a"]);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenNthCalledWith(1, expect.any(RelayError), "o");
    expect(onError).toHaveBeenNthCalledWith(2, expect.any(RelayError), "o");
  });

  it("names the owner whose poll failed, and is called before the timeout error throws", async () => {
    const onError = vi.fn();
    const fetch = scripted((url) =>
      url.searchParams.get("owner") === "b" ? new Response("", { status: 503 }) : json({}),
    ).fetch;
    const options = { ...relayBase, owner: ["a", "b"], fetch, timeoutMs: 3000, onError };
    await expect(waitForEvents(options)).rejects.toBeInstanceOf(RelayError);
    expect(onError).toHaveBeenCalled();
    expect(onError.mock.calls.every(([, owner]) => owner === "b")).toBe(true);
  });

  it("passes an undefined owner for a serve", async () => {
    const onError = vi.fn();
    const fetch = answering([new Error("refused"), sse(frame("a", "s1"))]);
    const result = await waitForEvents({ ...serveBase, fetch, settleMs: 0, onError });
    expect(result.events.map((event) => event.id)).toEqual(["a"]);
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("refused"), undefined);
  });

  it("is not called for an auth refusal, which goes to uncovered", async () => {
    const onError = vi.fn();
    const fetch = answering([new Response("", { status: 401 })]);
    const result = await waitForEvents({ ...relayBase, owner: "o", fetch, onError });
    expect(result.uncovered).toHaveLength(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("lets the caller abort from the callback, rejecting with the signal's reason", async () => {
    const stop = new AbortController();
    const reason = new Error("fail over");
    const onError = vi.fn(() => stop.abort(reason));
    const fetch = answering([new Response("", { status: 500 }), json({ events: [ev("a", 1)] })]);
    const waiting = waitForEvents({
      ...relayBase,
      owner: "o",
      fetch,
      signal: stop.signal,
      onError,
    });
    await expect(waiting).rejects.toBe(reason);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("rejects with the error the callback throws", async () => {
    const boom = new Error("boom");
    const fetch = answering([new Response("", { status: 500 }), json({ events: [ev("a", 1)] })]);
    const onError = () => {
      throw boom;
    };
    const waiting = waitForEvents({ ...relayBase, owner: "o", fetch, onError });
    await expect(waiting).rejects.toBe(boom);
  });
});
