import type { Envelope } from "@hook-harness/protocol";

import type { ClientConfig } from "../client/config.ts";
import { fetchEventsPage } from "../client/events.ts";
import type { Ctx } from "../types.ts";
import type { Partition, QueueState } from "./state.ts";

const actions = ["queued", "waiting", "in_progress", "completed"] as const;

function apply(partition: Partition, event: Envelope, since: number): void {
  if (event.event !== "workflow_job" || event.owner.toLowerCase() !== partition.owner) return;
  const status = actions.find((action) => event.action === action);
  const at = Date.parse(event.receivedAt);
  if (!status || at < since) return;
  // The envelope carries workflow_job.html_url. Names and run ids are shared by matrix jobs.
  const id = event.url?.match(/\/job\/(\d+)$/)?.[1];
  if (!id || !Number.isFinite(at)) throw new Error("cannot identify workflow job or delivery time");
  const last = partition.jobs[id];
  // Approval can move a queued job to waiting and back. Later stages are final for this id.
  if (last?.status === "completed") return;
  if (last && status !== "completed" && (last.at > at || last.status === "in_progress")) return;
  partition.jobs[id] = { status, at };
}

async function catchUp(
  partition: Partition,
  since: number,
  client: ClientConfig,
  ctx: Ctx,
): Promise<void> {
  const { owner } = partition;
  for (;;) {
    const page = await fetchEventsPage({
      ...client,
      owner,
      after: partition.cursor,
      payload: false,
      limit: 500,
      filters: [{ event: "workflow_job", action: [...actions] }],
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(30_000)]),
      fetch: ctx.fetch,
    });
    if (page.gap)
      throw new Error(`relay gap for ${owner}. Reconcile with --seed or rebuild with --since`);
    if (page.more && page.cursor === partition.cursor)
      throw new Error("relay cursor did not advance");
    for (const event of page.events) apply(partition, event, since);
    partition.cursor = page.cursor;
    if (!page.more) break;
  }
  // Keep terminal states across overlap replays and late deliveries. Active jobs live until completion.
  const cutoff = ctx.now().getTime() - 10 * 60_000;
  for (const [id, job] of Object.entries(partition.jobs)) {
    if (job.status === "completed" && job.at < cutoff) delete partition.jobs[id];
  }
}

export async function refresh(state: QueueState, client: ClientConfig, ctx: Ctx) {
  // A relay partition can only be queried by a single owner.
  await Promise.all(state.owners.map((partition) => catchUp(partition, state.since, client, ctx)));
  const total = { running: 0, queued: 0 };
  const owners = state.owners.map(({ owner, jobs }) => {
    let running = 0;
    let queued = 0;
    for (const { status } of Object.values(jobs)) {
      if (status === "queued") queued++;
      if (status === "in_progress") running++;
    }
    total.running += running;
    total.queued += queued;
    return { owner, running, queued };
  });
  return {
    at: ctx.now().toISOString(),
    since: new Date(state.since).toISOString(),
    seeded: state.seeded,
    owners,
    total,
  };
}
