import { StreamsError, StreamsUnavailableError } from "../errors.ts";
import { backoffMs } from "../events.ts";
import { merge } from "../merge.ts";
import { defaultSleep } from "../sleep.ts";
import { EVENT_TYPES } from "./envelope.ts";
import { frames } from "./frames.ts";
import { githubHeaders, subscribe } from "./github.ts";
import type { CloudEvent, PullRequestTarget, StreamsContext } from "./types.ts";

export interface WatchPullRequestsOptions {
  /** Pull requests to follow, one Event Streams subscription each. */
  pullRequests: PullRequestTarget[];
  /** A GitHub token (see `resolveGitHubToken`); sent only to https://api.github.com. */
  githubToken: string;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  signal?: AbortSignal;
  /** Resolves after `ms`, or early when `signal` aborts. Must not reject. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Backoff base after a failure (default 5000). */
  intervalMs?: number;
}

/** One Event Streams event as GitHub sent it: what changed is at `apiUrl`. */
export interface PullRequestEvent {
  /** CloudEvent id. GitHub can deliver an event twice: dedupe on it. */
  id: string;
  /** e.g. `com.github.pull_request.head.changed.v1`, as `gh event listen --event` names it. */
  type: string;
  /** ISO 8601. */
  time: string;
  /** The changed object: the pull request, review or check suite. */
  apiUrl: string;
  /** Check suites only: `success`, `failure`, `skipped`, ... */
  conclusion: string | null;
}

/**
 * What `watchPullRequests` yields for one pull request: an `event`; a `gap` (the stream
 * re-attached after a break and events in between were lost, so read the pull request again); or
 * a transient `error` (retried).
 */
export type PullRequestWake = { pullRequest: PullRequestTarget } & (
  | { event: PullRequestEvent }
  | { gap: true }
  | { error: Error }
);

/** Opens the event stream; the body is read until it ends. */
async function open(ctx: StreamsContext, url: string): Promise<AsyncIterable<Uint8Array>> {
  const response = await ctx.fetch(url, {
    headers: githubHeaders(ctx.githubToken, "text/event-stream"),
    signal: ctx.signal,
  });
  if (!response.ok || !response.body) {
    throw new StreamsError(`event stream returned HTTP ${response.status}`, response.status);
  }
  return response.body;
}

const toEvent = (cloud: CloudEvent): PullRequestEvent => ({
  id: cloud.id,
  type: cloud.type,
  time: cloud.time,
  apiUrl: cloud.data.api_url,
  conclusion: cloud.data.conclusion ?? null,
});

/**
 * One pull request's stream, forever: (re)subscribe (the POST returns the live subscription, or a
 * new one once it expired after 24h) and read until the stream ends, then attach again. Nothing
 * is replayed, so every attach after the first yields a `gap`, once the stream is open. Failures
 * are yielded and retried with backoff; a stream that ended without a single frame counts as one.
 * A refusal retrying cannot fix throws `StreamsUnavailableError`.
 */
export async function* follow(
  ctx: StreamsContext,
  target: PullRequestTarget,
): AsyncGenerator<PullRequestWake> {
  let attached = false;
  let failures = 0;
  while (!ctx.signal.aborted) {
    let delay = 0;
    try {
      const body = await open(ctx, (await subscribe(ctx, target, EVENT_TYPES)).events_url);
      if (attached) yield { pullRequest: target, gap: true };
      attached = true;
      delay = 1;
      for await (const frame of frames(body)) {
        // A stream that only says goodbye is no sign of life: it backs off like a failure.
        if (frame.type === "end") break;
        failures = 0;
        delay = 0;
        if (frame.type === "event") yield { pullRequest: target, event: toEvent(frame.event) };
      }
    } catch (error) {
      if (ctx.signal.aborted) return;
      if (error instanceof StreamsUnavailableError) throw error;
      yield { pullRequest: target, error: error as Error };
      delay = 1;
    }
    if (delay) await ctx.sleep(backoffMs(ctx.intervalMs, ++failures), ctx.signal);
  }
}

const REPO = /^[\w.-]+\/[\w.-]+$/;

/**
 * Validates and dedupes the targets, then runs `each` per pull request side by side until
 * `signal` aborts or one throws. Throws `TypeError` for a malformed target.
 */
export async function* perPullRequest<T>(
  options: WatchPullRequestsOptions,
  each: (ctx: StreamsContext, target: PullRequestTarget) => AsyncGenerator<T>,
): AsyncGenerator<T> {
  const unique = new Map<string, PullRequestTarget>();
  for (const target of options.pullRequests) {
    const { repo, number } = target;
    if (!REPO.test(repo) || !Number.isSafeInteger(number) || number < 1) {
      throw new TypeError(`invalid pull request ${repo}#${number}`);
    }
    const key = `${repo.toLowerCase()}#${number}`;
    if (!unique.has(key)) unique.set(key, target);
  }
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(options.signal ? [options.signal] : [])]);
  const ctx: StreamsContext = {
    githubToken: options.githubToken,
    fetch: options.fetch ?? fetch,
    signal,
    sleep: options.sleep ?? defaultSleep,
    intervalMs: options.intervalMs ?? 5000,
  };
  try {
    yield* merge([...unique.values()].map((target) => each(ctx, target)));
  } finally {
    stop.abort();
  }
}

/**
 * Follows pull requests through GitHub Event Streams until `signal` aborts and yields each event
 * as GitHub sent it, with nothing fetched: for callers that only need to know when to read a pull
 * request again. Subscribes to every Event Streams type, so all callers share one subscription per
 * pull request; subscriptions are never deleted (that would end every other reader's stream) and
 * expire after 24h. Throws `StreamsUnavailableError` when GitHub refuses a subscription for good
 * (Event Streams not enabled for the account, the 100-subscription cap, no access), and
 * `TypeError` for a malformed target. Use `streamPullRequestEvents` for filterable envelopes.
 */
export function watchPullRequests(
  options: WatchPullRequestsOptions,
): AsyncGenerator<PullRequestWake> {
  return perPullRequest(options, follow);
}
