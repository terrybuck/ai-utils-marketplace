# AI Utils Marketplace

A collection of AI plugins.

| Plugin | Description |
|--------|-------------|
| playbook | ADR-driven vertical slices with seven agents: gm records ADRs, coach plans, player builds with TDD, referee orchestrates gates and parallel code-reviewer + test-reviewer reviews, enforcer fixes failures. Models are not pinned so each harness can route roles flexibly. |
| kg | Automatic Knowledge Graph hooks and bundled skills (`knowledge-graph-cli`, `kg-ingest`) for local and remote sessions: auto-pulls `kg brief` (with offline `.kg/snapshot.json` fallback), detects missing/empty graphs and git drift to nudge ingestion, and softly reminds agents to record updates. |
| code-quality | Always-on code quality steering: small stackable PRs (soft ~200 non-test LOC target via `PreToolUse` nudge) and self-documenting code with minimal comments. |

## Install

```sh
# Copilot CLI
copilot plugin marketplace add terrybuck/ai-utils-marketplace

# Claude Code
/plugin marketplace add terrybuck/ai-utils-marketplace
```
