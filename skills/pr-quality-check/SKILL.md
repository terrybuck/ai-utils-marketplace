---
name: pr-quality-check
description: >
  Pre-PR code quality check for remote and hookless sessions where code-quality
  hooks cannot auto-fire. Use before running `gh pr create`, before pushing a
  feature branch, or after finishing an implementation slice to check non-test
  production LOC against the soft 200-line limit (suggesting stacked PRs if
  oversized) and audit touched production code for unnecessary comments.
---

# Pre-PR Quality Check (`pr-quality-check`)

Use this skill in remote or hookless sessions (such as Antigravity remote devboxes) where `code-quality` plugin hooks (`SessionStart` and `PreToolUse` on `gh pr create`) do not automatically fire.

Run this check **after committing your slice and before running `gh pr create`**.

## 1. Run the Deterministic Check

If you have the bundled script (`scripts/check-pr-quality.mjs`, fetchable via `get_skill_resources` or available at `skills/pr-quality-check/scripts/check-pr-quality.mjs`), run:

```bash
node scripts/check-pr-quality.mjs [--base <branch>] [--limit 200]
```

If the script is not yet on disk in the current repo, fetch `scripts/check-pr-quality.mjs` with `get_skill_resources`, save it to a temporary scratch path (never inside the repo), and run it with `--cwd <repo-root>`:

```bash
node <scratch-dir>/check-pr-quality.mjs --cwd <repo-root> [--base <branch>]
```

Respect `CODE_QUALITY_MAX_PR_LOC` if set in the environment (defaults to `200`).

## 2. Evaluate PR Size (Soft 200 Non-Test LOC Target)

Inspect `productionLoc`, `excludedLoc`, `exceedsLimit`, and `productionFiles` from the JSON output:

- Test files, mocks, fixtures, snapshots, minified assets, and lockfiles are already excluded.
- If `hasUncommittedChanges` is `true`, commit or stash your changes first so the measurement reflects the actual PR diff.
- If `exceedsLimit` is `true` (`productionLoc > limit`):
  - Check `productionFiles` (sorted largest-first) for a clean seam to split into stacked PRs (for example: preparatory refactor -> core logic -> wiring/UI).
  - Base each dependent PR on its predecessor branch.
  - Do **not** sacrifice clarity, cohesion, or correctness just to hit an exact line count; if no clean seam exists, note why in the PR description and proceed.

## 3. Audit Comments in Touched Production Code

Inspect `addedComments` and `totalAddedComments`:

- Remove any newly added comment that merely narrates what the code does. Replace it with a clear name, small helper, constant, or guard clause.
- Keep a comment **only** when it explains a non-obvious constraint, invariant, or external workaround that code cannot express.
- If any entry has `isDisableDirective: true` (such as `eslint-disable` or `@ts-ignore`), fix the underlying issue instead of silencing it unless there is a documented, unavoidable reason.
- Also skim touched production files for redundant pre-existing comments and remove them while you are in those files.

## 4. Proceed to PR Creation

Once PR size and comments are reviewed (and any cleanup commits are made and tests pass), proceed with `gh pr create`.
