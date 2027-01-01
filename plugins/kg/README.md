# kg Plugin

Automatic Knowledge Graph hooks and skills for local and remote agent sessions (`locally_hosted_kg`).

## Features

### Auto-Pull (`SessionStart`)

- Detect local (`http://127.0.0.1:8787`) or remote (`KG_URL` or `https://kg.cognitions.net`) connections automatically.
- Download the `kg` CLI from `${KG_URL}/cli/kg.mjs` when missing. Use in-memory headers so tokens stay out of `ps`.
- Export `KG_URL`, `KG_ACTOR`, and `PATH` into `CLAUDE_ENV_FILE` for later shell calls.
- Run `kg sync && kg brief --summary` and inject the output into session context.
- Read `.kg/snapshot.json` when the KG server is unreachable.
- Brief each repository when the session starts in a folder that holds several repositories with a `.kg/` folder.

### Ingestion and Drift Detection (`SessionStart`)

- **Missing `.kg/`:** Check the server for a matching graph name. Suggest `kg init && kg sync` or `kg-ingest`.
- **Opt-out:** Add an empty `.kgignore` file to skip KG notices in a repository.
- **Empty graph (`seq: 0`):** Suggest `kg-ingest` to seed the graph.
- **Git drift:** Compare git commits after the last `.kg/events.jsonl` event. Flag high-signal files or commit and age thresholds for incremental ingestion.

### Soft Push Nudges (`PostToolUse` and `Stop`)

- Remind the agent after `git commit`, `git merge`, or `gh pr create` when `.kg/` has no session update.
- Emit one soft reminder on `Stop` when code files change without a KG update.
- Always exit with code `0`. Do not break sessions.

### Smart KG Nudges (`UserPromptSubmit`, `PostToolUse`, and `Stop`)

- Track signals: a grilling or domain-modeling skill, a new ADR file or ADR issue, and direction-change phrases in a prompt.
- Store only a timestamp for each signal. The hook never stores prompt text.
- Track drift: changed files, commits since the last KG event, and a time ceiling.
- Treat a grilling session or an ADR as a strong signal. An ADR nudges at once. A grilling session nudges at the end of the turn.
- Treat a direction-change phrase as a weak signal. It nudges only when Jev confirms it or other drift exists.
- Send other triggers to the Jev model when `TYPESAFE_API_KEY` is set. Jev receives counts and labels only. It never receives prompts, code, or paths.
- Nudge on the rules alone when Jev is unavailable.
- Deliver the nudge as context after a tool call. On `Stop`, block once to ask the agent for one more turn. The hook skips the block when `stop_hook_active` is true.
- Throttle nudges with a cooldown and a session maximum.

## Environment Variables

| Variable | Purpose | Default |
|---|---|---|
| `KG_NUDGE` | Set `0` to disable smart nudges | enabled |
| `KG_NUDGE_COOLDOWN_MIN` | Minutes between nudges | `10` |
| `KG_NUDGE_CEILING_MIN` | Minutes of code changes before a time nudge | `45` |
| `KG_NUDGE_FILES` | Changed files that trigger a nudge | `5` |
| `KG_NUDGE_MAX` | Maximum nudges per session | `5` |
| `TYPESAFE_API_KEY` | API key for the Jev decision model | — |
| `KG_JEV` | Set `0` to disable Jev calls | enabled |
| `KG_JEV_THRESHOLD` | Minimum Jev score (0 to 1) for a nudge | `0.5` |
| `KG_JEV_URL` | Jev endpoint URL | `https://api.typesafe.ai/v1/systemone` |
| `KG_JEV_SIDECAR_URL` | Librarian diff-triage sidecar URL (https or local http) | `http://127.0.0.1:8788` |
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
- **Antigravity:** Clone this repository, then run `agy plugin install <path>\plugins\kg`. Antigravity cannot install from this marketplace file, because it needs archive sources. This install path was checked with `agy plugin validate` only. It was not run as a real install. Antigravity loads the `hooks.json` file at the plugin root. The hooks are `SessionStart`, `PreInvocation`, `PostToolUse`, and `Stop`.
  - Antigravity does not set `CLAUDE_ENV_FILE`. The hooks do not export `KG_URL`, `KG_ACTOR`, or the bootstrapped `kg` path to the agent shell. Set `KG_URL` in the environment before you start Antigravity.
  - Antigravity `PostToolUse` cannot add context. The hook queues the nudge, and `PreInvocation` delivers it before the next model call.
  - `Stop` asks the agent to continue once. It does nothing when the turn was cancelled or is already a continuation.
  - Check the package with `agy plugin validate plugins/kg`. The validator warns that `plugin.json` has an unknown `hooks` field. Claude Code and Copilot use that field, so keep it.

## Tests

```sh
node --test plugins/kg/tests/*.test.mjs
```
