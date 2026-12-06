import { StreamsError, StreamsUnavailableError } from "../errors.ts";
import { backoffMs } from "../events.ts";
import { merge } from "../merge.ts";
import { defaultSleep } from "../sleep.ts";
import { toEnvelope, EVENT_TYPES } from "./envelope.ts";
import { frames } from "./frames.ts";
import { githubHeaders, subscribe } from "./github.ts";
import type { PullRequestTarget, StreamBatch, StreamsContext } from "./types.ts";

export interface StreamPullRequestEventsOptions {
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

/**
 * One pull request's stream, forever: (re)subscribe (the POST returns the live subscription, or a
 * new one once it expired after 24h) and read until the stream ends, then attach again. Nothing
 * is replayed, so every attach after the first yields an empty batch with `gap: true`, once the
 * stream is open. Failures are yielded and retried with backoff; a stream that ended without a
 * single frame counts as one. A refusal retrying cannot fix throws `StreamsUnavailableError`.
 */
async function* follow(
  ctx: StreamsContext,
  target: PullRequestTarget,
): AsyncGenerator<StreamBatch> {
  let attached = false;
  let failures = 0;
  while (!ctx.signal.aborted) {
    let delay = 0;
    try {
      const body = await open(ctx, (await subscribe(ctx, target, EVENT_TYPES)).events_url);
      if (attached) yield { pullRequest: target, events: [], gap: true };
      attached = true;
      delay = 1;
      for await (const frame of frames(body)) {
        // A stream that only says goodbye is no sign of life: it backs off like a failure.
        if (frame.type === "end") break;
        failures = 0;
        delay = 0;
        const envelope = frame.type === "event" && (await toEnvelope(ctx, target, frame.event));
        if (envelope) yield { pullRequest: target, events: [envelope], gap: false };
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
 * Follows pull requests through GitHub Event Streams until `signal` aborts, yielding
 * `{pullRequest, events, gap}` as events arrive or `{pullRequest, error}` for a transient failure
 * (retried). Throws `StreamsUnavailableError` when GitHub refuses a subscription for good, and
 * `TypeError` for a malformed target. Subscriptions are never deleted (that would end every other
 * reader's stream); they expire after 24h.
 */
export async function* streamPullRequestEvents(
  options: StreamPullRequestEventsOptions,
): AsyncGenerator<StreamBatch> {
  for (const { repo, number } of options.pullRequests) {
    if (!REPO.test(repo) || !Number.isSafeInteger(number) || number < 1) {
      throw new TypeError(`invalid pull request ${repo}#${number}`);
    }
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
  const unique = new Map<string, PullRequestTarget>();
  for (const t of options.pullRequests) {
    const key = `${t.repo.toLowerCase()}#${t.number}`;
    if (!unique.has(key)) unique.set(key, t);
  }
  try {
    yield* merge([...unique.values()].map((target) => follow(ctx, target)));
  } finally {
    stop.abort();
  }
}
