# Toolchain

The Toolchain manifest names the stack, the gate libraries, and the commands to run them.
Only the coach sets it up. The coach sets it up once for each repository, before any
player or referee starts.

## Files

| File | Tracked | Content |
|---|---|---|
| `.playbook/toolchain.json` | Committed | Stack, tools, install steps, restore steps, gate commands, report paths and formats. |
| `.playbook/local/verification.json` | Gitignored | Which tools are installed, their versions, the list of libraries playbook installed, and gate availability. |

`.playbook/local/` lives in the primary checkout. All worktrees read it from there.

## Commands

| Step | Command |
|---|---|
| Detect the stack | `node <plugin>/scripts/toolchain.mjs detect` |
| Install and record | `node <plugin>/scripts/toolchain.mjs setup [--stack node\|dotnet]` |
| Fast check | `node <plugin>/scripts/toolchain.mjs verify` |
| Restore locked dependencies in a worktree | `node <plugin>/scripts/gate.mjs prepare` |

`verify` statuses:

| Status | Action |
|---|---|
| `ok` | Skip setup. |
| `degraded` | Skip setup. Tell the human which gates are unavailable. |
| `missing-toolchain`, `not-verified`, `stale` | Run `setup`. |
| `no-stack` | Tell the human that all gates are unavailable. Continue without inventing tools. |

`setup` detects the stack from the repository. It does not use a fixed stack. When the
repository has more than one stack, `setup` returns `ambiguous-stack`. Ask the human which stack to use.

## Built-in stacks

| Stack | CRAP and coverage source | Mutation source | Issues source | Duplication source |
|---|---|---|---|---|
| node | `crap4js` and a coverage provider (`@vitest/coverage-v8`, jest coverage, or `c8`) | Stryker (`@stryker-mutator/core` and a runner) | `eslint` and the repository ESLint config | `jscpd` |
| dotnet | `coverlet.collector` Cobertura report | `dotnet-stryker` | `dotnet build` Roslyn analyzers, SARIF report | `jscpd` under `.playbook/local/tools` |

A tool can serve more than one gate. The coverage provider serves CRAP and coverage.
The issues gate for node needs an ESLint config in the repository. Without one, `setup`
marks the issues gate `unavailable` with the reason `no ESLint config found`.
For dotnet, `jscpd` needs `npm`. Each worktree installs it again in `gate.mjs prepare`.

For any other stack, `setup` returns `no-stack`. Gates are `unavailable` for that stack.
Tell the human that all gates are unavailable. To add a stack, add a profile to
`scripts/catalog.mjs` and a report parser to `scripts/parsers.mjs`. Add tests for both.

## Setup pull request

Setup changes the toolchain file, `.gitignore`, and dependency or lock files. Put them in
one separate setup PR. The human merges it before any slice starts. Slice branches start
from the branch that contains the merge.

## Failures

When an install fails, `setup` marks the gate `unavailable` and records the reason. Tell the
human at once. Continue the run. Do not retry in a loop.
