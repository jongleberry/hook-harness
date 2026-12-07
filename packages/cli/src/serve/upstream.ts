import type { Ctx } from "../types.ts";
import { advance, encodeCursor, type Cursor } from "../watch/cursor.ts";
import type { Session } from "../watch/session.ts";
import type { RingBuffer } from "./buffer.ts";
import type { Hub } from "./hub.ts";

/** What `/healthz` reports about the relay poll loop. */
export interface Health {
  lastPollAt: string | null;
  lastError: string | null;
  cursor: string;
}

export interface Upstream {
  health: Health;
  cursor: Cursor;
}

export function newUpstream(cursor: Cursor): Upstream {
  return { health: { lastPollAt: null, lastError: null, cursor: encodeCursor(cursor) }, cursor };
}

/**
 * Polls the relay once for everyone, with the same source (retry and backoff) as `tail`.
 * Resolves when the source stops (abort); rejects on auth failure.
 */
export async function pollUpstream(
  session: Session,
  ctx: Ctx,
  upstream: Upstream,
  buffer: RingBuffer,
  hub: Hub,
): Promise<void> {
  const { health } = upstream;
  for await (const result of session.source.poll(upstream.cursor, () => session.intervalMs)) {
    const now = ctx.now();
    health.lastPollAt = now.toISOString();
    buffer.prune(now.getTime());
    if ("error" in result) {
      health.lastError = result.error.message;
      ctx.err(`warning: ${result.error.message}; retrying`);
      continue;
    }
    health.lastError = null;
    // `serve` polls the relay only, never another `serve`, so no gap checkpoint: no `follow`.
    const step = advance(upstream.cursor, result.page, result.owner);
    upstream.cursor = step.next;
    health.cursor = encodeCursor(step.next);
    // The buffer head before this page's events: a bounded id, not the relay's dedup history,
    // and one that leaves this page's events after it for a client resuming from it.
    if (result.page.gap) hub.gap(buffer.head);
    for (const event of step.fresh) {
      // With several owners the summary (earliest) sort key, so time-based replay never skips.
      hub.publish(buffer.push(event, step.next.sk, now.getTime()));
    }
    await session.save(step.next);
  }
}
