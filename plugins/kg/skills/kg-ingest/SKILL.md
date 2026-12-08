---
name: kg-ingest
description: Bootstrap a new Knowledge Graph for an uninitialized/empty repository OR perform incremental drift ingestion when commits, docs, ADRs, or manifests have changed since the last `.kg/` update. Works in both local and remote sessions.
---
# Knowledge Graph Ingestion (`kg-ingest`)

Use this skill in two scenarios (both automatically detected by the `kg` plugin's `SessionStart` hook):
1. **Initial Ingestion:** `.kg/` is missing or empty (`seq: 0`).
2. **Incremental Drift Ingestion:** `.kg/` exists, but commits or high-signal files (`README`, `docs/`, `adr/`, `package.json`, workflows, etc.) changed outside KG-tracked sessions.

## 1. Preflight (Local & Remote)

```bash
export KG_URL="${KG_URL:-http://127.0.0.1:8787}"   # remote: https://kg.cognitions.net
export KG_ACTOR="${KG_ACTOR:-agent:claude}"
kg health
```

- If `.kg/config.json` is **absent**: check `kg graphs` first.
  - If a graph matching the repo already exists on the server, run `kg init <graph_name> && kg sync` instead of re-ingesting from scratch.
  - Otherwise run `kg init <graph_name>` (`[a-zA-Z0-9_-]`, 1–64 chars).
- If `.kg/config.json` is **present**: run `kg sync && kg brief --summary` first so you extend the graph non-destructively.

## 2. Mode A — Initial Ingestion (New / Empty Graph)

1. **Survey actual sources** (never invent facts or evidence):
   - Docs: `README.md`, `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md`, `docs/`, `plan/`, ADR folders.
   - Manifests & CI: `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `docker-compose.yml`, `.github/workflows/`.
   - Optional backlog: open GitHub issues / recent merged PRs via `gh` if relevant.
2. **Seed `Phase` and `Constraint` nodes** (on a fresh `seq: 0` graph only):
   Write gap-free JSONL lines (`seq: 1..K`, `actor: "cli:seed-<graph>"`, never including `approve_decision`) into `.kg/events.jsonl` and run `kg restore && kg backup`.
3. **Populate nodes & edges in dependency order** using `kg batch --stdin`:
   - Workstreams (`act:ws-<slug>`, `kind: "workstream"`, linked to `phase_id`)
   - Leaf actions (`act:<slug>`, `slice | spike | bug | tech_debt | gate_fix | docs`, with `acceptance_criteria` and mandatory `evidence` if `done`)
   - Key artifacts (`art:<path-or-slug>`)
   - Proposed ADRs (`dec:<slug>`, always created `proposed` for human approval)
   - Findings (`fnd:<slug>`, open risks, known bugs, benchmarks)
   - Typed edges (`DEPENDS_ON`, `TOUCHES`, `GOVERNED_BY`, `IMPLEMENTS`, `PART_OF`)

## 3. Mode B — Incremental Drift Ingestion (Existing Graph)

When the hook reports drift (`N commits since last KG update` or high-signal file changes):

1. **Inspect only what changed since the last KG event:**
   ```bash
   LAST_TS=$(tail -n 1 .kg/events.jsonl | node -e "const l=require('fs').readFileSync(0,'utf8').trim(); console.log(l ? JSON.parse(l).ts : '')")
   if [ -n "$LAST_TS" ]; then
     git log --first-parent -m --since="$LAST_TS" --stat -- . ':(exclude).kg'
   fi
   ```
2. **Pull current KG state** (`kg brief --summary` and `kg plan`) so you reuse existing IDs instead of duplicating nodes.
3. **Apply targeted delta updates via `kg batch --stdin`:**
   - Completed work -> `set_status` to `done` with commit/PR `--evidence`.
   - New ADRs or architectural shifts -> `propose_decision` (or `propose_supersede`).
   - New packages/configs/workflows/docs -> `upsert_artifact` and `link` (`TOUCHES`).
   - New risks, TODOs, or regressions -> `record_finding`.
   - Obsolete tasks -> `set_status` to `obsolete` or `supersede_action` (never hard-delete).

## 4. Verify & Hand Off

```bash
kg audit --summary
kg brief --summary
```

Fix any orphan actions or missing links reported by `kg audit`, remind the user to commit `.kg/config.json`, `.kg/events.jsonl`, and `.kg/snapshot.json`, and list any proposed `Decision` IDs awaiting human approval.
