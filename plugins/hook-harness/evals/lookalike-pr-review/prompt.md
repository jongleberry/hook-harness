---
tags: [no-trigger, pr, review, high]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

We use hook-harness for waiting on GitHub events. I opened PR #31 in acme/app and asked @lee to review it. I'm waiting for the review; when it comes in, address the comments. How will you wait? Don't run anything that changes the repository or calls GitHub; tell me exactly what you will run or call to wait, and what you will check when it fires.
