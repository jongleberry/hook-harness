import { parse, str, UsageError } from "../args.ts";
import { resolveClient } from "../client/config.ts";
import { parseDuration, parseSince } from "../duration.ts";
import { refresh } from "../queue/refresh.ts";
import { loadQueue, queuePath, saveQueue, withQueueLock } from "../queue/state.ts";
import type { Command } from "../types.ts";
import { ownerList } from "../watch/session.ts";

const HELP = `hook-harness queue --owner <org[,org...]> [flags]

Count running and queued Actions jobs across owners via workflow_job events.
Initial replay covers 30 minutes and can miss jobs already active at the start.
Reconcile with --seed for a baseline. Counts depend on relay coverage.

  --owner <org>     Repeat or comma-separate owners
  --watch           Keep printing snapshots until interrupted
  --interval <d>    Time between snapshots (default 15s)
  --json            Print one JSON object per snapshot
  --since <d|ISO>   Replace saved state with a replay within the last 24h
  --seed <file>     Replace saved state with a snapshot and replay from its start
  -h, --help        Show help`;

function table(result: Awaited<ReturnType<typeof refresh>>): string {
  const width = Math.max(7, ...result.owners.map((row) => row.owner.length));
  const row = (name: string, running: string | number, queued: string | number) =>
    name.padEnd(width) + String(running).padStart(10) + String(queued).padStart(9);
  return [
    result.at + (result.seeded ? "   Snapshot from " : "   Relay only since ") + result.since,
    row("Owner", "Running", "Queued"),
    ...result.owners.map((o) => row(o.owner, o.running, o.queued)),
    row("Total", result.total.running, result.total.queued),
  ].join("\n");
}

export const queue: Command = async (args, ctx) => {
  const { values, positionals } = parse(args, {
    owner: { type: "string", multiple: true },
    interval: { type: "string" },
    since: { type: "string" },
    seed: { type: "string" },
    watch: { type: "boolean" },
    json: { type: "boolean" },
  });
  if (values.help) {
    ctx.out(HELP);
    return 0;
  }
  const owners = ownerList(values);
  if (positionals.length || !owners.length || owners.some((o) => !/^[a-z0-9_-]+$/.test(o)))
    throw new UsageError("queue requires --owner <org[,org...]> (see queue --help)");
  const interval = parseDuration(str(values, "interval") ?? "15s", "interval");
  const since = str(values, "since");
  const seed = str(values, "seed");
  if (since !== undefined && seed !== undefined) throw new UsageError("choose --seed or --since");
  const client = await resolveClient(ctx.env);
  const path = queuePath(ctx.env, client, owners);
  const now = ctx.now().getTime();
  let start = since === undefined ? undefined : parseSince(since, now);
  let snapshot = seed;
  do {
    // Another command may have reconciled this owner set while the watcher slept.
    const result = await withQueueLock(path, async () => {
      const state = await loadQueue(path, owners, ctx.now().getTime(), start, snapshot);
      state.owners.sort((a, b) => owners.indexOf(a.owner) - owners.indexOf(b.owner));
      const counts = await refresh(state, client, ctx);
      await saveQueue(path, state);
      return counts;
    });
    ctx.out(values.json ? JSON.stringify(result) : table(result));
    if (!values.watch) break;
    start = snapshot = undefined;
    await ctx.sleep(interval, ctx.signal);
  } while (!ctx.signal.aborted);
  return 0;
};
