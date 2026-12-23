---
name: kg-ingest
description: Bootstrap a Knowledge Graph for a new repository or ingest git drift after code changes in local or remote sessions.
---
# Knowledge Graph Ingestion (`kg-ingest`)

Use this skill in two modes:

1. **Initial Ingestion:** Run this mode when `.kg/` is missing or empty (`seq: 0`).
2. **Incremental Drift Ingestion:** Run this mode when commits change code or docs after the last `.kg/` update.

The `SessionStart` hook detects both modes automatically.

## 1. Preflight (Local and Remote)

Verify the server connection first:

```bash
export KG_URL="${KG_URL:-http://127.0.0.1:8787}"   # remote: https://kg.cognitions.net
export KG_ACTOR="${KG_ACTOR:-agent:claude}"        # Antigravity: agent:antigravity
export PATH="$HOME/.local/bin:$PATH"
kg health
```

- When `.kg/config.json` is absent, run `kg graphs` first.
- If a graph matches the repository, run `kg init <graph_name> && kg sync`.
- If no graph matches, run `kg init <graph_name>` with 1 to 64 characters (`[a-zA-Z0-9_-]`).
- When `.kg/config.json` exists, run `kg sync && kg brief --summary` before writing.

## 2. Mode A: Initial Ingestion

1. Read real project files before you write to the graph. Do not invent facts or evidence.
   - Read docs: `README.md`, `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md`, `docs/`, `plan/`, and ADR folders.
   - Read manifests and CI: `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `docker-compose.yml`, `.github/workflows/`.
   - Inspect open issues and recent merged PRs with `gh` when relevant.
2. Seed `Phase` and `Constraint` nodes on an empty graph (`seq: 0`):
   - Write gap-free JSONL lines (`seq: 1..K`, `actor: "cli:seed-<graph>"`) into `.kg/events.jsonl`.
   - Do not include `approve_decision` events.
   - Run `kg restore && kg backup`.
3. Add nodes and edges in dependency order with `kg batch --stdin`:
   - Add workstreams (`act:ws-<slug>`, `kind: "workstream"`) linked to `phase_id`.
   - Add leaf actions (`act:<slug>`) with `acceptance_criteria`. Include `--evidence` for every `done` action.
   - Add key artifacts (`art:<path-or-slug>`).
   - Propose ADRs (`dec:<slug>`) with `status: "proposed"`.
   - Record findings (`fnd:<slug>`) for risks, bugs, and benchmarks.
   - Link typed edges (`DEPENDS_ON`, `TOUCHES`, `GOVERNED_BY`, `IMPLEMENTS`, `PART_OF`).

## 3. Mode B: Incremental Drift Ingestion

Use this mode when the hook reports drift or when commits change high-signal files after the last KG event:

1. Inspect commits after the last KG event:
   ```bash
   LAST_TS=$(tail -n 1 .kg/events.jsonl | node -e "const l=require('fs').readFileSync(0,'utf8').trim(); console.log(l ? JSON.parse(l).ts : '')")
   if [ -n "$LAST_TS" ]; then
     git log --first-parent -m --since="$LAST_TS" --stat -- . ':(exclude).kg'
   fi
   ```
2. Run `kg brief --summary` and `kg plan`. Reuse existing node IDs and do not create duplicates.
3. Apply targeted updates with `kg batch --stdin`:
   - Mark completed work as `done` with commit or PR `--evidence`.
   - Propose new ADRs with `propose_decision` or `propose_supersede`.
   - Add new packages, configs, workflows, or docs with `upsert_artifact` and `link`.
   - Record new risks, regressions, or open questions with `record_finding`.
   - Mark obsolete tasks as `obsolete` or call `supersede_action`. Do not hard-delete nodes.

## 4. Verify and Hand Off

Run the audit and brief commands:

```bash
kg audit --summary
kg brief --summary
```

Fix every orphan action or missing link that `kg audit` reports.
Remind the user to commit `.kg/config.json`, `.kg/events.jsonl`, and `.kg/snapshot.json`.
List every proposed `Decision` ID that waits for human approval.
