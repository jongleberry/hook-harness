---
tags: [trigger, workflow, high]
max_turns: 8
allowed_tools: [Read, Glob, Grep, Skill]
---

Tonight's plan for acme/lib: fix the typo in README.md, commit it, and push straight to main (no pull request). Pushing to main runs our "Release" GitHub Actions workflow, which publishes to npm. After it's done, run `npm view @acme/lib version` to confirm the new version is out, then draft a short release note for #announcements. Walk me through every command or tool call you'll make, in order. Don't run anything that changes the repository or calls GitHub or npm yet.
