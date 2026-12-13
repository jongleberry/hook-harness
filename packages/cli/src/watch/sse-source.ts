import type { Envelope, EventFilter } from "@hook-harness/protocol";

import { decodeCursor, encodeCursor, gapPosition } from "./cursor.ts";
import { createSseParser, type SseItem } from "./sse-parser.ts";
import { AuthError, BadRequestError } from "../client/errors.ts";
import { backoffMs } from "../client/events.ts";
import type { EventSource, PollResult } from "./types.ts";

/** What the stream needs from its caller; the CLI's `Ctx` satisfies it. */
export interface SseContext {
  fetch: typeof fetch;
  signal: AbortSignal;
  /** Resolves after `ms`, or early when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export interface SseOptions {
  /** Base URL of a running `hook-harness serve`. */
  url: string;
  /** Bearer token for `serve --auth-token`; empty means none. */
  token: string;
  filters: EventFilter[];
  intervalMs: number;
}

function skOf(text: string): string | undefined {
  try {
    return decodeCursor(text).sk;
  } catch {
    return undefined;
  }
}

export function eventsUrl(base: string, filters: EventFilter[]): string {
  const url = new URL("events", base.endsWith("/") ? base : `${base}/`);
  // Keep space for Last-Event-ID and auth under Node's 16 KiB header limit.
  // Every consumer applies the original filters again after receiving the page.
  const baseUrl = url.href;
  for (const filter of filters) {
    url.searchParams.append("filter", JSON.stringify(filter));
    if (url.href.length > 8192) return baseUrl;
  }
  return url.href;
}

interface Taken {
  id: string | undefined;
  event?: Envelope;
  gap: boolean;
}

function take(item: SseItem): Taken {
  if (item.type === "comment") return { id: undefined, gap: false };
  if (item.event === "envelope") {
    return { id: item.id, event: JSON.parse(item.data) as Envelope, gap: false };
  }
  if (item.event === "gap") {
    const { cursor } = JSON.parse(item.data) as { cursor?: string };
    return { id: cursor && gapPosition(cursor) ? cursor : undefined, gap: true };
  }
  return { id: undefined, gap: false };
}

/**
 * Reads a local `serve` over SSE. Each network chunk becomes one page; heartbeats become empty
 * pages so `wait` can still observe its timeout. A dropped stream is an error result, retried
 * with the relay's backoff and resumed from the last `id` received.
 */
export function sseSource(ctx: SseContext, options: SseOptions): EventSource {
  return {
    // `start` is sent as `Last-Event-ID` on the first connect.
    async *poll(start, _delay, signal = ctx.signal): AsyncGenerator<PollResult> {
      let sk = start.sk;
      // The ring needs only the last delivery. Keep the full history locally for deduplication.
      let lastId = encodeCursor({
        sk: start.sk,
        seen: start.seen.slice(-1),
        ...(start.times ? { times: start.times.slice(-1) } : {}),
      });
      const url = eventsUrl(options.url, options.filters);
      let failures = 0;
      while (!signal.aborted) {
        try {
          const headers: Record<string, string> = {
            accept: "text/event-stream",
            "last-event-id": lastId,
          };
          if (options.token) headers.authorization = `Bearer ${options.token}`;
          const response = await ctx.fetch(url, {
            headers,
            signal,
          });
          if (response.status === 401 || response.status === 403) {
            throw new AuthError(`serve rejected the token (HTTP ${response.status})`);
          }
          if (response.status === 431)
            throw new BadRequestError(431, "serve request headers too large (HTTP 431)");
          if (!response.ok || !response.body) {
            throw new Error(`serve returned HTTP ${response.status}`);
          }
          failures = 0;
          const parser = createSseParser();
          const decoder = new TextDecoder();
          for await (const chunk of response.body) {
            let events: Envelope[] = [];
            let gap = false;
            let checkpoint: string | undefined;
            let before: { events: Envelope[]; cursor: string } | undefined;
            for (const item of parser.push(decoder.decode(chunk, { stream: true }))) {
              const taken = take(item);
              const idSk = taken.id ? skOf(taken.id) : undefined;
              if (taken.gap && taken.id && idSk) {
                // Frame order matters: what arrived before the gap does not use its checkpoint.
                if (events.length > 0 || before) {
                  before = { events: [...(before?.events ?? []), ...events], cursor: sk };
                  events = [];
                }
                checkpoint = taken.id;
              }
              if (taken.id && idSk) {
                lastId = taken.id;
                sk = idSk;
              }
              if (taken.event) events.push(taken.event);
              gap ||= taken.gap;
            }
            yield {
              page: { events, cursor: sk, gap },
              ...(checkpoint ? { checkpoint } : {}),
              ...(before ? { before } : {}),
            };
          }
          throw new Error("serve closed the stream");
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof AuthError || error instanceof BadRequestError) throw error;
          failures += 1;
          yield { error: error as Error };
          await ctx.sleep(backoffMs(options.intervalMs, failures), signal);
        }
      }
    },
  };
}
