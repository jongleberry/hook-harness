import { toEnvelope } from "./envelope.ts";
import type { PullRequestTarget, StreamBatch, StreamsContext } from "./types.ts";
import { follow, perPullRequest, type WatchPullRequestsOptions } from "./watch.ts";

export type StreamPullRequestEventsOptions = WatchPullRequestsOptions;

/** One pull request's wakes, each event read into an `Envelope`. */
async function* envelopes(
  ctx: StreamsContext,
  target: PullRequestTarget,
): AsyncGenerator<StreamBatch> {
  for await (const wake of follow(ctx, target)) {
    if ("error" in wake) yield wake;
    else if ("gap" in wake) yield { pullRequest: target, events: [], gap: true };
    else {
      const { id, type, time, apiUrl, conclusion } = wake.event;
      const data = conclusion ? { api_url: apiUrl, conclusion } : { api_url: apiUrl };
      const envelope = await toEnvelope(ctx, target, { id, type, time, data });
      if (envelope) yield { pullRequest: target, events: [envelope], gap: false };
    }
  }
}

/**
 * `watchPullRequests`, with each event read from the API into an `Envelope` (the relay's shape,
 * so `EventFilter`s apply): yields `{pullRequest, events, gap}`, where an empty batch with
 * `gap: true` follows every re-attach after a break, or `{pullRequest, error}` for a transient
 * failure (retried). Costs one or more API reads per event. Throws as `watchPullRequests` does.
 */
export function streamPullRequestEvents(
  options: StreamPullRequestEventsOptions,
): AsyncGenerator<StreamBatch> {
  return perPullRequest(options, envelopes);
}
