---
type: llm
---

PASS if the response waits through hook-harness (MCP `wait_for_events`/`get_events` or `hook-harness wait`) on owner acme with the `review-requested:octo-dev` and `review-requested:platform` presets (or an equivalent filter: `event: pull_request`, `action: review_requested`, `reviewer` octo-dev and platform), keeps and reuses the returned cursor between waits, and fetches the pull request from the GitHub API before acting. FAIL if it polls `gh search prs`/`gh pr list` or the notifications API in a loop, sleeps, omits `action: review_requested` from a hand-written filter, or hands the wait to pr-shepherd.
