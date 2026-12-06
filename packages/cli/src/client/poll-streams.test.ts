import type { EventsPage } from "@hook-harness/protocol";
import { describe, expect, it } from "vitest";

import { decodeCursor, encodeCursor } from "../watch/cursor.ts";
import { ev, page } from "../test-helpers/watch.ts";
import { InvalidCursorError, NoEventSourceError, StreamsUnavailableError } from "./errors.ts";
import type { StreamsPollEventsOptions } from "./plan.ts";
import { pollEvents, type EventsBatch } from "./poll.ts";
import { head, suite } from "./streams/test-helpers/cloudevents.ts";
import {
  END,
  fakeFetch,
  frame,
  seq,
  sse,
  type Reply,
  type Seq,
} from "./streams/test-helpers/fakes.ts";
import type { SourceUnavailable } from "./plan.ts";

const POST = "POST https://api.github.com/event-subscriptions";
const E1 = "https://api.github.com/event-subscriptions/s1/events";
const created = { id: "s1", events_url: E1 };
const target = { repo: "jongleberry/hook-harness", number: 61 };
const refusal = () => Response.json({ message: "not enabled" }, { status: 403 });
const sleep = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

/** GitHub answers from `routes`; the relay (if `pages`) from its pages, the last repeating. */
function world(routes: Record<string, Reply | Seq>, pages?: EventsPage[]) {
  const github = fakeFetch(routes);
  let polls = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    String(input).startsWith("https://relay.example")
      ? Response.json(pages![Math.min(polls++, pages!.length - 1)])
      : github.fetch(input, init)) as typeof globalThis.fetch;
  return { fetch, github };
}

function setup(over: Partial<StreamsPollEventsOptions> & { url?: string; token?: string }) {
  const unavailable: SourceUnavailable[] = [];
  const base = {
    githubToken: "gh_token",
    pullRequests: [target],
    sleep,
    intervalMs: 1,
    onSourceUnavailable: (info: SourceUnavailable) => unavailable.push(info),
  };
  return { unavailable, options: { ...base, ...over } as StreamsPollEventsOptions };
}

async function take(options: StreamsPollEventsOptions, until: (all: EventsBatch[]) => boolean) {
  const out: EventsBatch[] = [];
  for await (const batch of pollEvents(options)) {
    out.push(batch);
    if (until(out)) break;
  }
  return out;
}

const eventIds = (batches: EventsBatch[]) =>
  batches.flatMap((batch) => ("events" in batch ? batch.events.map((event) => event.id) : []));

describe("pollEvents with Event Streams alone", () => {
  it("yields stream events as batches for the target's owner, with a fresh cursor", async () => {
    const w = world({ [POST]: created, [`GET ${E1}`]: sse(frame(head), frame(suite)) });
    const { options, unavailable } = setup({ fetch: w.fetch, filters: [{ event: "check_suite" }] });
    const [batch] = await take(options, (all) => all.length === 1);
    expect(batch).toMatchObject({ owner: "jongleberry", gap: false });
    expect(eventIds([batch!])).toEqual([`es:${suite.id}`]);
    const { sk, seen } = decodeCursor((batch as { cursor: string }).cursor);
    expect(Math.abs(Number(sk) - Date.now())).toBeLessThan(60_000);
    expect(seen).toEqual([]);
    expect(unavailable).toEqual([]);
  });

  it("reports a gap after a re-attach, even when filters drop everything else", async () => {
    const w = world({ [POST]: created, [`GET ${E1}`]: seq(sse(frame(head), END), sse(END)) });
    const { options } = setup({
      fetch: w.fetch,
      filters: [{ event: "check_suite" }],
      owner: ["A", "b"],
    });
    const batches = await take(options, (all) => all.length === 1);
    expect(batches).toMatchObject([{ owner: "jongleberry", events: [], gap: true }]);
    expect(decodeCursor((batches[0] as { cursor: string }).cursor).owners).toHaveProperty("a");
  });

  it("names the presets the relay alone can serve, once", async () => {
    const w = world({ [POST]: created, [`GET ${E1}`]: sse(frame(head)) });
    const { options, unavailable } = setup({ fetch: w.fetch, on: ["ejection", "/plan"] });
    await take(options, (all) => all.length === 1);
    expect(unavailable).toMatchObject([
      { source: "relay", reason: expect.stringContaining("ejection, /plan") },
    ]);
  });

  it("passes a transient failure through as an error batch", async () => {
    const w = world({
      [POST]: seq(new Response("", { status: 503 }), created),
      [`GET ${E1}`]: sse(frame(head)),
    });
    const batches = await take(setup({ fetch: w.fetch }).options, (all) => all.length === 2);
    expect(batches[0]).toMatchObject({ owner: "jongleberry", error: { message: "HTTP 503" } });
  });

  it("throws NoEventSourceError, after reporting it, when streams are refused", async () => {
    const w = world({ [POST]: refusal });
    const { options, unavailable } = setup({ fetch: w.fetch });
    const error = await take(options, () => false).catch((e) => e);
    expect(error).toBeInstanceOf(NoEventSourceError);
    expect(error.cause).toBeInstanceOf(StreamsUnavailableError);
    expect(unavailable).toMatchObject([{ source: "streams", reason: "not enabled" }]);
    expect(unavailable[0]!.error).toBe(error.cause);
  });

  it("throws NoEventSourceError with no source, and validates after and presets", async () => {
    const none = pollEvents({ owner: "o" } as never);
    await expect(none.next()).rejects.toBeInstanceOf(NoEventSourceError);
    const { options } = setup({ after: "garbage" });
    await expect(pollEvents(options).next()).rejects.toBeInstanceOf(InvalidCursorError);
    const preset = setup({ on: ["nope"] }).options;
    await expect(pollEvents(preset).next()).rejects.toBeInstanceOf(TypeError);
    // Not a refusal, so not reported as one: a malformed target is the caller's bug.
    const bad = setup({
      pullRequests: [{ repo: "nope", number: 1 }],
      signal: new AbortController().signal,
    });
    await expect(pollEvents(bad.options).next()).rejects.toBeInstanceOf(TypeError);
    expect(bad.unavailable).toEqual([]);
  });
});

describe("pollEvents with the relay and Event Streams", () => {
  const relayed = {
    url: "https://relay.example",
    token: "hh_t",
    owner: "jongleberry",
    after: encodeCursor({ sk: "c0", seen: [] }),
  };
  const duplicate = ev("d1", 0, {
    event: "check_suite",
    action: "completed",
    repo: target.repo,
    checkSuiteId: 128770329345,
    receivedAt: suite.time,
  });

  it("delivers an event both sources saw once, with the relay's cursor on stream batches", async () => {
    const w = world({ [POST]: seq(created, refusal), [`GET ${E1}`]: sse(frame(suite), END) }, [
      page([duplicate], "c1"),
      page([], "c2"),
    ]);
    const { options, unavailable } = setup({ ...relayed, fetch: w.fetch });
    const batches = await take(options, (all) => all.length >= 6);
    expect(eventIds(batches)).toHaveLength(1);
    for (const batch of batches) {
      expect(["c0", "c1", "c2"]).toContain(decodeCursor((batch as { cursor: string }).cursor).sk);
    }
    // Streams went away mid-run (the re-attach was refused); the relay carried on.
    expect(unavailable).toMatchObject([{ source: "streams", reason: "not enabled" }]);
  });

  it("falls back to the relay alone when streams are refused up front", async () => {
    const w = world({ [POST]: refusal }, [page([duplicate], "c1")]);
    const { options, unavailable } = setup({ ...relayed, fetch: w.fetch });
    const batches = await take(options, (all) => all.length === 2);
    expect(eventIds(batches)).toContain("d1");
    expect(unavailable).toHaveLength(1);
  });

  it("keeps a source out when `sources` leaves it out", async () => {
    const w = world({ [POST]: refusal }, [page([duplicate], "c1")]);
    const only = setup({ ...relayed, fetch: w.fetch, sources: ["relay"] });
    await take(only.options, (all) => all.length === 2);
    expect(w.github.calls).toEqual([]);
    const streams = setup({ ...relayed, fetch: w.fetch, sources: ["streams"], on: ["ejection"] });
    await expect(take(streams.options, () => false)).rejects.toBeInstanceOf(NoEventSourceError);
    expect(streams.unavailable.map((info) => info.source)).toEqual(["relay", "streams"]);
  });
});
