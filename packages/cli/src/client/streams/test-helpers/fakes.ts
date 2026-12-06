import { vi } from "vitest";

import type { StreamsContext } from "../types.ts";

export type Reply = Response | Error | object | ((call: number) => Response | Error | object);

const SEQ = Symbol("sequence");
export type Seq = { [SEQ]: Reply[] };

/** Replies for one route in call order; the last repeats. */
export const seq = (...replies: Reply[]): Seq => ({ [SEQ]: replies });

export interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A streaming Response whose body yields each chunk, then closes. */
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

/** The SSE frame Event Streams sends for a CloudEvent. */
export const frame = (event: { id: string; type: string }): string =>
  `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

export const KEEP_ALIVE = ": keep-alive\n\n";
export const END = 'event: github.stream.end\ndata: {"outcome":"subscription_ended"}\n\n';

/**
 * A fetch answering by `"METHOD url"`. A list of replies is used in order, the last repeating;
 * a reply may be a function of the call number. Anything unrouted is a 404.
 */
export function fakeFetch(routes: Record<string, Reply | Seq>, onCall?: (call: Call) => void) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const key = `${method} ${String(input)}`;
    const call = {
      method,
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: init?.body as string | undefined,
    };
    calls.push(call);
    onCall?.(call);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    const entry = routes[key];
    let reply: Reply | undefined =
      typeof entry === "object" && SEQ in entry
        ? entry[SEQ][Math.min(count, entry[SEQ].length) - 1]
        : (entry as Reply | undefined);
    if (typeof reply === "function") reply = reply(count);
    if (reply === undefined) return Response.json({ message: "Not Found" }, { status: 404 });
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  });
  return { calls, fetch: fn as unknown as typeof globalThis.fetch };
}

/** A context with no network and a sleep that records instead of waiting. */
export function context(fetch: typeof globalThis.fetch, over: Partial<StreamsContext> = {}) {
  const sleeps: number[] = [];
  const ctx: StreamsContext = {
    githubToken: "gh_token",
    fetch,
    signal: new AbortController().signal,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    intervalMs: 5000,
    ...over,
  };
  return { ctx, sleeps };
}
