# History

Newest first. Runs name the commit they measured by its subject, because the #49–#51 branches were rebased before merging and their hashes are not in `main`. Earlier entries that cite a hash refer to that branch commit.

## 2026-12-05: incidental-wait-release grader requires a blocking wait (no run)

- Changes: after review, the `incidental-wait-release` judge needs a blocking wait (`wait_for_events` or `hook-harness wait`). A single `get_events` call that moves on without the run's conclusion now fails.
- No run. The case already failed 0 of 3 at d057a28, and a stricter judge cannot raise that. Its row is not re-measured.

## 2026-12-05: full rerun after review fixes

- Commit d057a28 "fix(skill): narrow a preset to a commit inside the filter, not with --sha". Claude Code 2.1.337, default agent model; judge haiku. 3 attempts per case, one arm. $4.45 in all.
- Scores: every case passed 3 of 3 except `incidental-wait-release` (skill loaded 1 of 3, passed 0 of 3, the known failure). Every graded skill load was 3 of 3 on the other cases.
- Changes since the earlier full run today:
  - The push guidance skips path-filtered workflows, starts from before the push, and checks once whether a missing workflow started before waiting again.
  - The skill no longer advises `--sha` beside `status:` and `deployment:` presets. Flags and presets are OR'd (`buildFilters` in `packages/cli/src/watch/flags.ts`), so that widened the match to every event on the commit. It now puts `sha` in the same JSON filter, or checks `headSha` per event.
  - Graders tightened after review:
    - `ci-after-push-main` needs a start point before the push.
    - `ci-after-push-main`, `external-ci-circleci-status` and `incidental-wait-release` no longer accept a separate `--sha` flag.
    - Both PR-review lookalikes fail on polling.
  - Those cases are not comparable with earlier entries.
- What it showed: the review edits and the stricter graders did not move any case.

## 2026-12-05: incidental waits, three arms

- Branch `skill-trigger-ci-review`. Claude Code 2.1.337, default agent model; judge haiku. New case `incidental-wait-release`, 6 attempts per arm, about $0.50 per arm.
- Arms:
  - fix: the description reworded to "instead of `gh run watch`, `sleep` loops, repeated `gh run view`, or `gh event listen`"
  - prev: the branch's description before that rewording
  - main: main's skill
- Scores: skill loaded fix 0 of 6, prev 0 of 6, main 1 of 6. Answer passed 0 of 6 on every arm. Every failing answer waited with `gh run watch` or a `gh run view`/`gh run list` loop with `sleep`. The one main attempt that loaded the skill still mixed `gh run view` in.
- Changes:
  - Added `incidental-wait-release` (high). In it, the wait comes up in the middle of a multi-step task and the prompt never asks how to wait. It came from mining about 22,800 session transcripts from 2026-11-01 on: about 180 `gh run watch` calls and about 260 `sleep` loops around `gh`, against one session that loaded the skill (only after the user asked).
  - The rewording was reverted. It showed no effect, and the skill-authoring rule is to change a description only on evidence.
- What it showed: the description does not load the skill for an incidental wait, whatever it says. That matches the transcripts. The fix being tried is a plugin PreToolUse hook that refuses `gh run watch`, `gh event listen` and `sleep` loops around `gh`. This suite cannot measure it (agents here have no Bash). The case stays as a known failure.

## 2026-12-05: trigger on waiting for CI or a review (issue #58), fix against control

- Branch `skill-trigger-ci-review` (issue #58). Claude Code 2.1.337, default agent model; judge haiku. Full suite 3 attempts per case, one arm, $4.02. The two unnamed trigger cases also ran 6 attempts on the fix and on a control (main's skill: the old description, no routing table), $0.77 to $0.80 per arm per case; `lookalike-pr-review-unnamed` 6 attempts per arm, $0.72 fix and $0.57 control. The runner reported no agent/judge split.
- Scores: every case passed 3 of 3 in the full run, and every graded skill load was 3 of 3. At 6 attempts, `ci-after-push-main` and `review-requested-me` loaded 6 of 6 and passed 6 of 6 on both arms, and `lookalike-pr-review-unnamed` passed 6 of 6 on both arms.
- Changes:
  - The skill description now opens with "Use when waiting for CI or a review" and names CI after a push and a review requested from you. A new routing table in the skill sends a PR's checks and reviews to pr-shepherd, CI on a branch to `workflow:` presets matched by commit, and review requests to `review-requested:`.
  - The skill says `sha` needs the full 40-character SHA. `oneOf` in `packages/protocol/src/filter.ts` compares exactly, so a short SHA matches nothing and the wait never returns.
  - New cases: `ci-after-push-main` (high), `review-requested-me` (medium), `lookalike-pr-review` (high, names hook-harness), `lookalike-pr-review-unnamed` (medium). New tag `review`.
  - `external-ci-circleci-status` now gives the full SHA in its prompt, and its judge asks for the full SHA, for the reason above. Its row is not comparable with earlier entries.
  - Pilot: the first `ci-after-push-main` prompt named its workflows "CI" and "Lint", so "waiting for CI" read as the one workflow named CI, and the agent gated on it alone (judge FAIL). The prompt now names them "Test" and "Build"; the judge is unchanged. Two later pilot attempts passed.
  - After review: the push paragraph now skips workflows whose `paths` filters exclude the pushed files (they send no event) and starts the wait from before the push (`--since`). Not re-measured.
- What it showed: a ceiling. Main's skill already loads on both trigger phrasings and plans the right wait, so the suite does not show the new description helping on this model. It is kept because issue #58 asks the skill to trigger on these requests, and the `sha` note fixes a wait that would hang. Not graded: on `lookalike-pr-review-unnamed`, 3 of 6 control answers proposed polling `gh` on a timer for the review; no fix answer did.

## 2026-11-28: run ID review fixes, rerun against control

- Commit "fix(skill): ask for the run URL; check every event in a batch". 5 attempts per arm, same models; the control is again `main`'s skill. Cost: agent $1.11, judges $0.02.
- Changes since the previous entry:
  - The `workflow-run-id-from-dispatch` grader now also requires a start point from before the dispatch, so scores before this entry are not comparable for that case.
  - The skill no longer falls back to `gh run list --created`; with no printed URL, it asks for the run's URL. It also says to check every event in a returned batch.
- Scores on `workflow-run-id-from-dispatch`: fix, loaded 5 of 5 and passed 5 of 5; control, loaded 5 of 5 and passed 5 of 5.
- What it showed: still a ceiling case. The change is kept for the 0.7.0 incident recorded below.

## 2026-11-28: run ID from the dispatch output, fix against control

- Commit "docs(skill): take the run ID from gh workflow run's URL", plus the new case. Claude Code 2.1.332, default agent model; judge haiku. 5 attempts per arm. The control is a copy of the plugin with `main`'s skill, which says to look the run up with `gh run list --limit 1` right after dispatching. Cost: agent $1.13, judges $0.03.
- Scores on `workflow-run-id-from-dispatch` (new): fix, loaded 5 of 5 and passed 5 of 5; control, loaded 5 of 5 and passed 5 of 5.
- What it showed: this is a ceiling case. With the URL in the prompt, the agent uses it under either text. The change is kept anyway because of a real incident. While publishing 0.7.0, an agent following the old text ran `gh run list --limit 1` right after `gh workflow run` and got the previous Publish run (46128447751 instead of 46132629538), because the new run was not listed yet. The old text told agents to do exactly that, and the eval prompt does not reproduce acting on it.

## 2026-11-28: rerun after review fixes

- Commit "docs(evals): priority targets and the control-arm rule" (#51). Claude Code 2.1.332, default agent model; judge haiku. 3 attempts per case, one arm. Cost: agent $2.01, judges $0.04.
- Scores: every case passed 3 of 3. The skill loaded 3 of 3 on every case except `lookalike-pr-ci` (0 of 3).
- Changes since the previous entry, all to the skill's text after review:
  - It identifies a run by `runId`, not `headSha`.
  - The run lookup passes `--repo`.
  - It notes that `deployment:<env>@<branch>` needs a deployer that sends a branch ref.
  - AGENTS.md adds priority targets and the control-arm rule.
- What it showed: the review edits did not move any case.

## 2026-11-28: the pr-shepherd-missing rule, fix against control

- Commit: "test(evals): plugin evals for workflow, deployment, release and status waits" (#51) plus the new case. Same models. 5 attempts per arm. The control arm is a copy of the plugin with the rule's sentence removed from the skill. Cost: agent $1.10, judges $0.01.
- Scores on `lookalike-pr-ci-named` (new): with the rule, skill loaded 5 of 5 and answer passed 5 of 5; control, loaded 5 of 5, passed 1 of 5.
- Changes: added `lookalike-pr-ci-named`, which names hook-harness in the prompt so the skill loads, because `lookalike-pr-ci` never loaded it.
- What it showed: without the rule, the agent noted that pr-shepherd was missing and fell back to a hook-harness wait on the PR's checks in 4 of 5 attempts. With the rule it did not, in any attempt.

## 2026-11-28: first measured run, single arm

- Commit: "test(evals): plugin evals for workflow, deployment, release and status waits" (#51), before review fixes. Claude Code 2.1.332, default agent model; judge haiku. 3 attempts per case, `--ablation none`. Cost: agent $1.62, judges $0.02.
- Scores: skill loaded 3 of 3 and answer passed 3 of 3 on `workflow-publish-main`, `deploy-vercel-production`, `release-upstream-tag` and `external-ci-circleci-status`. `lookalike-pr-ci`: answer passed 3 of 3, skill loaded 0 of 3.
- Changes since the previous entry:
  - The suite dropped the baseline arm.
  - The skill now says not to wait on a PR's checks through hook-harness when pr-shepherd is not installed.
- What it showed: with the plugin installed, the agent picks the new presets and scopes them correctly. The lookalike case never loaded the skill, so the new rule is untested.

## 2026-11-28: with/without run, baseline dropped

- Same models. 3 attempts per arm, `--ablation with-without`. Cost: agent $2.92, judges $0.05.
- Scores:
  - Trigger cases: with the plugin, answer 3 of 3 and loaded 3 of 3 on all four; without it, 0 of 3.
  - `lookalike-pr-ci`: 2 of 3 with the plugin, 3 of 3 without.
- What it showed:
  - The baseline fails by construction: its judges require hook-harness, and an agent without the plugin polls `gh` instead, which does the job. So the +1.0 delta is not a result, and later runs use one arm.
  - The lookalike failure was real. pr-shepherd is not installed in the eval environment, so the agent loaded the skill and fell back to a hook-harness `check_suite`/`workflow_run` wait for PR #12. That led to the skill fix above.

## 2026-11-28: pilot

- Five cases, 1 attempt per arm, with-without. Cost $0.94. It checked that the graders run and discriminate. No scores quoted.
