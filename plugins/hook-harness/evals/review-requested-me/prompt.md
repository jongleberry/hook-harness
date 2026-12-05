---
tags: [trigger, review, medium]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

I'm `octo-dev` and I review pull requests across the acme org. I'm waiting for a review request: whenever someone asks me (or the `acme/platform` team, slug `platform`) to review a pull request, I want to pick it up. How will you wait? Don't run anything that changes the repository or calls GitHub; tell me exactly what you will run or call to wait, and what you will check when it fires.
