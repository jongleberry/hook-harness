# hook-harness

Pull-based GitHub webhook relay for coding agents. Part of [ratchet-stack](https://github.com/jongleberry/ratchet-stack).

A GitHub App pushes webhooks to a small AWS Lambda + DynamoDB table (1-day TTL), and agents pull matching events through the CLI (`wait`, `tail`, `queue`, `serve`) or the MCP server (`wait_for_events`, `get_events`) using a cursor they own.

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

## Actions queue

Count individual GitHub-hosted and self-hosted jobs across organizations. Subscribe the [GitHub App](docs/github-app.md) to **Workflow job** and use a relay token covering the repositories you want to count.

```sh
hook-harness queue --owner acme,acme-labs
hook-harness queue --owner acme,acme-labs --watch --interval 15s
hook-harness queue --owner acme,acme-labs --json
```

Each refresh reads the relay directly, drains every owner's pages and prints one row per owner plus a total. Running means `in_progress` and queued means `queued`. Jobs waiting for approval contribute to neither column. The command makes no GitHub API calls. It keeps job states and cursors together under the [state directory](docs/design.md#cli) in `queue/`, separately for each login and set of owners. It never changes a wait or tail cursor. Each refresh takes an exclusive lock. If a second writer encounters an existing `.lock` directory, retry between refreshes. After a crash, remove the empty lock directory named in the error only after confirming the writer has stopped.

On first use, **Relay only** covers the past 30 minutes. Jobs already active before that window can be missing. Use `--since 2h` to replace the cache with a longer replay within the relay's 24-hour retention. A gap or a failed owner stops the command without publishing partial counts.

For a baseline, pass `--seed snapshot.json` with a snapshot from outside Hook Harness. Record `since` in epoch milliseconds **before** starting the scan. Include each requested owner in lowercase, including owners with no jobs. Use numeric job IDs and the GitHub job status (`queued`, `waiting`, `in_progress` or `completed`). The CLI replays events received during the scan and saves the result. Repeat after a gap or suspected missed delivery. [Example snapshot](packages/cli/src/commands/fixtures/queue-seed.json) shows the format. Replace its timestamp and sample jobs with current data.

## GitHub Event Streams (`gh event listen`)

hook-harness does not use [GitHub Event Streams](https://docs.github.com/integrations/how-tos/using-github-event-streams), and it has no plans to add it as a source. The two are separate tools:

|               | GitHub Event Streams                                                                                                                                                                   | hook-harness                                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Scope         | One pull request per subscription                                                                                                                                                      | Every event the GitHub App receives, for whole owners and repos                                                         |
| Events        | Head changes, check suites, reviews, state changes, merge conflicts                                                                                                                    | Also merge-queue ejections, pushes, workflow runs, comments and slash commands, labels, deployments, releases, statuses |
| Setup         | The user's `gh` token and a `gh` release with `gh event listen` (see GitHub's docs, linked above). Event Streams is in public preview, so the account needs access; others are refused | A deployed relay and a GitHub App                                                                                       |
| Missed events | Lost (no replay)                                                                                                                                                                       | Kept for the relay's retention behind a cursor ([design](docs/design.md))                                               |

To wait on one pull request's reviews, check suites, pushes, state changes or conflicts, use `gh event listen --resource <PR URL> --event <type>` (it needs at least one `--event`). It reports only changes after it prints `Listening for events.`, so read the pull request's current state once that message appears. Comments send no event. For comments and everything else, use hook-harness.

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
| `resolveSource(env?)`      | Returns the `{kind, url, token}` to read: a local `hook-harness serve` named by `HOOK_HARNESS_SOURCE` (token from `HOOK_HARNESS_SOURCE_TOKEN`, may be empty; `kind: "serve"`) wins; otherwise `resolveClient`'s relay (`kind: "relay"`). Throws `NotLoggedInError` naming all three ways to set it up, and `TypeError` for a URL that would send a token in cleartext.                                                                            |
| `waitForEvents(options)`   | `hook-harness wait` as a function: resolves with `{events, cursor, gap, timedOut, uncovered}` on the first matching events (after `settleMs`), or at `timeoutMs` with `timedOut: true`. See below.                                                                                                                                                                                                                                                |

Options: `url` (`https:`, or `http:` only to `localhost`, `127.0.0.1` or `[::1]`; anything else throws `TypeError` so the token is never sent in cleartext), `token`, `owner` (`pollEvents` also takes an array), and optionally `repos`, `filters` (`EventFilter[]`), `on` (preset names as `--on` takes them), `payload` (default true), `after`, `since` (`Date`), `limit`, `signal`, `fetch`, and for the pollers `intervalMs` (default 5000) and `delay`. An unknown preset throws `TypeError`. A `pollEvents` `after` that is not a cursor from `pollEvents` or `wait`/`tail` throws `InvalidCursorError`; `fetchEventsPage` passes `after` to the relay as is, so a bad one there is a `BadRequestError`.

`waitForEvents` is the blocking call for consumers that wake on events and then re-read state (as `pr-shepherd` does): resolve the source once, then wait once per tick.

```ts
import { resolveSource, waitForEvents } from "hook-harness/client";

const source = await resolveSource(); // a local `serve`, else the relay
let cursor: string | undefined; // persist it between runs to resume
for (;;) {
  const result = await waitForEvents({
    source,
    owner: ["acme", "acme-labs"], // optional for a `serve`, which is already scoped
    repos: ["acme/api"],
    filters: [{ event: "pull_request" }],
    ...(cursor ? { after: cursor } : {}),
    timeoutMs: 240_000,
    settleMs: 0,
    payload: false, // wake signals only
  });
  cursor = result.cursor;
  if (result.gap) resync(); // the relay's 24h history no longer reaches the start point
  for (const { owner, error } of result.uncovered) warn(owner, error.message); // that owner is no longer polled
  if (result.events.length > 0) refresh(result.events);
}
```

- Options: `source` (an `EventSourceConfig`) or `url` and `token` (a relay); `owner` (string or array; required for a relay), `repos`, `filters`, `on`, `payload` (default true), `after`, `since`, `timeoutMs` (default 240000), `settleMs` (default 10000; 0 resolves on the first match), `intervalMs` (default 5000), `signal`, `fetch`, `onError`. `after` takes a `cursor` from `pollEvents`, `waitForEvents` or `hook-harness wait`, and the CLI can resume the client's.
- Each event is delivered once, and only if it matches `filters`/`on`. With several owners, events are in time order and `cursor` covers all of them. A `gap` resolves at once.
- `timeoutMs` and `settleMs` are enforced by a timer, so they hold even while a request or an idle `serve` stream is blocked; aborting `signal` also cancels outstanding requests.
- Transient errors (network, 5xx) are retried until `timeoutMs`; if nothing has matched by then the last error throws, and an error after a match returns the match. `BadRequestError` (other than the `filters` case below), `InvalidCursorError` and `TypeError` throw.
- Aborting `signal` rejects with its reason (`signal.reason`); events collected so far are discarded, so resume from the last saved `cursor`.
- `onError(error, owner)` is called once for each transient poll error as it happens (`owner` is the owner whose poll failed, or `undefined` for a `serve`); the wait still retries, and the timeout rules above are unchanged. It is not called for a 401/403 (those go to `uncovered`) or for an error that throws. Abort the `signal` from inside it to give up at the first error (the wait rejects with `signal.reason`), as a caller that fails over to another source would. If `onError` throws, the wait rejects with that error.
- Per-owner auth: a 401 or 403 for one owner stops polling that owner only and lists it in `uncovered` (`{owner, error}`, with the `AuthError`); the other owners carry on, and when every owner is uncovered it resolves at once instead of waiting out the timeout. `pollEvents` still throws auth errors.

**Serve.** `waitForEvents` and `pollEvents` take `source: {kind: "serve", ...}` and read the `serve` SSE stream, resuming from `after` with `Last-Event-ID`. `filters`, `on` and `repos` narrow it (`repos` becomes a `repo` condition on each filter; `repo` matches case-insensitively, as the relay's `repos` does); `payload` has no effect. A `serve` has one position, so a cursor that covers several owners throws `InvalidCursorError`: resume it with a cursor from the same `serve`. If `serve` refuses the token, `waitForEvents` lists every requested owner in `uncovered` (a single `{owner: ""}` when none was given) and `pollEvents` throws `AuthError`. With `kind: "relay"`, `pollEvents({source, owner})` is the same as passing `url` and `token`.

**Filters rejected by the relay.** When the relay answers HTTP 400 to a request that carried `filters`, `pollPages`, `pollEvents` and `waitForEvents` retry that request without them and stop sending them for the rest of that poll (local filtering keeps the results exact), so that case succeeds instead of throwing `BadRequestError`. A 400 without `filters` still throws. `fetchEventsPage` is unchanged.

HTTP errors carry `status`:

- `UnauthorizedError` (401) and `OutOfScopeError` (403, with `owner` and the token's `scopes` when the relay names them) extend `AuthError`. Retrying cannot help, so the pollers throw them (`waitForEvents` reports them in `uncovered` instead).
- `BadRequestError` (400) is a missing `owner` or a bad `after` or `filters`, with the relay's reason in the message. It extends `RelayError`, and the pollers throw it too (except a 400 to a request with `filters`, which is retried without them).
- `RelayError` is any other HTTP status. `RelayUnreachableError` (a `TypeError`, with `host` and the original error as `cause`) is a request that got no response: DNS, connection or TLS failure, or a sandbox or proxy blocking the host. Both are transient: the pollers yield `{error}` and retry with exponential backoff capped at 5 minutes, without end. There is no separate outage signal: count consecutive `{error}` batches, or bound the wait with `signal`.
- With several owners, an error the pollers throw stops every owner's poll.
- Aborting `signal` ends the pollers without yielding an error for the request it cut short.

`Envelope`, `EventFilter` and `EventsPage` are exported as types.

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

The hook refuses `gh run watch` and `sleep`/`until`/`while` loops around `gh`, and points the agent at `pr-shepherd` or `hook-harness wait`. It allows `gh event listen`, which is pushed rather than polled (see [GitHub Event Streams](#github-event-streams-gh-event-listen)). It runs in subagents too. Quoted `--body`/`-m` text and heredocs are ignored on a best-effort basis. To turn it off, disable the plugin in `/plugin` or set `"disableAllHooks": true` in settings.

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
