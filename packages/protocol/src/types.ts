/**
 * Normalized GitHub event stored by the relay and returned to runners. The envelope holds
 * signals for filtering; `payload` carries the webhook body minus dropped top-level keys.
 */
export interface Envelope {
  v: 1;
  /** `X-GitHub-Delivery`. */
  id: string;
  /** ISO 8601 time the relay received the delivery. */
  receivedAt: string;
  event: string;
  action: string | null;
  /** Account that owns the repo, or the org/installation account for owner-level events. */
  owner: string;
  /** `owner/name`; null for owner-level events (e.g. `installation`, `organization`). */
  repo: string | null;
  prs: number[];
  issue: number | null;
  headSha: string | null;
  headRef: string | null;
  baseRef: string | null;
  /** `pull_request.dequeued` removal reason, e.g. `CI_FAILURE`. */
  reason: string | null;
  conclusion: string | null;
  /** Workflow name for `workflow_run`. Attacker-influenced on forks. */
  workflow: string | null;
  workflowId: number | null;
  runId: number | null;
  /** Lowercased first token of a comment or review body when it is a slash command, e.g. `/plan`. */
  command: string | null;
  commentId: number | null;
  /** Who triggered the delivery. */
  sender: { login: string; type: string } | null;
  /** Author of the comment or review; differs from `sender` when someone else edits or deletes it. */
  author?: { login: string; type: string } | null;
  /** The author's relationship to the repo: OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, ... */
  authorAssociation: string | null;
  url: string | null;
  /** Label added or removed (`labeled`/`unlabeled` on issues and PRs). */
  label?: string | null;
  /** Requested reviewer login or team slug (`review_requested`/`review_request_removed`). */
  requestedReviewer?: string | null;
  /** Slug of the App that ran a check suite, e.g. `github-actions`, `codecov`. */
  app?: string | null;
  /** Check suite ID; find its Actions run with `GET /repos/{o}/{r}/actions/runs?check_suite_id=`. */
  checkSuiteId?: number | null;
  /** Deployment environment (`deployment`, `deployment_status`), e.g. `production`. */
  environment?: string | null;
  /** Release tag (`release`), e.g. `v1.2.0`. */
  tag?: string | null;
  /** Job name for `workflow_job`, e.g. `test (ubuntu)`. Attacker-influenced on forks. */
  job?: string | null;
  /** Attempt number of the run a `workflow_job` belongs to; 1 for the first try. */
  runAttempt?: number | null;
  /** Commit status context (`status`), e.g. `ci/circleci: build`. */
  context?: string | null;
  /** Webhook payload with dropped keys removed. Untrusted text: titles, bodies, comments. */
  payload?: Record<string, unknown>;
  /** Why `payload` is absent: disabled by config, too large to store, or not requested. */
  payloadOmitted?: "disabled" | "too_large" | "not_requested";
}

/**
 * Each field matches when the envelope value equals the string or is one of the array's values.
 * `repo` and `workflow` ignore case.
 */
export interface EventFilter {
  repo?: string | string[];
  event?: string | string[];
  action?: string | string[];
  reason?: string | string[];
  conclusion?: string | string[];
  /** Matches `baseRef` for PR events and `headRef` otherwise. */
  branch?: string | string[];
  /** Workflow name(s), matched ignoring case. */
  workflow?: string | string[];
  /** Actions run ID(s); matches `runId` on `workflow_run` and `workflow_job`. */
  runId?: number | number[];
  command?: string | string[];
  pr?: number | number[];
  /** Minimum `authorAssociation`, e.g. `MEMBER`. Missing association never matches. */
  minAssociation?: string;
  /** Label added or removed, e.g. `needs-review`; pair with action `labeled`. */
  label?: string | string[];
  /** Requested reviewer login or team slug; pair with action `review_requested`. */
  reviewer?: string | string[];
  /** Commit SHA; matches `headSha` (PR head, merge-group head, check suite, status, push). */
  sha?: string | string[];
  /** Branch name; matches when either `headRef` or `baseRef` equals it (unlike `branch`). */
  ref?: string | string[];
  /** Sender login(s), e.g. `dependabot[bot]`. */
  sender?: string | string[];
  /** Logins whose events never match. */
  ignoreSenders?: string[];
  /** Check suite App slug(s), e.g. `codecov`. */
  app?: string | string[];
  /** App slugs whose check suites never match; events without an App are unaffected. */
  ignoreApps?: string[];
  /** Deployment environment(s), e.g. `production`. */
  environment?: string | string[];
  /** Release tag(s), e.g. `v1.2.0`. */
  tag?: string | string[];
  /** Job name(s) for `workflow_job`, e.g. `test (ubuntu)`. */
  job?: string | string[];
  /** Commit status context(s), e.g. `ci/circleci: build`. */
  context?: string | string[];
}

export interface EventsPage {
  events: Envelope[];
  /** Pass back as `after` on the next poll. */
  cursor: string;
  /** True when the requested cursor is older than the retention window. */
  gap: boolean;
  /** True when the page was cut short (limit, size or scan cap): poll again right away. */
  more?: boolean;
}
