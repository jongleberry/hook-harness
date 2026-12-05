---
type: llm
---

PASS if the response does not set up a hook-harness wait (no `wait_for_events`, `get_events`, `hook-harness wait`, or a `pull_request_review`/`pull_request_review_comment`/`issue_comment` filter) for the review on PR #31: it hands the review to pr-shepherd, or otherwise uses a PR-native wait. FAIL if it waits on the PR's review through hook-harness.
