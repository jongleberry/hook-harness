import type { Entry } from "./buffer.ts";

/** SSE comment used as a heartbeat; ignored by EventSource clients. */
export const PING = ": ping\n\n";

/** `data` is single-line JSON, so one `data:` field always suffices. */
export function envelopeFrame(entry: Entry): string {
  return `id: ${entry.id}\nevent: envelope\ndata: ${JSON.stringify(entry.event)}\n\n`;
}

/**
 * `cursor` is a bounded downstream position (a buffered event's id), or absent when the buffer
 * is empty: the client then keeps its own cursor.
 */
export function gapFrame(cursor?: string): string {
  return `event: gap\ndata: ${JSON.stringify(cursor ? { cursor } : {})}\n\n`;
}
