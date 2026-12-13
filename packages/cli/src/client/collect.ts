import { setTimeout } from "node:timers/promises";
import type { Envelope, EventFilter } from "@hook-harness/protocol";
import { accept } from "./serve.ts";
import type { Polled } from "./wait-polls.ts";
import type { AuthError } from "./errors.ts";
import type { Cursor } from "../watch/cursor.ts";

export interface Collected {
  events: Envelope[];
  cursor: Cursor;
  gap: boolean;
  timedOut: boolean;
}

interface WaitOptions {
  cursor: Cursor;
  filters: EventFilter[];
  timeoutMs: number;
  settleMs: number;
  now(): Date;
  signal: AbortSignal | undefined;
  poll(signal: AbortSignal, remaining: () => number): AsyncGenerator<Polled>;
  onPoll?: ((elapsedMs: number) => void) | undefined;
  onError?: ((error: Error, owner: string | undefined) => void) | undefined;
}

interface Batch extends Collected {
  uncovered: { owner: string; error: AuthError }[];
}

/** One deadline and settle policy for the CLI, MCP and public client, even during stalled I/O. */
export async function collectPages(options: WaitOptions): Promise<Batch> {
  const { now, timeoutMs, settleMs, signal: outer, filters, onError } = options;
  const startedAt = now().getTime();
  let cursor = options.cursor;
  const ordered = cursor.owners !== undefined;
  let settleAt: number | undefined;
  const matched: Envelope[] = [];
  const uncovered: Batch["uncovered"] = [];
  // Each owner's latest transient failure, cleared by that owner's next page.
  const errors = new Map<string, Error>();
  const lastError = (): Error | undefined => [...errors.values()].at(-1);
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, ...(outer ? [outer] : [])]);
  const remaining = () => Math.max(0, (settleAt ?? startedAt + timeoutMs) - now().getTime());
  const finish = (gap: boolean, timedOut: boolean): Batch => ({
    // Several owners' polls interleave, so put their events back in time order.
    events: ordered
      ? matched.toSorted((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt))
      : matched,
    cursor,
    gap,
    timedOut,
    uncovered,
  });
  // Leave one response window before the settle timer cancels an in-flight poll.
  const reserve = Math.min(1000, Math.floor(settleMs / 5));
  const results = options.poll(signal, () => {
    const ms = remaining();
    return settleAt !== undefined && ms > reserve ? ms - reserve : ms;
  });
  try {
    for (;;) {
      const next = results.next();
      next.catch(() => undefined); // Lost to the deadline: its rejection is not ours to report.
      // Independent of the polls, which can all be blocked on I/O (an idle stream, a stalled fetch).
      const wake = new AbortController();
      const delay = remaining();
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
      options.onPoll?.(elapsed);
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
        const taken = accept(cursor, result, filters);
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
  return finish(false, false);
}
