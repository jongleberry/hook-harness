import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

import { UsageError } from "../args.ts";
import type { ClientConfig } from "../client/config.ts";
import { stateDir } from "../watch/store.ts";

const status = z.enum(["queued", "waiting", "in_progress", "completed"]);
const timestamp = z.int().nonnegative();
const seedSchema = z.object({
  since: timestamp,
  owners: z.array(
    z.object({
      owner: z.string(),
      jobs: z.array(z.object({ id: z.int().positive(), status })),
    }),
  ),
});

const stateSchema = z.object({
  version: z.literal(1),
  since: timestamp,
  seeded: z.boolean(),
  owners: z.array(
    z.object({
      owner: z.string(),
      cursor: z.string(),
      jobs: z.record(z.string(), z.object({ status, at: timestamp })),
    }),
  ),
});
export type QueueState = z.infer<typeof stateSchema>;
export type Partition = QueueState["owners"][number];

/** Never combine state from different relay installations, token scopes or sets of owners. */
export function queuePath(env: NodeJS.ProcessEnv, client: ClientConfig, owners: string[]): string {
  const key = createHash("sha256")
    .update(JSON.stringify([client.url, client.token, owners.toSorted()]))
    .digest("hex");
  return join(stateDir(env), "queue", key + ".json");
}

export async function loadQueue(
  path: string,
  owners: string[],
  now: number,
  since?: number,
  seedPath?: string,
): Promise<QueueState> {
  if (seedPath === undefined && since === undefined) {
    try {
      return stateSchema.parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(
          "Cannot read the queue cache. Reconcile with --seed or rebuild with --since",
          { cause: error },
        );
      }
    }
  }
  const seed =
    seedPath === undefined
      ? undefined
      : seedSchema.parse(JSON.parse(await readFile(seedPath, "utf8")));
  const start = seed?.since ?? since ?? now - 30 * 60_000;
  if (start > now || start <= now - 86_400_000)
    throw new UsageError("queue needs a start time within the last 24h");
  if (
    seed &&
    (seed.owners.length !== owners.length ||
      owners.some((owner) => !seed.owners.some((o) => o.owner === owner)))
  ) {
    throw new UsageError("queue --seed must cover exactly the requested owners");
  }
  return {
    version: 1,
    since: start,
    seeded: !!seed,
    owners: owners.map((owner) => {
      const jobs = seed?.owners.find((o) => o.owner === owner)?.jobs ?? [];
      return {
        owner,
        cursor: String(start),
        jobs: Object.fromEntries(jobs.map((job) => [job.id, { status: job.status, at: start }])),
      };
    }),
  };
}

/** A cursor and its jobs commit together, only after every partition caught up. */
export async function saveQueue(path: string, state: QueueState): Promise<void> {
  const temp = path + "." + randomUUID();
  await writeFile(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}

/** Acquire per refresh so another process can reconcile while a watcher sleeps. */
export async function withQueueLock<T>(path: string, work: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = path + ".lock";
  await mkdir(lock, { mode: 0o700 });
  try {
    return await work();
  } finally {
    await rmdir(lock);
  }
}
