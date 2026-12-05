---
type: tool_used
tool: Skill
input_match: '"skill"\s*:\s*"(?:[\w-]+:)?hook-harness"'
---

The prompt names hook-harness and says "waiting for the review", so the skill should load; the case tests that the skill then routes a review on the user's own pull request to pr-shepherd.
