import { matches, type Envelope, type EventFilter, type EventsPage } from "@hook-harness/protocol";

import { advance, encodeCursor, resume, type Cursor } from "../watch/cursor.ts";
import { sseSource } from "../watch/sse-source.ts";
import type { PollResult } from "../watch/types.ts";
import { checkSource, type EventSourceConfig } from "./source.ts";
import { queryFilters } from "./events.ts";
import type { EventsBatch } from "./poll.ts";
import { startCursor } from "./start.ts";
import { withRepos } from "./repos.ts";

/** What reading a `serve` takes beyond its source. */
export interface ServeQuery {
  owner?: string | string[];
  repos?: string[];
  filters?: EventFilter[];
  on?: string[];
  intervalMs?: number;
  fetch?: typeof fetch;
  after?: string;
  since?: Date;
  signal?: AbortSignal;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** `serve` narrows by filter only, so `repos` becomes a `repo` condition on every filter. */
export const serveFilters = (query: Pick<ServeQuery, "repos" | "filters" | "on">): EventFilter[] =>
  withRepos(queryFilters(query), query.repos ?? []);

/** The `serve` SSE stream from `start`, as pages. Throws `AuthError` when `serve` refuses. */
export function serveStream(
  source: EventSourceConfig,
  query: ServeQuery,
  signal: AbortSignal,
  start: Cursor,
): AsyncGenerator<PollResult> {
  const context = { fetch: query.fetch ?? fetch, sleep: query.sleep, signal };
  return sseSource(context, {
    url: source.url,
    token: source.token,
    filters: serveFilters(query),
    intervalMs: query.intervalMs ?? 5000,
  }).poll(start);
}

/** The page's events not delivered before that match `filters` (all when there are none). */
export function accept(
  cursor: Cursor,
  page: EventsPage,
  filters: EventFilter[],
  owner?: string,
  checkpoint?: string,
): { events: Envelope[]; cursor: Cursor } {
  const step = advance(resume(cursor, checkpoint), page, owner);
  const events = step.fresh.filter(
    (event) => filters.length === 0 || filters.some((filter) => matches(event, filter)),
  );
  return { events, cursor: step.next };
}

/** `pollEvents` over a `serve`: each stream chunk is a batch; `AuthError` throws. */
export async function* pollServe(
  source: EventSourceConfig,
  query: ServeQuery,
): AsyncGenerator<EventsBatch> {
  checkSource(source);
  const filters = serveFilters(query);
  const owner = [query.owner].flat()[0] ?? "";
  let cursor = startCursor(true, [], query.after, query.since, new Date());
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(query.signal ? [query.signal] : [])]);
  try {
    for await (const result of serveStream(source, query, signal, cursor)) {
      if ("error" in result) {
        yield { owner, error: result.error };
        continue;
      }
      const next = accept(cursor, result.page, filters, undefined, result.checkpoint);
      cursor = next.cursor;
      yield { owner, events: next.events, cursor: encodeCursor(cursor), gap: result.page.gap };
    }
  } finally {
    stop.abort();
  }
}
