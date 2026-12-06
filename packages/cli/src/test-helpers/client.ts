import type { EventsPage } from "@hook-harness/protocol";

import { encodeCursor } from "../watch/cursor.ts";
import { ev } from "./watch.ts";

export type Reply = Response | Error;

/** A fetch answering from `reply(url, callNumber)`, recording each request. */
export function scripted(reply: (url: URL, call: number) => Reply) {
  const calls: Array<{ url: URL; headers: Record<string, string> }> = [];
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const answer = reply(url, calls.length);
    if (answer instanceof Error) throw answer;
    return answer.clone();
  };
  return { calls, fetch: fetchFn as typeof fetch };
}

/** A clock that only moves when something sleeps. */
export function virtualClock() {
  let at = Date.parse("2026-11-09T00:00:00Z");
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => new Date(at),
    sleep: async (ms: number): Promise<void> => {
      sleeps.push(ms);
      at += ms;
    },
  };
}

export const json = (page: Partial<EventsPage>, status = 200): Response =>
  Response.json({ events: [], cursor: "sk", gap: false, ...page }, { status });

/** A streaming Response that yields each chunk, then closes. */
export const sse = (...chunks: string[]): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

export const frame = (id: string, sk: string, over = {}): string =>
  `id: ${encodeCursor({ sk, seen: [id] })}\nevent: envelope\ndata: ${JSON.stringify(ev(id, 1, over))}\n\n`;
