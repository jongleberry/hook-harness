import type { Envelope, EventsPage } from "@hook-harness/protocol";

import type { Cursor } from "./cursor.ts";

/** What a `serve` gap adds to a page. */
export interface GapInfo {
  /**
   * The gap's resume point (its SSE `id`: a delivery id and sort key). Resuming from it, not
   * from the page's sort key, is what stops the same gap being reported again. It applies from
   * the gap frame onward: `page.events` are the ones after it.
   */
  checkpoint?: string;
  /** Events that came before the gap frame in the same chunk, with their sort key. */
  before?: { events: Envelope[]; cursor: string };
}

/**
 * One poll: a page of events, or the error that poll hit (retried by the source). `owner` is
 * set when the source reads several owners, naming the one this result came from.
 */
export type PollResult = (
  | ({
      page: EventsPage;
    } & GapInfo)
  | { error: Error }
) & { owner?: string };

/**
 * Where `wait` and `tail` get batches from. The relay poller is one implementation; a local
 * `serve` fan-out can be another without touching filter, settle, or cursor logic.
 * `delay()` is asked for the sleep before each next poll so callers can shorten it; without one
 * the source sleeps its interval.
 */
export interface EventSource {
  poll(start: Cursor, delay?: () => number, signal?: AbortSignal): AsyncGenerator<PollResult>;
}
