import { matches, type Envelope, type EventFilter } from "@hook-harness/protocol";

import { encodeCursor, forOwners } from "../watch/cursor.ts";
import { NoEventSourceError, StreamsUnavailableError } from "./errors.ts";
import { queryFilters, type EventsQuery } from "./events.ts";
import { merge } from "./merge.ts";
import type { SourceOptions } from "./plan.ts";
import type { EventsBatch } from "./poll.ts";
import { crossSourceDedupe, type SourceName } from "./streams/dedupe.ts";
import { relayOnly } from "./streams/needs-relay.ts";
import { streamPullRequestEvents } from "./streams/stream.ts";
import type { PullRequestTarget } from "./streams/types.ts";

export interface StreamsPoll extends Pick<SourceOptions, "onSourceUnavailable"> {
  pullRequests: PullRequestTarget[];
  githubToken: string;
  /** The poll's `filters` and `on`, applied locally to stream events. */
  query: Pick<EventsQuery, "filters" | "on">;
  /** The poll's owners (lowercase), for the cursor streams alone report. */
  owners: string[];
  /** The relay's poll, when it runs; given the signal that stops everything. */
  relay: ((signal: AbortSignal) => AsyncGenerator<EventsBatch>) | undefined;
  /** The cursor to report until the relay has one: the relay's starting point, or now. */
  cursor: string;
  signal?: AbortSignal | undefined;
  fetch?: typeof fetch | undefined;
  sleep?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
  intervalMs?: number | undefined;
}

type Labelled = { source: SourceName; batch: EventsBatch };

async function* labelled(source: SourceName, batches: AsyncGenerator<EventsBatch>) {
  for await (const batch of batches) yield { source, batch } as Labelled;
}

/** The cursor streams alone report: the relay's format, positioned at `now`. */
export function streamsCursor(owners: string[], now: number): string {
  const here = () => ({ sk: String(now), seen: [] });
  return encodeCursor(forOwners(here(), owners, here));
}

/** Event Streams as `EventsBatch`es: local filters applied, nothing yielded for no news. */
async function* streamBatches(
  poll: StreamsPoll,
  filters: EventFilter[],
  signal: AbortSignal,
): AsyncGenerator<EventsBatch> {
  const options = {
    pullRequests: poll.pullRequests,
    githubToken: poll.githubToken,
    signal,
    ...(poll.fetch && { fetch: poll.fetch }),
    ...(poll.sleep && { sleep: poll.sleep }),
    ...(poll.intervalMs !== undefined && { intervalMs: poll.intervalMs }),
  };
  for await (const batch of streamPullRequestEvents(options)) {
    const owner = batch.pullRequest.repo.split("/")[0]!.toLowerCase();
    if ("error" in batch) {
      yield { owner, error: batch.error };
      continue;
    }
    const events = batch.events.filter(
      (event: Envelope) => filters.length === 0 || filters.some((f) => matches(event, f)),
    );
    if (events.length > 0 || batch.gap)
      yield { owner, events, cursor: poll.cursor, gap: batch.gap };
  }
}

/** Streams as above; a refusal retrying cannot fix is reported once and ends only this source. */
async function* guarded(
  poll: StreamsPoll,
  filters: EventFilter[],
  signal: AbortSignal,
): AsyncGenerator<EventsBatch> {
  try {
    yield* streamBatches(poll, filters, signal);
  } catch (error) {
    if (!(error instanceof StreamsUnavailableError)) throw error;
    poll.onSourceUnavailable?.({ source: "streams", reason: error.message, error });
    // With no relay behind it, nothing is left to poll.
    if (!poll.relay) {
      throw new NoEventSourceError(`Event Streams is unavailable: ${error.message}`, {
        cause: error,
      });
    }
  }
}

function reportRelayOnly(poll: StreamsPoll): void {
  const missing = relayOnly(poll.query);
  if (missing.length === 0) return;
  poll.onSourceUnavailable?.({
    source: "relay",
    reason: `no relay is configured, so Event Streams cannot deliver what these ask for: ${missing.join(", ")}`,
  });
}

/**
 * The poll when Event Streams runs: its batches, merged with the relay's when it runs too. An
 * event one source already delivered is dropped from the other; the cursor on a stream batch is
 * the relay's latest, unchanged, or the poll's start when there is no relay.
 */
export async function* withStreams(poll: StreamsPoll): AsyncGenerator<EventsBatch> {
  const filters = queryFilters(poll.query); // Throws `TypeError` for an unknown preset.
  if (!poll.relay) reportRelayOnly(poll);
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(poll.signal ? [poll.signal] : [])]);
  const dedupe = crossSourceDedupe();
  const polls = [labelled("streams", guarded(poll, filters, signal))];
  if (poll.relay) polls.push(labelled("relay", poll.relay(signal)));
  let { cursor } = poll;
  try {
    for await (const { source, batch } of merge(polls)) {
      if ("error" in batch) {
        yield batch;
      } else {
        if (source === "relay") cursor = batch.cursor;
        else if (!poll.relay) cursor = streamsCursor(poll.owners, Date.now());
        const events = poll.relay ? dedupe(source, batch.events) : batch.events;
        yield { ...batch, events, cursor };
      }
    }
  } finally {
    stop.abort();
  }
}
