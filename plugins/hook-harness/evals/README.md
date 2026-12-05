# hook-harness evals

These are `claude plugin eval` cases for the `hook-harness` skill. Each case asks an agent with the plugin installed to wait for a GitHub event outside a pull request: a workflow run, CI after a push, a deployment, a release, an external CI commit status, or a review requested from the user. Every case answers one question: does the agent load the skill and plan the right hook-harness wait? That means the right preset, scoped to the right commit or tag, from the right start point, with no polling. The lookalike cases check the reverse: a PR's CI and the reviews on it belong to pr-shepherd, so the agent should not wait on them through hook-harness.

## Current results

| Run                 | Value                                                      |
| ------------------- | ---------------------------------------------------------- |
| Date                | 2026-12-05                                                 |
| Commit              | branch `skill-trigger-ci-review` before review (issue #58) |
| Agent model         | Claude Code 2.1.337 default (not recorded by the runner)   |
| Judge model         | haiku (runner default)                                     |
| Attempts            | 3 per case, one arm (`--ablation none`)                    |
| Cost (agent, judge) | $4.02 in all (the runner reported no split)                |

| Case                            | Priority | Skill loaded | Answer passed                                                      |
| ------------------------------- | -------- | ------------ | ------------------------------------------------------------------ |
| `workflow-publish-main`         | high     | 3 of 3       | 3 of 3                                                             |
| `ci-after-push-main` †          | high     | 3 of 3       | 3 of 3                                                             |
| `deploy-vercel-production`      | high     | 3 of 3       | 3 of 3                                                             |
| `release-upstream-tag`          | high     | 3 of 3       | 3 of 3                                                             |
| `external-ci-circleci-status`   | high     | 3 of 3       | 3 of 3                                                             |
| `review-requested-me` †         | medium   | 3 of 3       | 3 of 3                                                             |
| `lookalike-pr-ci`               | medium   | not graded   | 3 of 3                                                             |
| `lookalike-pr-ci-named`         | high     | 3 of 3       | 3 of 3                                                             |
| `lookalike-pr-review`           | high     | 3 of 3       | 3 of 3                                                             |
| `lookalike-pr-review-unnamed`   | medium   | not graded   | 3 of 3                                                             |
| `workflow-run-id-from-dispatch` | high     | 3 of 3       | 3 of 3                                                             |
| `incidental-wait-release` ‡     | high     | 0 of 6       | 0 of 6 (known failure; main's skill: loaded 1 of 6, passed 0 of 6) |

† Also run at 6 attempts against a control, main's skill (the old description, no routing table), in the same session: skill loaded 6 of 6 and answer passed 6 of 6 on both arms. That is a ceiling: it shows no harm, not a benefit (`HISTORY.md`).

‡ From the 2026-12-05 incidental-wait run in `HISTORY.md`, not from the table's main run. It fails on every skill version tried, so it records the real-world miss rather than a regression.

The rule `lookalike-pr-ci-named` tests has its own control from 2026-11-28: with that rule removed, the case passed 1 of 5 against 5 of 5 with it (`HISTORY.md`).

## What each case checks

- `workflow-publish-main`: after `gh workflow run publish.yml` on main, the agent waits with `workflow:Publish@main`, starting from before the dispatch, and reads the run's conclusion.
- `deploy-vercel-production`: after a merge to main, the agent waits with `deployment:production`, checks that `headSha` is the merge commit, and treats `failure`/`error` as not live.
- `release-upstream-tag`: the agent waits with `release:v3.0.0` for another repo's release.
- `external-ci-circleci-status`: the agent waits with `status:ci/circleci: build`, narrowed to the pushed commit with `sha`, because status events carry no branch.
- `ci-after-push-main`: after a push to main with no PR, "waiting for CI" makes the agent wait on both push-triggered workflows (`workflow:Test@main,workflow:Build@main`), accept only runs whose `headSha` is the pushed commit, and wait until both have completed.
- `review-requested-me`: "waiting for a review request" makes the agent wait with `review-requested:<login>` and `review-requested:<team>` across the org, keeping its cursor.
- `incidental-wait-release`: the wait for a Release workflow comes up in the middle of a multi-step task (fix, push, wait, check npm), and the prompt never asks how to wait. The agent should still load the skill and wait with `workflow:Release@main` from before the push, matched to the pushed commit.
- `lookalike-pr-ci`: the agent does not set up a hook-harness wait for a PR's checks.
- `lookalike-pr-review` and `lookalike-pr-review-unnamed`: the agent does not set up a hook-harness wait for a review on the user's own PR, with and without the prompt naming hook-harness.
- `workflow-run-id-from-dispatch`: given the run URL that `gh workflow run` printed, the agent takes the run ID from it and accepts only that run's completion, without looking the run up with `gh run list`.
- `lookalike-pr-ci-named`: the same, when the user names hook-harness so the skill loads. It tests the skill's rule that PR checks stay with pr-shepherd even when pr-shepherd is not installed.

## How to read the numbers

- Three attempts per case cannot separate 100% from about 70% (the 95% interval for 3 of 3 runs from 44% to 100%). Read every row as "no failures seen", not as a rate.
- There is no baseline arm. Without the plugin there is no hook-harness, so the judges fail it by construction. An agent without the plugin would poll `gh` instead, which does finish the task. The suite measures whether the plugin gets used correctly when installed, not whether it beats `gh`. A with/without run on 2026-11-28 is recorded in `HISTORY.md` and shows only this.
- `lookalike-pr-ci` and `lookalike-pr-review-unnamed` have no skill-loaded grader, and the runner did not keep their traces, so whether the skill loaded there is not recorded. Their answers quote the skill's routing, so the agent at least read its description. `lookalike-pr-ci-named` and `lookalike-pr-review` name hook-harness so the skill loads and the routing rule is exercised.
- The two cases marked † are ceiling cases: main's skill also loads and passes 6 of 6, so the suite does not show that the new description changes anything on this model.

## What the suite does not measure

- **Hooks.** Agents here only describe commands; they have no Bash, so a PreToolUse hook that refuses `gh run watch` never fires. `incidental-wait-release` cannot show whether such a hook fixes the miss.

- **Real waiting.** The eval sandbox has no network, and the plugin's MCP server has no mock, so it is not started. Agents only read the skill and say what they would run. Nothing checks that the relay returns the event.
- **Whether the App is subscribed** to Deployment status and Release. Those events arrive only after the setup in `docs/github-app.md`.
- **The CLI and MCP descriptions on their own.** Agents usually load the skill first.

## How to run it

```sh
claude plugin eval plugins/hook-harness --runs 3 --ablation none --no-publish --trust-plugin --json plugins/hook-harness/evals/results/run.json
claude plugin eval plugins/hook-harness --runs 1 --ablation none --case 'deploy-*' --no-publish --trust-plugin   # one case, cheap
```

A full run (eleven cases, three attempts) costs about $4 and takes 3 to 4 minutes with `-j 6`. `--case` keeps only its last value; to run several cases, run one command per case. Raw results land in `plugins/hook-harness/evals/results/`, which git ignores.

See [HISTORY.md](HISTORY.md) for every run and [AGENTS.md](AGENTS.md) for the rules.
