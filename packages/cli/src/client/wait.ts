import { setTimeout } from "node:timers/promises";

import type { Envelope, EventFilter } from "@hook-harness/protocol";

import { encodeCursor } from "../watch/cursor.ts";
import type { AuthError } from "./errors.ts";
import { queryFilters } from "./events.ts";
import { merge } from "./merge.ts";
import { defaultSleep } from "./poll.ts";
import { accept, serveFilters } from "./serve.ts";
import { checkSource, type EventSourceConfig } from "./source.ts";
import { startCursor } from "./start.ts";
import { openPolls } from "./wait-polls.ts";

/** What to read; the same options `pollEvents` takes. */
export interface WaitQuery {
  /** `owner/name` values; empty or absent means every repo the token covers. */
  repos?: string[];
  filters?: EventFilter[];
  /** Preset names, as `--on` takes them. */
  on?: string[];
  /** Include the webhook payload (default true); not applied to a `serve`. */
  payload?: boolean;
  /** Sleep between polls when caught up, and the backoff base (default 5000). */
  intervalMs?: number;
  fetch?: typeof fetch;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface WaitCommon extends Omit<WaitQuery, "sleep"> {
  /** A `cursor` from `pollEvents`, `waitForEvents` or `hook-harness wait`. */
  after?: string;
  /** Start time when there is no `after` (and for owners `after` lacks); absent means now. */
  since?: Date;
  /** Give up and resolve with `timedOut: true` after this long without a match (default 240000). */
  timeoutMs?: number;
  /** Keep collecting this long after the first match (default 10000; 0 returns at once). */
  settleMs?: number;
  /** Rejects with `signal.reason` when aborted. */
  signal?: AbortSignal;
  /** Resolves after `ms`, or early when `signal` aborts. Must not reject. */
  sleep?: WaitQuery["sleep"];
  now?: () => Date;
  /**
   * Called once per transient poll error (a 5xx or network failure that will be retried), with
   * the owner whose poll failed, or `undefined` for a `serve`. Not called for a 401/403 (see
   * `uncovered`) or an error that throws. Aborting `signal` from here rejects the wait with
   * `signal.reason`; throwing from here rejects it with that error.
   */
  onError?: (error: Error, owner: string | undefined) => void;
}

export type WaitForEventsOptions = WaitCommon &
  (
    | { source: EventSourceConfig; owner?: string | string[] }
    | { source?: undefined; url: string; token: string; owner: string | string[] }
  );

type Loose = WaitCommon & {
  source?: EventSourceConfig;
  url?: string;
  token?: string;
  owner?: string | string[];
};

export interface WaitResult {
  events: Envelope[];
  /** Pass as `after` to resume; the same format `hook-harness wait --after` takes. */
  cursor: string;
  /** True when a start point is older than the relay's 24h retention: re-sync now. */
  gap: boolean;
  timedOut: boolean;
  /** Owners whose token the relay (or `serve`) refused; their polling stopped. */
  uncovered: { owner: string; error: AuthError }[];
}

/**
 * Blocks until events match, then lets the burst settle for `settleMs` and resolves with them;
 * or resolves with `timedOut: true` after `timeoutMs`. Each event is delivered once. A 401/403
 * for one owner stops that owner only and lists it in `uncovered`; with every owner uncovered it
 * resolves at once. Transient errors are retried until the timeout, when the last one throws.
 * `BadRequestError`, `InvalidCursorError`, `TypeError` (bad URL or preset, no owner) throw, and
 * so does aborting `signal` (its reason), discarding what was collected, and so does `onError`
 * throwing (its error).
 */
export async function waitForEvents(options: WaitForEventsOptions): Promise<WaitResult> {
  const {
    source: given,
    url,
    token,
    owner,
    after,
    since,
    timeoutMs = 240_000,
    settleMs = 10_000,
    now = () => new Date(),
    signal: outer,
    sleep = defaultSleep,
    onError,
    ...rest
  } = options as Loose;
  const source = given ?? { kind: "relay" as const, url: url!, token: token! };
  checkSource(source);
  const owners = [...new Set([owner ?? []].flat().map((name) => name.toLowerCase()))];
  if (source.kind === "relay" && owners.length === 0) throw new TypeError("owner is required");
  const filters = source.kind === "serve" ? serveFilters(rest) : queryFilters(rest);
  const startedAt = now().getTime();
  let cursor = startCursor(source.kind === "serve", owners, after, since, now());
  const ordered = cursor.owners !== undefined;
  let settleAt: number | undefined;
  const matched: Envelope[] = [];
  const uncovered: WaitResult["uncovered"] = [];
  // Each owner's latest transient failure, cleared by that owner's next page.
  const errors = new Map<string, Error>();
  const lastError = (): Error | undefined => [...errors.values()].at(-1);
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(outer ? [outer] : [])]);
  // Wakes at the deadline, and at the end of the settle window, rather than a poll later.
  const clamped: WaitQuery["sleep"] = (ms, s) => {
    const limits = [startedAt + timeoutMs, ...(settleAt === undefined ? [] : [settleAt])];
    return sleep(Math.max(0, Math.min(ms, ...limits.map((at) => at - now().getTime()))), s);
  };
  const finish = (gap: boolean, timedOut: boolean): WaitResult => ({
    // Several owners' polls interleave, so put their events back in time order.
    events: ordered
      ? matched.toSorted((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt))
      : matched,
    cursor: encodeCursor(cursor),
    gap,
    timedOut,
    uncovered,
  });
  const polls = openPolls(source, { ...rest, sleep: clamped }, owners, cursor, signal);
  const results = merge(polls)[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = results.next();
      next.catch(() => undefined); // Lost to the deadline: its rejection is not ours to report.
      // Independent of the polls, which can all be blocked on I/O (an idle stream, a stalled fetch).
      const wake = new AbortController();
      const at = settleAt ?? startedAt + timeoutMs;
      const delay = Math.max(0, at - now().getTime());
      // Cancelling the timer rejects it; only the result of the race that cancelled it is read.
      const deadline = setTimeout(delay, "deadline" as const, { signal: wake.signal }).catch(
        () => "deadline" as const,
      );
      const aborted = new Promise<"aborted">((resolve) => {
        if (outer?.aborted) resolve("aborted");
        outer?.addEventListener("abort", () => resolve("aborted"), { signal: wake.signal });
      });
      const step = await Promise.race([next, deadline, aborted]).finally(() => wake.abort());
      if (step === "aborted") break;
      if (step === "deadline") {
        if (matched.length === 0 && lastError()) throw lastError();
        return finish(false, matched.length === 0);
      }
      if (step.done) break;
      const result = step.value;
      const elapsed = now().getTime() - startedAt;
      if ("uncovered" in result) {
        uncovered.push(...result.owners.map((name) => ({ owner: name, error: result.uncovered })));
      } else if ("error" in result) {
        const key = result.owner ?? "";
        errors.delete(key); // Re-insert so the newest error is last.
        errors.set(key, result.error);
        onError?.(result.error, result.owner);
        outer?.throwIfAborted();
        if (matched.length > 0) return finish(false, false);
        if (elapsed >= timeoutMs) throw result.error;
      } else {
        errors.delete(result.owner ?? "");
        const taken = accept(cursor, result.page, filters, result.owner, result.checkpoint);
        cursor = taken.cursor;
        matched.push(...taken.events);
        if (result.page.gap) return finish(true, false);
        if (matched.length > 0) settleAt ??= now().getTime() + settleMs;
        if (settleAt !== undefined && now().getTime() >= settleAt) return finish(false, false);
        if (matched.length === 0 && elapsed >= timeoutMs) {
          // Another owner still failing: report it, as the deadline would.
          if (lastError()) throw lastError();
          return finish(false, true);
        }
      }
    }
  } finally {
    stop.abort();
  }
  outer?.throwIfAborted();
  return finish(false, false);
}
