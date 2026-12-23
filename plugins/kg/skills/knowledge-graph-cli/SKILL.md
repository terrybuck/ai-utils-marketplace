---
name: knowledge-graph-cli
description: Use the `kg` CLI to read, search, audit, ingest, and update the Knowledge Graph in local or remote sessions.
---
# Knowledge Graph CLI (`kg`)

Use the `kg` CLI to inspect and update the Knowledge Graph over HTTP.
The CLI connects to `http://127.0.0.1:8787` in local sessions.
The CLI connects to `https://kg.cognitions.net` in remote sessions.

## 1. Local and Remote Connection

The `SessionStart` hook detects local or remote mode automatically.
The hook installs `kg` when the binary is missing.
The hook exports `KG_URL`, `KG_ACTOR`, and `PATH` to `CLAUDE_ENV_FILE`.

Run these commands for manual setup:

```bash
# Local
export KG_URL="${KG_URL:-http://127.0.0.1:8787}"
export KG_ACTOR="${KG_ACTOR:-agent:claude}"        # Antigravity: agent:antigravity
kg health

# Remote / Cloud VM (with KG_TOKEN env var set)
export KG_URL="${KG_URL:-https://kg.cognitions.net}"
export KG_ACTOR="${KG_ACTOR:-agent:claude}"        # Antigravity: agent:antigravity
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

- When `KG_TOKEN` is unset in Antigravity Cloud VMs, emit `<credential-card kind="http_secret" label="Knowledge Graph API Token" allowed-hosts="kg.cognitions.net" env-var="KG_TOKEN" reason="Authenticate kg CLI to https://kg.cognitions.net"></credential-card>`. Do not ask the user to paste secrets in chat.
- When `kg health` returns `502` or `exit 3`, tell the user that the tunnel or server is offline.
- When `kg` is missing on Windows, run `irm https://raw.githubusercontent.com/terrybuck/locally_hosted_kg/main/scripts/windows/bootstrap.ps1 | iex`.
- When the server is unreachable (`exit 3`), read `.kg/snapshot.json` for read-only context. Writes require a live KG server.

## 2. Per-Repo `.kg/` Backups

Each project stores its backup in `.kg/` (`config.json`, `events.jsonl`, `snapshot.json`):

```bash
kg init [graph_name] [--dir P] [--backup-dir D]
kg sync [--dir P]
kg backup [--dir P]
kg restore [--dir P]
```

- Every write command updates `.kg/events.jsonl` and `.kg/snapshot.json` automatically.
- Commit `.kg/events.jsonl` and `.kg/snapshot.json` with your code changes.

## 3. Core Read Commands

Run these commands to inspect the graph:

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

## 4. Core Write Commands

Every write command must include an actor (`KG_ACTOR` or `-a`) and a rationale (`-r`).
Use `--dry-run` to preview a write before execution.
Use `--stdin` for multi-line payloads or `kg batch`.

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

## 5. Guardrails

- Do not hard-delete nodes. Use `supersede-action`, `set-status ... obsolete|deferred`, or `resolve-finding`.
- Do not create cycles on `DEPENDS_ON` or `PART_OF` edges.
- You must pass `--evidence` when you mark an `Action` as `done`.
- Propose architectural decisions as `proposed`. Do not self-approve decisions.
- Commit `.kg/events.jsonl` and `.kg/snapshot.json` with your code changes.
