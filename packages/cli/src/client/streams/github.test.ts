import { describe, expect, it } from "vitest";

import { StreamsError, StreamsUnavailableError } from "../errors.ts";
import { getJson, isApiUrl, subscribe } from "./github.ts";
import { EVENT_TYPES } from "./envelope.ts";
import { context, fakeFetch } from "./test-helpers/fakes.ts";

const target = { repo: "jongleberry/hook-harness", number: 61 };
const POST = "POST https://api.github.com/event-subscriptions";
const created = {
  id: "sub_1",
  events_url: "https://api.github.com/event-subscriptions/sub_1/events",
};

describe("isApiUrl", () => {
  it("accepts only https://api.github.com", () => {
    expect(isApiUrl("https://api.github.com/repositories/1/pulls/2")).toBe(true);
    expect(isApiUrl("http://api.github.com/x")).toBe(false);
    expect(isApiUrl("https://api.github.com.evil.test/x")).toBe(false);
    expect(isApiUrl("https://evil.test/x")).toBe(false);
    expect(isApiUrl("not a url")).toBe(false);
    expect(isApiUrl(undefined)).toBe(false);
  });
});

describe("getJson", () => {
  it("sends the token to the API only, and returns undefined on any failure", async () => {
    const url = "https://api.github.com/x";
    const ok = fakeFetch({ [`GET ${url}`]: { a: 1 } });
    expect(await getJson(context(ok.fetch).ctx, url)).toEqual({ a: 1 });
    expect(ok.calls[0]!.headers).toMatchObject({ authorization: "Bearer gh_token" });
    const elsewhere = fakeFetch({});
    expect(await getJson(context(elsewhere.fetch).ctx, "https://evil.test/x")).toBeUndefined();
    expect(elsewhere.calls).toEqual([]);
    expect(await getJson(context(elsewhere.fetch).ctx, url)).toBeUndefined();
    const down = fakeFetch({ [`GET ${url}`]: new Error("offline") });
    expect(await getJson(context(down.fetch).ctx, url)).toBeUndefined();
  });
});

describe("subscribe", () => {
  it("posts the canonical event types for the pull request", async () => {
    const f = fakeFetch({ [POST]: new Response(JSON.stringify(created), { status: 201 }) });
    expect(await subscribe(context(f.fetch).ctx, target, EVENT_TYPES)).toEqual(created);
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({
      resource_url: "https://github.com/jongleberry/hook-harness/pull/61",
      event_types: [...EVENT_TYPES].sort(),
    });
    expect(f.calls[0]!.headers).toMatchObject({
      authorization: "Bearer gh_token",
      "x-github-api-version": "2022-11-28",
    });
  });

  it("throws StreamsUnavailableError with GitHub's message for a refusal", async () => {
    for (const status of [401, 403, 404, 422]) {
      const f = fakeFetch({ [POST]: Response.json({ message: "nope" }, { status }) });
      const error = await subscribe(context(f.fetch).ctx, target, EVENT_TYPES).catch((e) => e);
      expect(error).toBeInstanceOf(StreamsUnavailableError);
      expect(error).toMatchObject({ status, message: "nope" });
    }
    const f = fakeFetch({ [POST]: new Response("<html>", { status: 400 }) });
    const error = await subscribe(context(f.fetch).ctx, target, EVENT_TYPES).catch((e) => e);
    expect(error).toMatchObject({ status: 400, message: "HTTP 400" });
  });

  it("treats 408, 429, 5xx and a rate-limited 403 as transient", async () => {
    const limited = { headers: { "x-ratelimit-remaining": "0" } };
    const retry = { headers: { "retry-after": "30" } };
    const replies = [
      new Response("", { status: 429 }),
      new Response("", { status: 408 }),
      new Response("", { status: 503 }),
      new Response("", { status: 403, ...limited }),
      new Response("", { status: 403, ...retry }),
    ];
    for (const reply of replies) {
      const f = fakeFetch({ [POST]: reply });
      const error = await subscribe(context(f.fetch).ctx, target, EVENT_TYPES).catch((e) => e);
      expect(error).toBeInstanceOf(StreamsError);
      expect(error.status).toBe(reply.status);
    }
  });

  it("refuses a subscription whose events_url is not the API's", async () => {
    for (const body of [{ id: "s" }, { id: "s", events_url: "https://evil.test/events" }]) {
      const f = fakeFetch({ [POST]: body });
      const error = await subscribe(context(f.fetch).ctx, target, EVENT_TYPES).catch((e) => e);
      expect(error).toBeInstanceOf(StreamsUnavailableError);
    }
  });
});
