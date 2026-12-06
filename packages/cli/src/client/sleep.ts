import { setTimeout } from "node:timers/promises";

/** Resolves after `ms`, or early when `signal` aborts. Never rejects. */
export const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  setTimeout(ms, undefined, { signal }).catch(() => undefined);
