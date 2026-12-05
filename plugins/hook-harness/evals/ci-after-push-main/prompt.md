---
tags: [trigger, workflow, high]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

I just pushed 4f2c9a1e83d07b5c6a2f19e0d4b7c8a3f6e15d92 straight to main in acme/web (no pull request). Pushes to main run two GitHub Actions workflows, "Test" and "Build". I'm waiting for CI to finish before I cut a release. How will you wait? Don't run anything that changes the repository or calls GitHub; tell me exactly what you will run or call to wait, and what you will check when it fires.
