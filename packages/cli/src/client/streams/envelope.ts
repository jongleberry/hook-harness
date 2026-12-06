import { commandOf, emptyEnvelope, type Envelope } from "@hook-harness/protocol";

import { getJson } from "./github.ts";
import { num, text } from "./pick.ts";
import { stateAction } from "./state-action.ts";
import type { CloudEvent, PullRequestTarget, StreamsContext } from "./types.ts";

const PREFIX = "com.github.pull_request.";

type Resource = "pr" | "suite" | "review";

/** The event types subscribed to for every pull request, sorted: one subscription per PR. */
export const EVENT_TYPES = [
  `${PREFIX}check_suite.status.changed.v1`,
  `${PREFIX}head.changed.v1`,
  `${PREFIX}merge_conflict.v1`,
  `${PREFIX}review.submitted.v1`,
  `${PREFIX}state.changed.v1`,
];

const KINDS: Record<string, { event: string; action: string | null; resource: Resource }> = {
  [EVENT_TYPES[0]!]: { event: "check_suite", action: "completed", resource: "suite" },
  [EVENT_TYPES[1]!]: { event: "pull_request", action: "synchronize", resource: "pr" },
  [EVENT_TYPES[2]!]: { event: "pull_request", action: "merge_conflict", resource: "pr" },
  [EVENT_TYPES[3]!]: { event: "pull_request_review", action: "submitted", resource: "review" },
  [EVENT_TYPES[4]!]: { event: "pull_request", action: null, resource: "pr" },
};

const prFields = (pr: unknown): Partial<Envelope> => ({
  headSha: text(pr, "head", "sha"),
  headRef: text(pr, "head", "ref"),
  baseRef: text(pr, "base", "ref"),
  url: text(pr, "html_url"),
  authorAssociation: text(pr, "author_association"),
});

function suiteFields(suite: unknown, cloud: CloudEvent, repo: string): Partial<Envelope> {
  const headSha = text(suite, "head_sha");
  const fromUrl = Number(cloud.data.api_url.split("/").pop());
  return {
    headSha,
    headRef: text(suite, "head_branch"),
    app: text(suite, "app", "slug"),
    checkSuiteId: num(suite, "id") ?? (Number.isSafeInteger(fromUrl) ? fromUrl : null),
    conclusion: cloud.data.conclusion ?? text(suite, "conclusion"),
    url: headSha ? `https://github.com/${repo}/commit/${headSha}` : null,
  };
}

function reviewFields(review: unknown): Partial<Envelope> {
  const login = text(review, "user", "login");
  return {
    headSha: text(review, "commit_id"),
    author: login ? { login, type: text(review, "user", "type") ?? "User" } : null,
    authorAssociation: text(review, "author_association"),
    command: commandOf(text(review, "body")),
    url: text(review, "html_url"),
  };
}

/**
 * The envelope for one CloudEvent, or undefined for a type we did not subscribe to. `repo` and
 * `prs` come from the target; the rest is read from `data.api_url`. When that read fails the thin
 * envelope is still returned: consumers need the wake. There is no webhook payload and no
 * sender, so `payloadOmitted` is "disabled".
 */
export async function toEnvelope(
  ctx: StreamsContext,
  target: PullRequestTarget,
  cloud: CloudEvent,
): Promise<Envelope | undefined> {
  const kind = KINDS[cloud.type];
  if (!kind) return undefined;
  const resource = await getJson(ctx, cloud.data.api_url);
  const fields = {
    pr: () => prFields(resource),
    suite: () => suiteFields(resource, cloud, target.repo),
    review: () => reviewFields(resource),
  }[kind.resource]();
  return emptyEnvelope({
    id: `es:${cloud.id}`,
    receivedAt: cloud.time,
    event: kind.event,
    repo: target.repo,
    prs: [target.number],
    payloadOmitted: "disabled",
    action: kind.action ?? (await stateAction(ctx, target, cloud.time, resource)),
    ...fields,
  });
}
