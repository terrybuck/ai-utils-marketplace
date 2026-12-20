# AI Utils Marketplace Context

Shared terms used across the marketplace plugins and quality gates:

- **Slice brief**: A focused vertical slice specification defining scope, acceptance criteria, and verification steps.
- **Toolchain manifest**: The `.playbook/toolchain.json` file recording detected stack, gate tools, and commands.
- **Gate**: An automated quality check (CRAP, mutation, coverage, issues, or duplication) evaluated by `plugins/playbook/scripts/gate.mjs`.
- **Plugin version**: The `version` in `plugins/<name>/plugin.json`. It must equal the plugin's entry in `.github/plugin/marketplace.json` (and `plugins/<name>/.claude-plugin/plugin.json` when that is a real manifest). The Tooling Steward treats "up to date" as installed version == the version declared on `main`.
- **Version gate**: `scripts/version-gate.mjs`, run by `gates.yml` on pull requests. It fails when a plugin's files change without a higher version than the base ref, or when the declared versions disagree. Changes only to `plugins/<name>/tests/**` or `plugins/<name>/README.md` do not require a bump. Run locally with `npm run version-gate -- --base origin/main`.
- **Blocking scope**: The files and lines added or modified in the current branch compared to the base branch; failures inside blocking scope fail the gate.
