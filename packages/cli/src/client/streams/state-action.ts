import { apiUrl, getJson } from "./github.ts";
import { at, text } from "./pick.ts";
import type { PullRequestTarget, StreamsContext } from "./types.ts";

/** Issue event names that mean a `state.changed` event, as the relay's `pull_request` actions. */
const ACTIONS: Record<string, string> = {
  ready_for_review: "ready_for_review",
  convert_to_draft: "converted_to_draft",
  closed: "closed",
  reopened: "reopened",
  merged: "closed",
};

const PAGE = 100;
const MAX_PAGES = 30;
/** The issue event is created within about a second of the state event, on either side. */
const SKEW_MS = 5000;
const RETRY_MS = 2000;

/** The latest state action at or before `until`, from the issue events (oldest first). */
async function latest(
  ctx: StreamsContext,
  target: PullRequestTarget,
  until: number,
): Promise<string | null> {
  let found: string | null = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const path = `/repos/${target.repo}/issues/${target.number}/events?per_page=${PAGE}&page=${page}`;
    const events = await getJson(ctx, apiUrl(path));
    if (!Array.isArray(events)) return found;
    for (const event of events as unknown[]) {
      const action = ACTIONS[text(event, "event") ?? ""];
      if (action && Date.parse(text(event, "created_at") ?? "") <= until) found = action;
    }
    if (events.length < PAGE) break;
  }
  return found;
}

/** When the issue events say nothing: a merged or closed PR was closed, else unknown. */
function fromPullRequest(pr: unknown): string | null {
  return at(pr, "merged") === true || text(pr, "state") === "closed" ? "closed" : null;
}

/**
 * Which change a `state.changed` event at `time` was (ready, draft, close, reopen or merge).
 * The event does not say, so read the issue events, retrying once for their lag, and fall back to
 * the PR's own fields.
 */
export async function stateAction(
  ctx: StreamsContext,
  target: PullRequestTarget,
  time: string,
  pr: unknown,
): Promise<string | null> {
  const until = Date.parse(time) + SKEW_MS;
  const first = await latest(ctx, target, until);
  if (first) return first;
  await ctx.sleep(RETRY_MS, ctx.signal);
  return (await latest(ctx, target, until)) ?? fromPullRequest(pr);
}
