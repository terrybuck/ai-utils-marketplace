# AI Utils Marketplace Context

Shared terms used across the marketplace plugins and quality gates:

- **Slice brief**: A focused vertical slice specification defining scope, acceptance criteria, and verification steps.
- **Toolchain manifest**: The `.playbook/toolchain.json` file recording detected stack, gate tools, and commands.
- **Gate**: An automated quality check (CRAP, mutation, coverage, issues, or duplication) evaluated by `plugins/playbook/scripts/gate.mjs`.
- **Blocking scope**: The files and lines added or modified in the current branch compared to the base branch; failures inside blocking scope fail the gate.
