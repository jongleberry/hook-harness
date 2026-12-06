import { describe, expect, it, vi } from "vitest";

import { StreamsError, StreamsUnavailableError } from "../errors.ts";
import { streamPullRequestEvents, type StreamPullRequestEventsOptions } from "./stream.ts";
import { conflict, head } from "./test-helpers/cloudevents.ts";
import { END, KEEP_ALIVE, fakeFetch, frame, seq, sse } from "./test-helpers/fakes.ts";
import type { StreamBatch } from "./types.ts";

const POST = "POST https://api.github.com/event-subscriptions";
const E1 = "https://api.github.com/event-subscriptions/s1/events";
const E2 = "https://api.github.com/event-subscriptions/s2/events";
const sub = (n: number) => ({ id: `s${n}`, events_url: n === 1 ? E1 : E2 });
const PR_URL = "https://api.github.com/repositories/1452247126/pulls/61";
const pr = { head: { sha: "abc123", ref: "f" }, base: { ref: "main" } };
const target = { repo: "jongleberry/hook-harness", number: 61 };

async function take(gen: AsyncGenerator<StreamBatch>, count: number): Promise<StreamBatch[]> {
  const out: StreamBatch[] = [];
  for await (const batch of gen) {
    out.push(batch);
    if (out.length === count) break;
  }
  return out;
}

const run = (over: Partial<StreamPullRequestEventsOptions>) => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
  };
  const options = { pullRequests: [target], githubToken: "gh_token", sleep, ...over };
  return { sleeps, stream: streamPullRequestEvents(options) };
};

const ids = (batch: StreamBatch | undefined) =>
  batch && "events" in batch ? batch.events.map((event) => event.id) : [];

describe("streamPullRequestEvents", () => {
  it("delivers events, then re-attaches with a gap, resubscribing each time", async () => {
    const f = fakeFetch({
      [POST]: seq(sub(1), sub(2)),
      [`GET ${E1}`]: sse(KEEP_ALIVE, frame(head), END),
      [`GET ${E2}`]: sse(frame(conflict), END),
      [`GET ${PR_URL}`]: pr,
    });
    const { stream, sleeps } = run({ fetch: f.fetch });
    const batches = await take(stream, 3);
    expect(batches.map((b) => ("events" in b ? b.gap : "error"))).toEqual([false, true, false]);
    expect(ids(batches[0])).toEqual([`es:${head.id}`]);
    expect(ids(batches[1])).toEqual([]);
    expect(ids(batches[2])).toEqual([`es:${conflict.id}`]);
    expect(batches[0]).toMatchObject({ pullRequest: target });
    expect(f.calls.filter((c) => c.method === "POST")).toHaveLength(2);
    expect(f.calls.find((c) => c.url === E1)!.headers).toMatchObject({
      accept: "text/event-stream",
      authorization: "Bearer gh_token",
    });
    expect(sleeps).toEqual([]);
  });

  it("yields transient failures and retries them with backoff", async () => {
    const f = fakeFetch({
      [POST]: seq(new Response("", { status: 503 }), new Error("offline"), sub(1)),
      [`GET ${E1}`]: seq(new Response("", { status: 500 }), new Response(null), sse(frame(head))),
    });
    const { stream, sleeps } = run({ fetch: f.fetch });
    const batches = await take(stream, 5);
    const errors = batches.slice(0, 4).map((b) => ("error" in b ? b.error : undefined));
    expect(errors[0]).toBeInstanceOf(StreamsError);
    expect(errors.map((e) => e?.message)).toEqual([
      "HTTP 503",
      "offline",
      "event stream returned HTTP 500",
      "event stream returned HTTP 200",
    ]);
    expect(sleeps).toEqual([10_000, 20_000, 40_000, 80_000]);
    // Nothing had attached before, so there is nothing to sweep for.
    expect(batches[4]).toMatchObject({ gap: false });
    expect(ids(batches[4])).toEqual([`es:${head.id}`]);
  });

  it("ignores a CloudEvent of a type it did not subscribe to", async () => {
    const other = { ...head, type: "com.github.pull_request.other.v1" };
    const f = fakeFetch({ [POST]: sub(1), [`GET ${E1}`]: sse(frame(other), frame(conflict)) });
    const [batch] = await take(run({ fetch: f.fetch }).stream, 1);
    expect(ids(batch)).toEqual([`es:${conflict.id}`]);
  });

  it("backs off a stream that ends without a frame, and one that breaks mid-read", async () => {
    const broken = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(KEEP_ALIVE));
        controller.error(new TypeError("terminated"));
      },
    });
    const f = fakeFetch({
      [POST]: sub(1),
      [`GET ${E1}`]: seq(sse(END), new Response(broken), sse(frame(head))),
    });
    const { stream, sleeps } = run({ fetch: f.fetch, intervalMs: 1000 });
    const batches = await take(stream, 4);
    expect(batches.map((b) => ("error" in b ? b.error.message : ids(b).length))).toEqual([
      0,
      "terminated",
      0,
      1,
    ]);
    expect(sleeps).toEqual([2000, 4000]);
  });

  it("throws StreamsUnavailableError when GitHub refuses the subscription", async () => {
    const refusal = Response.json({ message: "Event Streams is not enabled" }, { status: 403 });
    const f = fakeFetch({ [POST]: refusal });
    const error = await take(run({ fetch: f.fetch }).stream, 1).catch((e) => e);
    expect(error).toBeInstanceOf(StreamsUnavailableError);
    expect(error).toMatchObject({ status: 403, message: "Event Streams is not enabled" });
  });

  it("stops quietly when aborted mid-stream", async () => {
    const controller = new AbortController();
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(frame(head)));
        controller.signal.addEventListener("abort", () => c.error(new Error("aborted")));
      },
    });
    const f = fakeFetch({ [POST]: sub(1), [`GET ${E1}`]: new Response(body) });
    const seen: StreamBatch[] = [];
    for await (const batch of run({ fetch: f.fetch, signal: controller.signal }).stream) {
      seen.push(batch);
      controller.abort();
    }
    expect(seen).toHaveLength(1);
  });

  it("follows each distinct pull request once, merged into one stream", async () => {
    const other = { repo: "o/r", number: 2 };
    const f = fakeFetch({
      [POST]: (n) => sub(n),
      [`GET ${E1}`]: sse(frame(head)),
      [`GET ${E2}`]: sse(frame(conflict)),
    });
    const targets = [target, other, { ...target, repo: target.repo.toUpperCase() }];
    const batches = await take(run({ fetch: f.fetch, pullRequests: targets }).stream, 2);
    expect(batches.map((b) => b.pullRequest.repo).sort()).toEqual([target.repo, other.repo]);
    const posted = f.calls.filter((c) => c.method === "POST").map((c) => JSON.parse(c.body!));
    // The upper-case duplicate never subscribes (a finished stream re-attaches, so count distinct).
    expect([...new Set(posted.map((p) => p.resource_url))].sort()).toEqual([
      "https://github.com/jongleberry/hook-harness/pull/61",
      "https://github.com/o/r/pull/2",
    ]);
  });

  it("rejects a malformed pull request, and uses the global fetch and sleep by default", async () => {
    for (const bad of [
      { repo: "nope", number: 1 },
      { ...target, number: 0 },
      { ...target, number: 1.5 },
    ]) {
      const error = await take(run({ pullRequests: [bad] }).stream, 1).catch((e) => e);
      expect(error).toBeInstanceOf(TypeError);
    }
    const f = fakeFetch({
      [POST]: seq(new Response("", { status: 502 }), sub(1)),
      [`GET ${E1}`]: sse(frame(head)),
    });
    vi.stubGlobal("fetch", f.fetch);
    const options = { pullRequests: [target], githubToken: "t", intervalMs: 0 };
    const batches = await take(streamPullRequestEvents(options), 2);
    vi.unstubAllGlobals();
    expect(batches.map((b) => ("error" in b ? "error" : "events"))).toEqual(["error", "events"]);
  });
});
