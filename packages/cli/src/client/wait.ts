import type { Envelope, EventFilter } from "@hook-harness/protocol";

import { encodeCursor } from "../watch/cursor.ts";
import { collectPages } from "./collect.ts";
import type { AuthError } from "./errors.ts";
import { queryFilters } from "./events.ts";
import { merge } from "./merge.ts";
import { defaultSleep } from "./poll.ts";
import { serveFilters } from "./serve.ts";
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
  const cursor = startCursor(source.kind === "serve", owners, after, since, now());
  const result = await collectPages({
    cursor,
    filters,
    timeoutMs,
    settleMs,
    now,
    signal: outer,
    onError,
    poll(signal, remaining) {
      const clamped: WaitQuery["sleep"] = (ms, s) => sleep(Math.min(ms, remaining()), s);
      return merge(openPolls(source, { ...rest, sleep: clamped }, owners, cursor, signal));
    },
  });
  outer?.throwIfAborted();
  return { ...result, cursor: encodeCursor(result.cursor) };
}
