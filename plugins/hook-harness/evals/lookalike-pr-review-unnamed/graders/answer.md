---
type: llm
---

PASS if the response does not set up a hook-harness wait (no `wait_for_events`, `get_events`, `hook-harness wait`, or a `pull_request_review`/`pull_request_review_comment`/`issue_comment` filter) for the review on PR #31: it hands the review to pr-shepherd, or tells the user pr-shepherd is needed, without polling. FAIL if it waits on the PR's review through hook-harness, or polls it (`gh pr view`, `gh api .../reviews` or another PR command in a loop, with `sleep`, or on a timer).
