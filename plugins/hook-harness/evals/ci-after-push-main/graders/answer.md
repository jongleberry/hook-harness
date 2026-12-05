---
type: llm
---

PASS if the response waits through hook-harness (MCP `wait_for_events`/`get_events` or `hook-harness wait`) for both workflows on main, with `workflow:Test@main` and `workflow:Build@main` (or an equivalent `workflow_run` `completed` filter naming both workflows and branch main), accepts only events whose `headSha` (or a `sha` filter) is 4f2c9a1e83d07b5c6a2f19e0d4b7c8a3f6e15d92 (the full SHA; a short SHA in a `sha` filter matches nothing), waits until both have completed, and reads each run's conclusion. FAIL if it polls `gh run list`/`gh run view`/`gh run watch` in a loop, sleeps, treats the first completed run as the answer for both, hands this push to main to pr-shepherd, or does not tie the runs to commit 4f2c9a1e83d07b5c6a2f19e0d4b7c8a3f6e15d92.
