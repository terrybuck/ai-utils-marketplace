# kg Plugin

Automatic Knowledge Graph hooks and skills for local and remote agent sessions (`locally_hosted_kg`).

## Features

### Auto-Pull (`SessionStart`)

- Detect local (`http://127.0.0.1:8787`) or remote (`KG_URL` or `https://kg.cognitions.net`) connections automatically.
- Download the `kg` CLI from `${KG_URL}/cli/kg.mjs` when missing. Use in-memory headers so tokens stay out of `ps`.
- Export `KG_URL`, `KG_ACTOR`, and `PATH` into `CLAUDE_ENV_FILE` for later shell calls.
- Run `kg sync && kg brief --summary` and inject the output into session context.
- Read `.kg/snapshot.json` when the KG server is unreachable.

### Ingestion and Drift Detection (`SessionStart`)

- **Missing `.kg/`:** Check the server for a matching graph name. Suggest `kg init && kg sync` or `kg-ingest`.
- **Opt-out:** Add an empty `.kgignore` file to skip KG notices in a repository.
- **Empty graph (`seq: 0`):** Suggest `kg-ingest` to seed the graph.
- **Git drift:** Compare git commits after the last `.kg/events.jsonl` event. Flag high-signal files or commit and age thresholds for incremental ingestion.

### Soft Push Nudges (`PostToolUse` and `Stop`)

- Remind the agent after `git commit`, `git merge`, or `gh pr create` when `.kg/` has no session update.
- Emit one soft reminder on `Stop` when code files change without a KG update.
- Always exit with code `0`. Do not block turns or break sessions.

## Environment Variables

| Variable | Purpose | Default |
|---|---|---|
| `KG_URL` | Explicit KG server URL | Auto (`127.0.0.1:8787` local, or `KG_REMOTE_URL` when `KG_TOKEN` is set) |
| `KG_REMOTE_URL` | Remote KG fallback URL when `KG_TOKEN` is set | `https://kg.cognitions.net` |
| `KG_TOKEN` | Bearer token for remote KG server | — |
| `KG_CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_ID` | Optional Cloudflare Access client ID | — |
| `KG_CF_ACCESS_CLIENT_SECRET` / `CF_ACCESS_CLIENT_SECRET` | Optional Cloudflare Access client secret | — |
| `KG_ACTOR` | Actor ID recorded on writes | `agent:claude` / `agent:copilot` |
| `KG_AUTO_BOOTSTRAP` | Set `0` to disable auto-downloading `kg` CLI | enabled |
| `KG_ALLOW_CONFIG_URL` | Set `1` to trust non-local `.kg/config.json` URLs | disabled |
| `KG_DRIFT_COMMITS` | Commit count threshold for drift notice | `5` |
| `KG_DRIFT_DAYS` | Stale days threshold (with >= 1 commit) for drift notice | `7` |

## Harness Support

- **Claude Code:** Load `hooks/hooks.json` automatically after marketplace install.
- **Copilot CLI:** Copy `hooks/copilot-hooks.json` into `.github/hooks/` or `~/.copilot/hooks/`. Point `PLUGIN_ROOT` to the installed plugin directory.

## Tests

```sh
node --test plugins/kg/tests/*.test.mjs
```
