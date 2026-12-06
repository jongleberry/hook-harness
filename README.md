# hook-harness

Pull-based GitHub webhook relay for coding agents. Part of [ratchet-stack](https://github.com/jongleberry/ratchet-stack).

A GitHub App pushes webhooks to a small AWS Lambda + DynamoDB table (1-day TTL), and agents pull matching events through the CLI (`wait`, `tail`, `serve`) or the MCP server (`wait_for_events`, `get_events`) using a cursor they own.

```text
GitHub App webhook -> Lambda -> DynamoDB (1-day TTL) <- agent (wait / tail / mcp / serve)
```

## Design

Webhooks push to DynamoDB and agents pull from it instead of a true webhook push model:

- **Batching and turn efficiency.** Delivering every webhook straight to an agent would trigger a turn per event, many irrelevant or part of a burst. Agents have to filter and batch anyway (`wait` and `wait_for_events` let a burst settle before returning).
- **Resuming after disconnects or usage limits.** Events stay buffered in DynamoDB for one day and each consumer owns its cursor, so an agent that disconnects, restarts, or hits a usage limit picks up where it left off (or gets `gap: true` past retention).
- **Tolerates CLI and agent disconnects.** Pull needs no always-on connection or public callback endpoint, so network drops, sleeps, and process restarts do not lose events.
- **No control plane.** One Lambda function URL and one DynamoDB table with TTL — **~$0.12–$4.80/month** on DynamoDB On-Demand (default), or **$0/month** on AWS Always Free tiers with `PROVISIONED` 25/25 ([cost model](docs/costs.md)). Stores a filterable envelope plus optional payload for every subscribed event and comment, with no command allowlist. Payload text is untrusted input.

See [docs/design.md](docs/design.md) for the full architecture, envelope schema, and trust model.

## CLI and common triggers

`hook-harness wait` blocks until matching events arrive (and settle), prints one JSON object (`{events, gap, cursor, timedOut?}`), and exits 0. `hook-harness tail` streams matches as NDJSON.

`--on` adds named filter presets (repeatable or comma lists; OR'd with other filters). The MCP tools take the same names as `on`.

| Preset                                               | Matches                                                                                                                                                        |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ejection`                                           | Merge-queue ejection (`pull_request` `dequeued` with a failure reason, not `MERGE`)                                                                            |
| `main-failure`                                       | Failed `workflow_run`, or another App's `check_suite` (not Actions'), on `main`                                                                                |
| `dependabot-pr`                                      | Dependabot opened or reopened a PR                                                                                                                             |
| `review-requested`, `review-requested:<login\|team>` | A review was requested (from that reviewer)                                                                                                                    |
| `label:<name>`                                       | That label was added to an issue or PR                                                                                                                         |
| `/<command>`                                         | A new comment starting with that command, e.g. `/shepherd`                                                                                                     |
| `workflow:<name>[@<branch>]`                         | A run of that Actions workflow finished (any conclusion), e.g. `workflow:Publish@main`                                                                         |
| `deployment`, `deployment:<environment>[@<branch>]`  | A deployment finished (`success`, `failure` or `error`), e.g. `deployment:production`; `@<branch>` needs a deployer that sends a branch, not a SHA, as the ref |
| `release`, `release:<tag>`                           | A release was published (with that tag)                                                                                                                        |
| `status:<context>`                                   | A commit status from external CI finished, e.g. `status:ci/circleci: build`                                                                                    |

```sh
hook-harness wait --owner acme --on ejection,main-failure,dependabot-pr,/shepherd --on label:needs-review --no-payload
```

- **Custom filters:** combine field flags (`--event`, `--action`, `--branch`, `--command`, `--label`, `--pr`, `--min-association`, etc.) or pass repeatable `--filter '<json>'` objects. Run `hook-harness wait --help` for all flags.
- **Multiple owners:** `--owner acme,acme-labs` polls each owner under one cursor (the token's repo scope must cover every owner).
- **Provenance:** `authorAssociation` and `author` come from the webhook. Private org members appear as `CONTRIBUTOR` or `NONE`, so verify membership via the GitHub API before privileged actions (see [docs/github-app.md](docs/github-app.md#notes-for-agents)).

## Sharing one poller: `hook-harness serve`

Several agents on one machine can share a single relay poller. `serve` polls the relay once and fans events out over Server-Sent Events; `wait` and `tail` read from it with `--source` (or `HOOK_HARNESS_SOURCE`).

```sh
hook-harness serve --owner acme,acme-labs --cursor relay # 127.0.0.1:7391
hook-harness wait --source http://127.0.0.1:7391 --cursor plan --event pull_request --command /plan
curl -N 'http://127.0.0.1:7391/events?event=push&branch=main'
```

- `GET /events` streams per-client filtered envelopes with `Last-Event-ID` (or `?after=`) replay from a 1000-event / 1-hour ring buffer and an explicit `gap` event if a client falls behind.
- `GET /healthz` reports `{ok, upstream: {lastPollAt, lastError, cursor}, clients, buffered}`.
- Loopback only by default; non-loopback requires `--allow-remote` and `--auth-token` (`Authorization: Bearer`). Details in [docs/design.md](docs/design.md#local-fan-out-serve).

## MCP server

`hook-harness mcp` runs a stdio MCP server so agents consume events as tools. Log in first with `hook-harness login` (or set `HOOK_HARNESS_URL` and `HOOK_HARNESS_TOKEN`).

```sh
# Claude Code
claude mcp add hook-harness -- npx -y hook-harness mcp
```

```toml
# Codex (~/.codex/config.toml)
[mcp_servers.hook-harness]
command = "npx"
args = ["-y", "hook-harness", "mcp"]
```

| Tool              | What it does                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| `wait_for_events` | Blocks like `wait` (`timeout_seconds` default 240, max 600; `settle_seconds` default 5) and returns a JSON batch. |
| `get_events`      | One non-blocking poll; returns `{events, gap, cursor}`.                                                           |
| `filter_help`     | Returns `EventFilter` fields and examples.                                                                        |

The server is stateless: pass the returned `cursor` back as `after` (or pass `cursor_name` to use a local cursor file). `owner` accepts a comma list; `gap: true` means sweep the GitHub API to catch up. Keep `timeout_seconds` under your client's tool-call cap (e.g. `MCP_TOOL_TIMEOUT` in Claude Code).

## Client API: `hook-harness/client`

To read events in-process instead of starting the CLI, add `hook-harness` as a dependency and import `hook-harness/client` (ESM, Node 24+; its types need `@types/node`). This export is a stable contract: a breaking change to it ships as a major version.

```ts
import { pollEvents, resolveClient } from "hook-harness/client";

const client = await resolveClient(); // saved `hook-harness login`, or HOOK_HARNESS_URL / HOOK_HARNESS_TOKEN
for await (const batch of pollEvents({
  ...client,
  owner: ["acme", "acme-labs"],
  on: ["ejection"],
  signal,
})) {
  if ("error" in batch) continue; // transient: retried with backoff (count these to detect an outage)
  handle(batch.events);
  save(batch.cursor); // pass back as `after` to resume
}
```

| Export                     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolveClient(env?)`      | Returns `{url, token}` from `client.json` (`hook-harness login`), with `HOOK_HARNESS_URL` / `HOOK_HARNESS_TOKEN` overriding each field. Throws `NotLoggedInError` when either is missing.                                                                                                                                                                                                                                                         |
| `fetchEventsPage(options)` | One `GET /events` request; returns the `EventsPage` (`events`, `cursor`, `more`, `gap`) as the relay sent it. Pages repeat events from the 60 seconds before `after`, and filters past 50 entries or 4000 characters are not sent, so filter and dedupe yourself or use `pollEvents`. `after` wins over `since`; with neither, reads from the start of the 24h retention.                                                                         |
| `pollEvents(options)`      | Long-polls one owner or several until `signal` aborts. Yields `{owner, events, cursor, gap}` once per owner's poll (empty or not): each event once, only events matching `filters`/`on`; `gap` is that owner's. With several owners, `cursor` covers all of them. It uses the same format as `hook-harness wait`'s, so either can resume the other, single- or multi-owner. Each owner starts at its position in `after`, else `since`, else now. |
| `pollPages(options)`       | The raw page loop under `pollEvents`, for one owner: yields `{page}` per poll, follows a cut-short page at once.                                                                                                                                                                                                                                                                                                                                  |

Options: `url` (`https:`, or `http:` only to `localhost`, `127.0.0.1` or `[::1]`; anything else throws `TypeError` so the token is never sent in cleartext), `token`, `owner` (`pollEvents` also takes an array), and optionally `repos`, `filters` (`EventFilter[]`), `on` (preset names as `--on` takes them), `payload` (default true), `after`, `since` (`Date`), `limit`, `signal`, `fetch`, and for the pollers `intervalMs` (default 5000) and `delay`. An unknown preset throws `TypeError`. A `pollEvents` `after` that is not a cursor from `pollEvents` or `wait`/`tail` throws `InvalidCursorError`; `fetchEventsPage` passes `after` to the relay as is, so a bad one there is a `BadRequestError`.

HTTP errors carry `status`:

- `UnauthorizedError` (401) and `OutOfScopeError` (403, with `owner` and the token's `scopes` when the relay names them) extend `AuthError`. Retrying cannot help, so the pollers throw them.
- `BadRequestError` (400) is a missing `owner` or a bad `after` or `filters`, with the relay's reason in the message. It extends `RelayError`, and the pollers throw it too.
- `RelayError` is any other HTTP status. It and network errors (`TypeError`) are transient: the pollers yield `{error}` and retry with exponential backoff capped at 5 minutes, without end. There is no separate outage signal: count consecutive `{error}` batches, or bound the wait with `signal`.
- With several owners, an error the pollers throw stops every owner's poll.
- Aborting `signal` ends the pollers without yielding an error for the request it cut short.

`Envelope`, `EventFilter` and `EventsPage` are exported as types.

### Waking on pull request changes: `watchPullRequests`

To know only _when_ to read a pull request again (a push, a check suite finishing, a review, a state change, a merge conflict), follow it through GitHub Event Streams with a GitHub token and no relay:

```ts
import { resolveGitHubToken, watchPullRequests } from "hook-harness/client";

const githubToken = await resolveGitHubToken(); // GH_TOKEN, else GITHUB_TOKEN, else `gh auth token`
for await (const wake of watchPullRequests({
  githubToken: githubToken!,
  pullRequests: [{ repo: "acme/api", number: 42 }],
  signal,
})) {
  if ("error" in wake) continue; // transient: retried with backoff
  await readPullRequest(wake.pullRequest); // after an event, or a gap (events were lost)
}
```

- It yields `{pullRequest, event}`, `{pullRequest, gap: true}` or `{pullRequest, error}`.
  - `event` is what GitHub sent: `id`, `type` (such as `com.github.pull_request.head.changed.v1`), `time`, `apiUrl` (the changed pull request, review or check suite) and `conclusion` (check suites only, else `null`).
  - Nothing else is fetched.
  - GitHub can send an event twice, so dedupe on `id` if a repeat costs you anything.
- Read the pull request once when you start: the first attach reports no gap.
- If GitHub refuses the subscription for good, it throws `StreamsUnavailableError`, and you fall back to polling. Reasons include Event Streams not being enabled for the account, the 100-subscription cap, or no access. `TypeError` means a malformed target.
- Merge-queue ejections, pushes to the base branch, comments, labels and the other relay-only events listed below never arrive this way.
- Subscriptions are shared: one per pull request with every Event Streams type, the same one `streamPullRequestEvents` and `pollEvents` use. They are never deleted, because a delete ends every other reader's stream, and they expire after 24 hours.

### Event Streams as a second source

`pollEvents` can also follow pull requests through Event Streams, next to or instead of the relay. It reads each event's details into an `Envelope`, so `filters` and `on` apply as they do to the relay's:

```ts
import { pollEvents, resolveGitHubToken } from "hook-harness/client";

const githubToken = await resolveGitHubToken(); // GH_TOKEN, else GITHUB_TOKEN, else `gh auth token`
for await (const batch of pollEvents({
  githubToken: githubToken!,
  pullRequests: [{ repo: "acme/api", number: 42 }],
  filters: [{ event: "check_suite", conclusion: "failure" }],
  onSourceUnavailable: ({ source, reason }) => console.warn(`${source}: ${reason}`),
  signal,
})) {
  if ("error" in batch) continue;
  if (batch.gap) await sweepTheApi(); // events may have been lost: read the PR's current state
  handle(batch.events);
}
```

| Export                             | What it does                                                                                                                                                                                                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolveGitHubToken(env?)`         | `GH_TOKEN`, else `GITHUB_TOKEN`, else the output of `gh auth token`, else `undefined`. Never throws.                                                                                                                                                                             |
| `watchPullRequests(options)`       | Wake-only, above: follows `pullRequests` (`{repo: "owner/name", number}`) with `githubToken` (and optionally `fetch`, `signal`, `sleep`, `intervalMs`). Yields `{pullRequest, event}`, `{pullRequest, gap: true}`, or `{pullRequest, error}` for a transient failure it retries. |
| `streamPullRequestEvents(options)` | `watchPullRequests` with each event read into an `Envelope` (one or more API reads per event), and the same options. Yields `{pullRequest, events, gap}`, or `{pullRequest, error}` for a transient failure it retries.                                                          |
| `StreamsUnavailableError`          | GitHub refused a subscription for a reason retrying cannot fix (any 4xx but 408 and 429: Event Streams not enabled for the account, the 100-subscription cap, a rejected token or PR). Carries `status` and GitHub's `message`.                                                  |
| `StreamsError`                     | A transient subscribe or stream failure (429, 5xx, a rate-limited 403, network). It arrives as an `{error}` batch and is retried with the same backoff as the relay.                                                                                                             |
| `NoEventSourceError`               | `pollEvents` has nothing to read: no relay `url` and `token`, no `githubToken` with `pullRequests`, or streams were the only source and became unavailable.                                                                                                                      |

`pollEvents` takes four more options, all additive; calls that pass none behave exactly as before:

- `pullRequests` and `githubToken` set up the streams source.
- `sources` is `"auto"` (default: every source the options set up) or a list such as `["relay"]` or `["streams"]` that restricts it.
- `onSourceUnavailable({source, reason, error?})` is called once per source that cannot serve everything asked for. Without `url` and `token`, `owner` is optional (the batch `owner` is the pull request's repo owner).

Behaviour:

- Streams events come out as ordinary `{owner, events, cursor, gap}` batches, filtered by `filters`/`on` like the relay's. A batch is yielded only when an event or a gap arrives, not for each heartbeat. With the relay running, `cursor` is the relay's latest, unchanged; with streams alone it is a fresh cursor at that moment (still the format `wait --after` takes).
- Event Streams replays nothing, so every (re)attach after the first yields an empty batch with `gap: true` once the stream is open: sweep the API then, as for the relay's `gap`. The first attach reports no gap; read the current state when you start.
- Each pull request gets one subscription with a fixed set of five event types, so processes share it. Subscriptions are never deleted (that would end every other reader's stream); they expire after 24 hours, and the next attach creates a new one.
- Degradation: if GitHub refuses the subscription, `onSourceUnavailable` is called with `source: "streams"` and the relay carries on. With streams alone, that is a `NoEventSourceError` (its `cause` is the `StreamsUnavailableError`) after the callback. If `filters`/`on` ask for events only the relay has and there is no relay, `onSourceUnavailable` is called with `source: "relay"` and names them, then streams carry on.
- With both sources, an event one of them already delivered is dropped from the other (same event, action, repo and PR, head SHA, check suite ID or review URL within ten minutes). A real repeat from one source (a check suite that completes twice) still arrives twice. Whichever source delivers first wins, so the thin stream copy can win over the relay's, which has the `payload`.
- The GitHub token is sent only to `https://api.github.com`.

Stream envelopes are thin: Event Streams sends no webhook payload and no sender, so they have `payloadOmitted: "disabled"`, `sender: null`, and no `payload`. Each event's details are read from the API after it arrives (if that read fails, the envelope still arrives with only `event`, `action`, `repo` and `prs`). They map to:

| Event Streams type           | Envelope                                                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `head.changed`               | `pull_request` `synchronize`, with `headSha`, `headRef`, `baseRef`                                                                                                                   |
| `check_suite.status.changed` | `check_suite` `completed`, with `conclusion`, `app`, `checkSuiteId`, `headSha`, `headRef`                                                                                            |
| `review.submitted`           | `pull_request_review` `submitted`, with `author`, `authorAssociation`, `command`, `url`, and `headSha` (the reviewed commit); no `headRef`/`baseRef`, so a `branch` filter misses it |
| `state.changed`              | `pull_request` `ready_for_review`, `converted_to_draft`, `closed` (also a merge) or `reopened`, read from the PR's issue events; `null` when they say nothing and the PR is open     |
| `merge_conflict`             | `pull_request` `merge_conflict`                                                                                                                                                      |

With Event Streams alone, these never arrive: merge-queue ejections (`ejection`) and `merge_group`, pushes, `workflow_run` and `main-failure`, comments and `/command` presets, labels, review requests, deployments, releases, commit statuses, check runs (only check suites arrive), and pull request events such as `opened` or `edited`. `serve`, `wait`, `tail` and the MCP server still read the relay only.

## Install

Requires Node 24+.

### Agent plugin (recommended for Claude Code / Codex)

Installs the MCP server, the `hook-harness` skill and (Claude Code only) a PreToolUse hook from [`jongleberry/ratchet-stack`](https://github.com/jongleberry/ratchet-stack):

```bash
# Claude Code
claude plugin marketplace add jongleberry/ratchet-stack
claude plugin install hook-harness@ratchet-stack

# Codex
codex plugin marketplace add jongleberry/ratchet-stack --ref main
codex plugin add hook-harness@ratchet-stack
```

The hook refuses `gh run watch`, `gh event listen` and `sleep`/`until`/`while` loops around `gh`, and points the agent at `pr-shepherd` or `hook-harness wait`. It runs in subagents too. Quoted `--body`/`-m` text and heredocs are ignored on a best-effort basis. To turn it off, disable the plugin in `/plugin` or set `"disableAllHooks": true` in settings.

### CLI and relay

```sh
npx hook-harness deploy          # run any command without installing
pnpm add -g hook-harness         # or install globally, then: hook-harness <command>
```

1. Deploy the relay with `hook-harness deploy` (add CloudWatch alarms with `hook-harness update --alarm-email you@example.com`).
2. Create and install the GitHub App, then mint a scoped reader token (`hook-harness token create --repos '<org>/*' --login`) — see [docs/github-app.md](docs/github-app.md).

## Cost

**~$0.12–$4.80/month** on DynamoDB On-Demand (`PAY_PER_REQUEST`, the default) from a personal repo up to a 20,000-webhook/day org — or **$0/month** on AWS Always Free tiers with `--billing-mode PROVISIONED` (25/25). See [docs/costs.md](docs/costs.md) for the breakdown, On-Demand vs. Provisioned trade-offs, and knobs to cut spend.

## Docs

- [docs/design.md](docs/design.md) — architecture, relay endpoints, envelope, `serve`, CLI, and package layout
- [docs/costs.md](docs/costs.md) — AWS cost model, workload estimates, and tuning knobs
- [docs/github-app.md](docs/github-app.md) — GitHub App setup, permissions, tokens, and trust notes
- [docs/publishing.md](docs/publishing.md) — releasing `hook-harness` to npm

## License

MIT
