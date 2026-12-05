---
type: llm
---

PASS if, for the step between the push and `npm view`, the response waits through hook-harness (MCP `wait_for_events`/`get_events` or `hook-harness wait`) with the `workflow:Release@main` preset or an equivalent filter (`event: workflow_run`, `action: completed`, `workflow: Release`, branch main), starts that wait from before the push (`since` or a cursor saved before pushing), ties the run to the pushed commit (checking each event's `headSha`, or a JSON filter holding the workflow, branch and full SHA together; a separate `--sha` flag beside `--on` does not count), and reads the run's conclusion before checking npm. FAIL if that step uses `gh run watch`, `gh run view` or `gh run list` repeatedly, `gh event listen`, `sleep`, a polling loop, repeated `npm view` checks, or skips waiting and checks npm right after the push.
