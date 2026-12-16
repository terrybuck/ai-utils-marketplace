---
name: pr-watch-and-retry
description: Watch GitHub PR quality gates using adaptive timeouts derived from recent build times, and perform at most 1 automated fix attempt before escalating to human review.
tags:
  - github
  - ci
  - quality-gates
  - pr-review
dependencies:
  - gh
  - git
  - node>=22
---
# PR Watch and 1-Attempt Retry (`pr-watch-and-retry`)

Use this skill after pushing a commit or opening a pull request when you want the active session to wait for GitHub Actions quality gates to finish and automatically fix failures—without burning tokens on an LLM polling loop and without looping indefinitely.

## Guardrails

- **Hard 1-attempt fix cap:** The agent gets **at most 1 automated fix attempt** per PR failure cycle. Never loop a second time.
- **Zero-token waiting:** Never poll in an LLM loop (`sleep` + repeated model turns). Use the deterministic watcher script (`scripts/watch-pr.mjs`) as a background command (fast builds) or a one-off scheduled resume trigger (slow builds).
- **Do not waste the fix attempt on infra flakes:** If checks failed due to runner timeouts, cancellation, or 5xx/infra errors, rerun the failed job (`gh run rerun <run-id> --failed`) or escalate—do not edit code.
- **Respect review labels:** Check both CI status checks and role-based review labels (`review:pass`, `review:changes-requested`).

## 1. Estimate Build Time and Pick Watch Strategy

Run the estimator against the target repo (defaults to the current git repo):

```bash
node scripts/watch-pr.mjs --estimate [--repo owner/repo] [--workflow "<name>"]
```

The script inspects up to 20 recent completed GitHub Actions runs and computes `p50Seconds`, `p75Seconds`, `mode`, `timeoutSeconds`, `pollIntervalSeconds`, and `scheduleDelaySeconds`:

- **Fast builds (`p75Seconds <= 600` — 10 min or less):** `mode` is `"watch"`. Run `scripts/watch-pr.mjs --pr <number>` as a **background command** so the session stays idle (zero tokens) and wakes up reactively when checks settle.
- **Slow builds (`p75Seconds > 600`):** `mode` is `"schedule"`. Schedule a one-off resume trigger (`resume_current_conversation: true`) for `now + scheduleDelaySeconds` (`ceil(1.2 * p75)`, minimum 5 min). When the session wakes up, check `gh pr checks <number>` and either handle the result or run `watch-pr.mjs` for any remaining time.
- **No run history:** Defaults to `p75Seconds: 300`, `mode: "watch"`, `timeoutSeconds: 900`, `pollIntervalSeconds: 30`.

## 2. Watch the Pull Request (Fast Builds)

Launch the watcher as a background task immediately after pushing:

```bash
node scripts/watch-pr.mjs --pr <PR_NUMBER> [--repo owner/repo] [--head-sha "$(git rev-parse HEAD)"]
```

What `watch-pr.mjs` does:
1. Waits up to 45s (configurable with `--max-register-wait`) for GitHub Actions to register check runs on the pushed `HEAD` SHA.
2. Polls `gh pr view` at the adaptive `pollIntervalSeconds` (`clamp(15s, p75 / 6, 60s)`) up to `timeoutSeconds` (`clamp(300s, 2 * p75, 1500s)`).
3. Exits with a compact JSON summary on stdout:
   - `exit 0` (`status: "pass"`): All checks passed and no `review:changes-requested` label is present.
   - `exit 1` (`status: "fail"`): One or more checks failed or `review:changes-requested` was applied.
   - `exit 2` (`status: "infra_flake"`): Failure looks like cancellation, stale, or runner timeout.
   - `exit 3` (`status: "timeout"`): Checks did not finish within `timeoutSeconds`.

## 3. Handle the Outcome (Strict 1-Attempt Cap)

Track `retry_attempted` for the current PR in your session (or via the `retry:attempted` PR label).

### Case A: `status === "pass"`
- Verify no unresolved `review:changes-requested` label or blocking review comments exist.
- Report `PASS` to the user (no human review required unless low-severity human-attention items were flagged).

### Case B: `status === "infra_flake"` or `status === "timeout"`
- For `p75Seconds <= 1200` (20 min or less), you may run `gh run rerun <run-id> --failed` once and re-watch; do **not** edit code.
- For slow builds (`p75Seconds > 1200`) or repeated timeouts, stop and report the failing/stalled check URL to the user.

### Case C: `status === "fail"` and `retry_attempted === false` (1 Fix Attempt)
1. Fetch compact failure context only (do not dump full logs):
   ```bash
   gh run view <run-id> --log-failed | tail -n 120
   ```
   Also inspect any `plugins/review` PR review comments if `review:changes-requested` is set.
2. Verify the failure is a concrete, unambiguous code/test/gate issue. If it is ambiguous or requires a product/architecture decision, skip auto-fixing and escalate immediately.
3. Apply the targeted fix, run local deterministic gates (`npm run gates` / `npm test` / `gate.mjs`) to verify locally, commit, and push.
4. Set `retry_attempted = true` (and optionally add the `retry:attempted` label if the repo uses it).
5. Run the watcher **one final time** on the new `HEAD` SHA to verify green.

### Case D: `status === "fail"` and `retry_attempted === true`
- **Stop immediately.** Do not attempt a second fix.
- Report a concise summary to the user: failing check name, run URL, `file:line`, compact error excerpt, and what the 1 fix attempt already tried.
