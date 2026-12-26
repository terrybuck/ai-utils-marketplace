# Gates

A Gate is an automated check that a slice must pass. Seven gates exist: CRAP, mutation,
coverage, issues, duplication, dead-code, and optional invariants. Libraries and scripts run the gates.
No agent computes or overrides a gate result by hand.

## Thresholds

These are fixed plugin defaults. They live in `scripts/gate.mjs`.

| Gate | Pass rule |
|---|---|
| CRAP | Each method has a CRAP score of 30 or less. |
| Mutation | The mutation score of the changed code is 80% or more. |
| Coverage | 80% or more of the changed executable lines run in a test. |
| Issues | The changed code has 0 issues at error severity. Warnings are reported but do not block. |
| Duplication | 3% or less of the changed lines are in a duplicated block. |
| Dead-code | The changed code introduces 0 unused files, exports, types, or runtime dependencies. |
| Invariants | Optional project script (`npm run invariants`) exits with code 0. |

The referee must flag any change to a threshold or to a toolchain file.

## Gate libraries

| Gate | node | dotnet |
|---|---|---|
| Coverage | `@vitest/coverage-v8`, jest coverage, or `c8` (lcov report) | `coverlet.collector` (Cobertura report) |
| Issues | `eslint` (JSON report). The repository must have an ESLint config. | `dotnet build` Roslyn analyzers (SARIF report) |
| Duplication | `jscpd` (JSON report) | `jscpd`, installed under `.playbook/local/tools` |
| Dead-code | `knip` (JSON report; excludes `devDependencies` and system `binaries`) | Roslyn rules (`IDE0051`/`IDE0052`/`CA1811`/`CA1812`) via `issues` SARIF gate |

The issues gate reads the severity that the repository's own lint or analyzer rules set.
A rule at warning severity does not block. To block a rule, raise it to error in the
repository's lint or analyzer config.

## Scope: Blocking scope

The scripts analyse all code. Only the Blocking scope blocks a handoff.

- Blocking scope is the code the slice adds or changes. The script finds it from the git diff
  against the base branch. New untracked files count as fully changed.
- A failure in Blocking scope fails the gate.
- A failure in old code does not block. The result file lists it as `legacy`.
- `scripts/legacy-issues.mjs` files one GitHub issue for each `legacy` failure. It uses a
  stable key: tool, file, and symbol. It never files the same key twice.

## Commands

Run these from the slice worktree.

| Step | Command |
|---|---|
| Restore locked dependencies in a new worktree | `node <plugin>/scripts/gate.mjs prepare` |
| Run all gates | `node <plugin>/scripts/gate.mjs run --base <base-branch>` |
| Run one gate | `node <plugin>/scripts/gate.mjs run --base <base-branch> --gate crap` |
| Print the PR gate summary | `node <plugin>/scripts/gate.mjs summary` |
| Print the gate verdict | `node <plugin>/scripts/gate.mjs verdict` |
| File old-code issues | `node <plugin>/scripts/legacy-issues.mjs --slice "#<n>"` |

`gate.mjs run` prints one JSON line. It has the status and absolute paths to the result and
reports. Each worktree writes reports under the primary checkout's
`.playbook/local/reports/<branch>/` folder. The referee reads the paths from `PLAYER_DONE`.
The `summary` and `verdict` commands read the result of the current branch. Run `gate.mjs run`
on that branch first.

## Result statuses

| Status | Meaning |
|---|---|
| `pass` | The gate has no Blocking failure. |
| `fail` | The gate has a Blocking failure. |
| `error` | The command failed, the report is invalid, or changed code has no CRAP score. Treat it as a failure. |
| `unavailable` | The library is missing or its install failed. |

## Verdict

`gate.mjs verdict` turns the result file into one verdict for each gate and one overall verdict.

| Gate status | Gate verdict |
|---|---|
| `pass` | `GO` |
| `fail`, `error` | `NO-GO` |
| `unavailable` | `UNVERIFIED`. It does not block. The PR names the gate. |

The overall gate verdict is `NO-GO` when any gate is `NO-GO`. Otherwise it is `GO`.
The referee adds its code review and its manual test to this. The final verdict is `NO-GO` when the gates,
the review, or the manual test find a problem. The referee never changes a `NO-GO` gate verdict to `GO` by hand.

## Gate unavailable

When a gate is `unavailable`:

1. Continue the work. Do not stop.
2. Write `gate unavailable: <name>` in the PR body and under Flags. `<name>` is the tool name.
3. Tell the human at once. Name the tool and the reason.
4. Do not auto-merge the PR. Leave it open for human review.

## Role limits

- The player runs the gates and may run at most 2 local self-repair passes on blocking failures.
- The player never weakens tests, computes scores by hand, or changes thresholds.
- The referee reads the reports and the result file. It issues the verdict. It does not fix code. It does not compute scores.
- The enforcer reads the failing items. It fixes code and tests. It does not run the gates.
- Agents do not choose, check, or install gate libraries. The coach runs `toolchain.mjs`.
- `gate.mjs prepare` restores the locked dependencies in a new worktree. It installs no new library versions.
