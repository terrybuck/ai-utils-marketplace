# kg Plugin

Automatic Knowledge Graph hooks and skills for **local** and **remote** agent sessions (`locally_hosted_kg`).

## What It Does

- **Auto-pull (`SessionStart`):**
  - Resolves local (`http://127.0.0.1:8787`) or remote (`KG_URL` / `https://kg.cognitions.net` with `KG_TOKEN` + optional Cloudflare Access headers).
  - Auto-bootstraps the `kg` CLI from `${KG_URL}/cli/kg.mjs` if missing (using in-memory `fetch` headers so tokens never appear in `ps`).
  - Exports `KG_URL`, `KG_ACTOR`, and `PATH` into `CLAUDE_ENV_FILE` so subsequent Bash tool calls inherit them.
  - Runs `kg sync && kg brief --summary` and injects the result into session context — or falls back to reading `.kg/snapshot.json` offline when the server is unreachable.
- **Ingestion & Drift Detection (`SessionStart`):**
  - **Missing `.kg/` in a real project:** checks if a matching graph already exists on the server (`kg init && kg sync`) or softly suggests running the bundled `kg-ingest` skill. Add an empty `.kgignore` file to opt out.
  - **Empty `.kg/` (`seq: 0`):** suggests running `kg-ingest` to seed the graph.
  - **Git drift:** compares commits since the last `.kg/events.jsonl` timestamp, flagging high-signal changes (`README`, `docs/`, `adr/`, `plan/`, manifests, workflows) or `>= 5` commits (`KG_DRIFT_COMMITS`) / `>= 7` days (`KG_DRIFT_DAYS`) for incremental ingestion.
- **Soft Push Nudges (`PostToolUse` & `Stop`):**
  - Reminds the agent after `git commit`, `git merge`, or `gh pr create` if `.kg/` wasn't updated during the session.
  - Emits a one-shot soft reminder on `Stop` if code files changed without a KG update. Never hard-blocks (always exits `0`).

## Environment Variables

| Variable | Purpose | Default |
|---|---|---|
| `KG_URL` | Explicit KG server URL | Auto (`127.0.0.1:8787` local, or `KG_REMOTE_URL` if `KG_TOKEN` set) |
| `KG_REMOTE_URL` | Remote KG fallback URL when `KG_TOKEN` is set | `https://kg.cognitions.net` |
| `KG_TOKEN` | Bearer token for remote KG server | — |
| `KG_CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_ID` | Optional Cloudflare Access client ID | — |
| `KG_CF_ACCESS_CLIENT_SECRET` / `CF_ACCESS_CLIENT_SECRET` | Optional Cloudflare Access client secret | — |
| `KG_ACTOR` | Actor ID recorded on writes | `agent:claude` / `agent:copilot` |
| `KG_AUTO_BOOTSTRAP` | Set `0` to disable auto-downloading `kg` CLI | enabled |
| `KG_ALLOW_CONFIG_URL` | Set `1` to allow sending auth/bootstrapping from non-local `.kg/config.json` URLs | disabled |
| `KG_DRIFT_COMMITS` | Commit count threshold for drift notice | `5` |
| `KG_DRIFT_DAYS` | Stale days threshold (with >= 1 commit) for drift notice | `7` |

## Harness Support

- **Claude Code:** Uses `hooks/hooks.json` automatically when installed from the marketplace.
- **Copilot CLI:** Copy `hooks/copilot-hooks.json` into your repository's `.github/hooks/` directory (or `~/.copilot/hooks/`), pointing `PLUGIN_ROOT` to the installed plugin directory. Both harnesses execute the same `scripts/kg-hook.mjs` entrypoint.

## Tests

```sh
node --test plugins/kg/tests/*.test.mjs
```
