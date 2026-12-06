import { describe, expect, it } from "vitest";

import { StreamsUnavailableError } from "../errors.ts";
import { head, suite } from "./test-helpers/cloudevents.ts";
import { END, KEEP_ALIVE, fakeFetch, frame, seq, sse } from "./test-helpers/fakes.ts";
import { watchPullRequests, type PullRequestWake } from "./watch.ts";

const POST = "POST https://api.github.com/event-subscriptions";
const E1 = "https://api.github.com/event-subscriptions/s1/events";
const target = { repo: "jongleberry/hook-harness", number: 61 };

async function take(gen: AsyncGenerator<PullRequestWake>, count: number) {
  const out: PullRequestWake[] = [];
  for await (const wake of gen) {
    out.push(wake);
    if (out.length === count) break;
  }
  return out;
}

const watch = (fetch: typeof globalThis.fetch) =>
  watchPullRequests({
    pullRequests: [target],
    githubToken: "gh_token",
    fetch,
    sleep: async () => undefined,
  });

describe("watchPullRequests", () => {
  it("yields each event as GitHub sent it, reading nothing else", async () => {
    const f = fakeFetch({
      [POST]: seq({ id: "s1", events_url: E1 }, { id: "s1", events_url: E1 }),
      [`GET ${E1}`]: seq(sse(KEEP_ALIVE, frame(suite), frame(head), END), sse(frame(head))),
    });
    const wakes = await take(watch(f.fetch), 4);
    expect(wakes).toEqual([
      {
        pullRequest: target,
        event: {
          id: suite.id,
          type: suite.type,
          time: suite.time,
          apiUrl: suite.data.api_url,
          conclusion: "success",
        },
      },
      {
        pullRequest: target,
        event: {
          id: head.id,
          type: head.type,
          time: head.time,
          apiUrl: head.data.api_url,
          conclusion: null,
        },
      },
      // Re-attached after the stream ended: whatever happened in between was lost.
      { pullRequest: target, gap: true },
      expect.objectContaining({ event: expect.objectContaining({ id: head.id }) }),
    ]);
    // Only the subscription and the stream: no pull request, review or check suite reads.
    expect(f.calls.every((c) => c.url === E1 || c.method === "POST")).toBe(true);
  });

  it("throws StreamsUnavailableError when Event Streams is refused", async () => {
    const refusal = Response.json({ message: "Not enabled" }, { status: 404 });
    const error = await take(watch(fakeFetch({ [POST]: refusal }).fetch), 1).catch((e) => e);
    expect(error).toBeInstanceOf(StreamsUnavailableError);
  });
});
