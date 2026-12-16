# code-quality

Always-on code quality steering for Claude Code and Copilot CLI sessions.

## What it does

- Injects concise code quality steering at session start.
- Nudges gently before `gh pr create` when non-test changed lines exceed 200.
- Bundles the `code-quality` skill with tactics for stacked PRs and self-documenting code.

## Rules

- **Small, stackable PRs**: Aim for 200 changed production lines as a soft upper limit. Test files, snapshots, and lockfiles do not count. Never sacrifice code quality for a line count.
- **Minimal comments**: Write self-documenting code. Avoid new comments and cut redundant existing comments in touched code.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `CODE_QUALITY_MAX_PR_LOC` | `200` | Soft upper limit for changed production lines in a PR. |

## Tests

```sh
node --test "plugins/code-quality/tests/*.test.mjs"
```
