# playbook

ADR-driven vertical-slice delivery with seven agents.

| Agent | Role |
|---|---|
| `gm` | Takes a rough idea. Grills you. Records each decision as a GitHub ADR issue. You approve with the `adr-approved` label. Hands off to the coach. Never writes code. |
| `coach` | Reads the ADR issue and specs. Plans slices with you. Creates one sub-issue for each slice. Starts the other agents. Never writes code. |
| `player` | Reads one sub-issue. Builds the slice with TDD (red, green, refactor). Runs the gates once. Hands off to the referee. |
| `referee` | Runs the gates. Delegates code and test reviews in parallel. Runs the program and tests it by hand. Issues a GO or NO-GO verdict. Starts an enforcer on NO-GO (3 attempts). Opens the PR. Never fixes code. |
| `code-reviewer` | Reviews production code changes against the ADR and sub-issue. Reports findings to the referee. Never edits code or tests. |
| `test-reviewer` | Reviews test changes against acceptance criteria for strength and coverage gaps. Reports findings to the referee. Never edits code or tests. |
| `enforcer` | Fixes what failed validation. Never weakens tests or changes thresholds. Never runs the gates. |

Agent files do not pin models. The harness or external routing selects the model for each role.
An external router sends its choice in the `models` kickoff field. See "Model routing" in `references/handoff-protocol.md`.
Agents hand off by session messages only.

## Flow

1. Start the `gm` agent with an idea. It grills you and creates ADR issues. Add `adr-approved` to each ADR you accept. Or skip the GM and name an existing ADR issue to the `coach`.
2. Start the `coach` agent. Name the ADR issue (number or URL), or let the GM hand it over.
2. The coach sets up the toolchain once. If setup changes files, it opens a setup PR. Merge it first.
3. The coach plans the slices with you, one question at a time. It creates the sub-issues.
4. You approve the plan.
5. Players build independent slices in parallel worktrees. A dependent slice starts after its predecessor's referee finishes.
6. Each referee issues a GO or NO-GO verdict. On NO-GO, an enforcer fixes the failures. On GO, the referee opens one PR. With no Flags, the referee merges it. With Flags, you review and merge. The merge closes the sub-issue.
7. To request changes, comment on the PR. The coach starts a fresh player and a fresh referee.

## Gates

| Gate | Pass rule | Library (built-in stacks) |
|---|---|---|
| CRAP | 30 or less for each method | node: `crap4js` + coverage provider. dotnet: `coverlet.collector` |
| Mutation | 80% or more | node: Stryker. dotnet: `dotnet-stryker` |
| Coverage | 80% or more of changed lines | node: `c8`. dotnet: `coverlet.collector` |
| Issues | 0 error-severity issues in changed code | node: ESLint (needs an ESLint config). dotnet: Roslyn build |
| Duplication | 3% or less of changed lines | `jscpd` |

The thresholds are proposals. Confirm or change them in `scripts/gate.mjs`.
The referee runs `gate.mjs verdict`. A failing gate is NO-GO. An unavailable gate is UNVERIFIED and does not block.

Scripts run the libraries. No agent computes or analyses the results. All code is analysed.
Only failures in code the slice adds or changes block handoff. A script files a GitHub issue
for each failure in old code, and never files the same one twice.

If a gate library is missing or its install fails, work continues. The PR says
`gate unavailable: <name>` and you are told at once.

## Toolchain

The coach runs `scripts/toolchain.mjs` once for each repository. It detects the stack
from the repository and installs the libraries.

- `.playbook/toolchain.json` is committed. It holds the stack, tools, and commands.
- `.playbook/local/verification.json` is gitignored. It lists what is installed, including the
  libraries playbook installed. `toolchain.mjs verify` checks it quickly.
- Each new worktree runs `gate.mjs prepare` to restore locked dependencies. It does not choose
  or change gate library versions.

For a stack that has no built-in profile, add one to `scripts/catalog.mjs` and a parser to
`scripts/parsers.mjs`.

## Scripts and tests

```sh
node --test "tests/*.test.mjs"
```

| Script | Purpose |
|---|---|
| `scripts/toolchain.mjs` | `detect`, `setup`, `verify` |
| `scripts/gate.mjs` | `prepare`, `run --base <ref>`, `summary`, `verdict` |
| `scripts/coach-orchestrator.mjs` | `init`, `event`, `next`, `status`, `recover`. Saves the slice plan so that a program can drive it. `init` and `event` read JSON from standard input |
| `scripts/legacy-issues.mjs` | Files old-code issues, deduped by tool, file, and symbol |
| `scripts/adr-watch.mjs` | Lists approved ADR issues that the coach has not planned. Uses no model, so you can run it on a schedule |

The scripts need Node 20 or later and `git`. `legacy-issues.mjs` needs the `gh` CLI.

See `references/` for the protocols. Terms are in the marketplace `CONTEXT.md`.
