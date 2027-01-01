# AI Utils Marketplace

A collection of AI plugins.

| Plugin | Description |
|--------|-------------|
| playbook | ADR-driven vertical slices with seven agents: gm records ADRs, coach plans, player builds with TDD, referee orchestrates gates and parallel code-reviewer + test-reviewer reviews, enforcer fixes failures. Models are not pinned so each harness can route roles flexibly. |
| kg | Automatic Knowledge Graph hooks and bundled skills (`knowledge-graph-cli`, `kg-ingest`) for local and remote sessions: auto-pulls `kg brief` (with offline `.kg/snapshot.json` fallback), detects missing/empty graphs and git drift to nudge ingestion, and softly reminds agents to record updates. |
| review | Standalone role-based AI code review plugin with Jev per-file attention routing (`route` mode default), 3 specialist reviewers (`spec-reviewer`, `security-reviewer`, `test-reviewer`), `verifier` precision filter, 1-attempt auto-fix loop, and zero-model `review-watch.mjs` polling. |
| code-quality | Always-on code quality steering: small stackable PRs (soft ~200 non-test LOC target via `PreToolUse` nudge) and self-documenting code with minimal comments. |
| user-interaction | Skills for agent-to-user interaction, written in Simplified Technical English: `humans_are_dumb` checks claims in the prompt against evidence, `I_make_no_assumptions` asks when a request is not clear, and `presenting-options` shows each option with pros, cons, and a preference percentage. |
| linkedin-posts | Drafts, revises, and paste-safely formats LinkedIn posts in a natural human engineering voice (no em-dashes, no fluff) with Unicode bold, `▸ ` glyph bullets, single-blank-line whitespace, plain UTF-8 Windows clipboard delivery, and Knowledge Graph tracking. |

## Install

```sh
# Copilot CLI
copilot plugin marketplace add terrybuck/ai-utils-marketplace

# Claude Code
/plugin marketplace add terrybuck/ai-utils-marketplace
```

## Versioning

A plugin's `version` must be raised whenever its files change, so "installed version == version declared on `main`" always means "up to date".

- Bump `version` in `plugins/<name>/plugin.json`, `plugins/<name>/.claude-plugin/plugin.json`, and the plugin's entry in `.github/plugin/marketplace.json`; all must match.
- `.claude-plugin/marketplace.json` is the Claude Code catalog. It lists the same plugins without versions, so a version bump does not touch it. Add new plugins to both catalogs.
- The `Plugin version gate` step in `gates.yml` fails a pull request that changes anything under `plugins/<name>/` without a higher version than the base branch, or whose declared versions disagree.
- Not counted as a plugin change: `plugins/<name>/tests/**` and `plugins/<name>/README.md`.
- Run locally: `npm run version-gate -- --base origin/main` (defaults to `origin/main`, then `main`).