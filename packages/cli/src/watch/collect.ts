import { collectPages, type Collected } from "../client/collect.ts";
import type { Ctx } from "../types.ts";
import type { Session } from "./session.ts";

/** CLI and MCP cancellation is reported to their callers as an interrupted wait. */
export async function collect(
  session: Session,
  ctx: Ctx,
  onPoll?: (elapsedMs: number) => void,
): Promise<Collected | undefined> {
  const { events, cursor, gap, timedOut } = await collectPages({
    ...session,
    now: ctx.now,
    signal: ctx.signal,
    onPoll,
    poll: (signal, remaining) =>
      session.source.poll(session.cursor, () => Math.min(session.intervalMs, remaining()), signal),
  });
  if (ctx.signal.aborted) return undefined;
  return { events, cursor, gap, timedOut };
}
