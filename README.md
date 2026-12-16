# AI Utils Marketplace

A collection of AI plugins.

| Plugin | Description |
|--------|-------------|
| playbook | ADR-driven vertical slices with five agents: gm records ADRs, coach plans, player builds with TDD, referee verifies with quality gates, enforcer fixes failures. Each agent pins its model: `claude-opus-5.5` for gm, referee, and enforcer; `claude-sonnet-5.5` for coach and player. |
| kg | Automatic Knowledge Graph hooks and bundled skills (`knowledge-graph-cli`, `kg-ingest`) for local and remote sessions: auto-pulls `kg brief` (with offline `.kg/snapshot.json` fallback), detects missing/empty graphs and git drift to nudge ingestion, and softly reminds agents to record updates. |
| review | Standalone role-based AI code review plugin with Jev per-file attention routing (`route` mode default), 3 specialist reviewers (`spec-reviewer`, `security-reviewer`, `test-reviewer`), `verifier` precision filter, 1-attempt auto-fix loop, and zero-model `review-watch.mjs` polling. |
| code-quality | Always-on code quality steering: small stackable PRs (soft ~200 non-test LOC target via `PreToolUse` nudge) and self-documenting code with minimal comments. |

## Install

```sh
# Copilot CLI
copilot plugin marketplace add terrybuck/ai-utils-marketplace

# Claude Code
/plugin marketplace add terrybuck/ai-utils-marketplace
```
