import type { Cursor } from "../watch/cursor.ts";
import { AuthError } from "./errors.ts";
import { pollPages, type PageResult } from "./poll.ts";
import { serveStream } from "./serve.ts";
import type { EventSourceConfig } from "./source.ts";
import type { WaitQuery } from "./wait.ts";

/** One poll's result, naming its owner (relay only), or the owners an auth error cut off. */
export type Polled = (PageResult & { owner?: string }) | { uncovered: AuthError; owners: string[] };

/** Turns the `AuthError` that ends a poll into a result, so the other owners carry on. */
async function* coverage(
  owners: string[],
  owner: string | undefined,
  poll: AsyncGenerator<PageResult>,
): AsyncGenerator<Polled> {
  try {
    for await (const result of poll) yield owner ? { ...result, owner } : result;
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    yield { uncovered: error, owners };
  }
}

/**
 * One poll per owner for a relay; a single poll for a `serve`, which is already scoped (an auth
 * error there leaves every requested owner, or `""` when none was named, uncovered).
 */
export function openPolls(
  source: EventSourceConfig,
  query: WaitQuery,
  owners: string[],
  cursor: Cursor,
  signal: AbortSignal,
): AsyncGenerator<Polled>[] {
  if (source.kind === "serve") {
    return [
      coverage(
        owners.length > 0 ? owners : [""],
        undefined,
        serveStream(source, query, signal, cursor),
      ),
    ];
  }
  return owners.map((owner) =>
    coverage(
      [owner],
      owner,
      pollPages({
        ...query,
        url: source.url,
        token: source.token,
        owner,
        signal,
        after: (cursor.owners?.[owner] ?? cursor).sk,
      }),
    ),
  );
}
