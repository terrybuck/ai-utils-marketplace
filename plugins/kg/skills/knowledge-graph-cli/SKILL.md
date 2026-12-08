---
name: knowledge-graph-cli
description: Use the self-updating `kg` CLI to read, search, audit, bootstrap/ingest, and update the `locally_hosted_kg` Knowledge Graph in local or remote sessions. Use whenever checking project plans, roadmap, ready frontier, decisions, findings, or recording completed work and architectural trade-offs.
---
# Knowledge Graph CLI (`kg`)

Use the self-updating `kg` CLI (from `terrybuck/locally_hosted_kg`) to inspect and update the Knowledge Graph over HTTP (`http://127.0.0.1:8787` locally, or `https://kg.cognitions.net` in remote/cloud sessions).

## 1. Local & Remote Connection

The `kg` plugin's `SessionStart` hook auto-detects local vs. remote sessions, bootstraps `kg` if missing, and exports `KG_URL`, `KG_ACTOR`, and `PATH`. If running manually:

```bash
# Local
export KG_URL="${KG_URL:-http://127.0.0.1:8787}"
export KG_ACTOR="${KG_ACTOR:-agent:claude}"
kg health

# Remote / Cloud VM (with KG_TOKEN env var set)
export KG_URL="${KG_URL:-https://kg.cognitions.net}"
export KG_ACTOR="${KG_ACTOR:-agent:claude}"
export PATH="$HOME/.local/bin:$PATH"
if ! command -v kg >/dev/null 2>&1; then
  mkdir -p ~/.local/bin
  {
    printf 'header = "Authorization: Bearer %s"\n' "$KG_TOKEN"
    [ -n "${CF_ACCESS_CLIENT_ID:-}" ] && printf 'header = "CF-Access-Client-Id: %s"\n' "$CF_ACCESS_CLIENT_ID"
    [ -n "${CF_ACCESS_CLIENT_SECRET:-}" ] && printf 'header = "CF-Access-Client-Secret: %s"\n' "$CF_ACCESS_CLIENT_SECRET"
  } | curl -fsS --config - "${KG_URL}/cli/kg.mjs" -o ~/.local/bin/kg
  chmod +x ~/.local/bin/kg
fi
kg health
```

If the server is unreachable (`exit 3`), read `.kg/snapshot.json` for read-only context; writes require the live server.

## 2. Core Read Commands

```bash
kg sync                                                # reconcile .kg/events.jsonl <-> server
kg brief --summary                                     # 1-shot: health + frontier + pending ADRs + audit
kg frontier [--phase phase:mvp] [--limit N] [--summary]
kg context <action_id>                                 # full briefing for one action
kg search [query] [--label Action] [--status open]
kg plan [--phase phase:mvp] [--include-done]
kg decisions [--summary]
kg subgraph <root_id> [--depth 2]
kg audit [--stale-days 7] [--summary]
kg graphs
```

## 3. Core Write Commands

Every write requires an actor (`KG_ACTOR` or `-a`) and rationale (`-r`). Prefer `--dry-run` first if unsure, and `--stdin` for multi-line payloads or `kg batch`.

```bash
# Start and complete work (--evidence is required for done)
kg set-status <action_id> in_progress -r "Starting implementation"
kg set-status <action_id> done -e "PR #42 merged, tests green" -r "Completed slice"

# Actions, artifacts, edges
kg upsert-action act:example -t "Title" -k slice --phase-id phase:mvp -r "Plan slice"
kg upsert-artifact art:example --path path/to/file -k file -r "Track artifact"
kg link <src> <PART_OF|DEPENDS_ON|GOVERNED_BY|TOUCHES|IMPLEMENTS|DISCOVERED_IN> <dst> -r "Link"

# Decisions (always created as status='proposed' for human approval)
kg propose-decision dec:example -t "Title" --why "Rationale" -r "Propose ADR"

# Findings (use --summary="..." with `=` to avoid colliding with global --summary)
kg finding fnd:example <target_id> -k risk -t "Title" --summary="Details" --blocking -r "Record finding"
kg resolve-finding <finding_id> --resolution "How resolved" -r "Verified fix"
```

## 4. Guardrails

- **No hard deletes:** Use `supersede-action`, `set-status ... obsolete|deferred`, or `resolve-finding`.
- **No cycles** on `DEPENDS_ON` or `PART_OF`.
- **Evidence required** to mark an `Action` `done`.
- **Human-gated ADRs:** Agents propose decisions; humans approve them.
- **Commit `.kg/`:** Every write auto-updates `.kg/events.jsonl` and `.kg/snapshot.json`. Commit them alongside code changes.
