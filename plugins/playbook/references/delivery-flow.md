# Delivery Flow

## Order of work

1. Read the ADR issue and the specs. Run `toolchain.mjs verify`. Run `setup` if needed.
2. Open the setup PR when setup changed files. Wait until the human merges it.
3. Plan the slices with the human. Create the sub-issues. Wait for plan approval.
4. Start one player for each slice that has no open predecessor. Give each its own git worktree.
5. When a player sends `PLAYER_DONE`, start one referee for that slice.
6. When a referee sends `REFEREE_DONE`, tell the human the result. With `merged: yes`, the PR is merged.
   With `merged: no`, the PR is ready for the human to review.
   When it sends `ESCALATION`, tell the human the verdict is NO-GO.
7. On GO with no Flags, the referee merges the PR. Otherwise the human merges it.
   The merge closes the sub-issue. The slice is done.
8. Start a dependent slice only after its predecessor's referee finishes.

## Worktrees and stacking

- Create each player with `create_session`. Set `workspace_type: "worktree"`.
- An independent slice uses the default branch as `base_branch`.
- The referee starts a new worktree and branch from the player branch. Pass the player branch
  as `base_branch`. The player commits all work first. The referee branch holds the slice PR.
- The referee starts each enforcer in a new worktree from the referee branch. The enforcer
  commits its fixes. The referee merges them into the referee branch with a fast-forward merge.
- A dependent slice uses the predecessor referee branch (the PR branch) as `base_branch`.
- When the human asks for changes on a predecessor PR, rebase each dependent slice branch
  onto the new predecessor branch. Re-run the dependent slice gates after the rebase.

## Referee budget

The referee runs the gates on its own branch, delegates code and test reviews in parallel,
and issues a verdict: GO or NO-GO.
On NO-GO, the referee starts an enforcer. The enforcer fixes the failing items.
The referee does not fix code.

Before the verdict, the referee runs the program and tests each acceptance criterion by hand
(Playwright for a web UI, or an equivalent). A failed manual test is NO-GO.

The referee has 3 attempts. An attempt is one enforcer pass, one gate run, re-review, and one manual test.
The first gate run on the referee branch is free. It does not use an attempt.
When the verdict is still NO-GO after attempt 3, the referee sends `ESCALATION`.
The coach tells the human. Each attempt uses a fresh enforcer session.

## Review feedback and PR gate watch

After opening a PR, the referee watches CI and `plugins/review` labels via `skills/pr-watch-and-retry/scripts/watch-pr.mjs`.
Worker loops poll `plugins/review/scripts/review-watch.mjs --fail-if-pending` and claim PRs with `review:in-progress`.
Each worker runs queued specialist roles and filters findings through `plugins/review/agents/verifier.agent.md`.

When CI gates fail or `review:changes-requested` is applied:

1. On an infra flake, rerun the failed job once without editing code.
2. On a concrete failure, apply at most 1 fix attempt, verify local gates, push, and re-watch once.
3. If checks or review still fail after 1 attempt, stop and escalate to the human.

When the human requests changes on a slice PR:

1. Read the PR comments.
2. Start a fresh player from the PR comments and the sub-issue. Same budget: up to 2 self-repair passes.
3. When the player is done, start a fresh referee. Same budget: 3 enforcer passes.
4. Do not reuse the earlier sessions.

## Progress record

The ADR issue with its closed sub-issues is the durable record. Do not write progress files.
To resume, list the sub-issues of the ADR issue. Open sub-issues are not done.

## Pull request

The referee opens one PR for each slice. The PR body is the full referee report. The PR:

- Links the sub-issue with `Closes #<n>`.
- Starts with the verdict: `Verdict: GO`.
- Gives one reason for each gate.
- Holds the full output of `gate.mjs verdict` and `gate.mjs summary`.
- Holds the code review and test review findings against the ADR and each acceptance criterion.
- Holds the manual test evidence: steps, results, and screenshots or output.
- Names every unavailable gate as `gate unavailable: <name>`.
- Says `manual test unavailable: <reason>` when the program cannot be run.
- Lists every changed threshold, toolchain file, unavailable gate, or unavailable manual test under "Flags".
- Names the old-code issues filed, or says none.
- Names the number of enforcer passes used.
