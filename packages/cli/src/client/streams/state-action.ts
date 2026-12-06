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
/**
 * Issue events carry whole seconds and were measured 0.2 to 1.2s before their state event, so
 * only entries in [time - BEFORE_MS, time + AFTER_MS] can be its match. Several changes can land
 * within seconds of each other (draft, close, reopen), so the newest entry up to the event wins,
 * and a later one only when nothing came before it.
 */
const BEFORE_MS = 3000;
const AFTER_MS = 1000;
const RETRY_MS = 2000;

/** The state action whose issue event matches a state event at `time` (issue events are oldest first). */
async function nearest(
  ctx: StreamsContext,
  target: PullRequestTarget,
  time: number,
): Promise<string | null> {
  let before: string | null = null;
  let after: string | null = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const path = `/repos/${target.repo}/issues/${target.number}/events?per_page=${PAGE}&page=${page}`;
    const events = await getJson(ctx, apiUrl(path));
    if (!Array.isArray(events)) break;
    for (const event of events as unknown[]) {
      const action = ACTIONS[text(event, "event") ?? ""];
      const at = Date.parse(text(event, "created_at") ?? "");
      if (!action || at < time - BEFORE_MS || at > time + AFTER_MS) continue;
      if (at <= time) before = action;
      else after ??= action;
    }
    if (events.length < PAGE) break;
  }
  return before ?? after;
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
  const at = Date.parse(time);
  const first = await nearest(ctx, target, at);
  if (first) return first;
  await ctx.sleep(RETRY_MS, ctx.signal);
  return (await nearest(ctx, target, at)) ?? fromPullRequest(pr);
}
