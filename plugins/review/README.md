# Review Plugin

Standalone role-based AI code review plugin for GitHub Actions and agent sessions.

## Architecture

1. Stage 0 runs deterministic quality gates first (`gate.mjs`, lint, tests, coverage, duplication, CRAP).
2. Stage 1 runs `.github/workflows/role-review-triage.yml` with `scripts/review-triage.mjs`.
3. In default `route` mode, only provably non-executable diffs (`*.md`, `LICENSE`, `.gitignore`) auto-pass as `review:pass`.
4. All code PRs queue `review:needed` with a Jev per-file focus manifest (`spec`, `security`, `test`, `low-risk`).
5. Stage 2 polls `scripts/review-watch.mjs` at zero LLM cost, claims PRs with `review:in-progress`, runs specialist reviewers, and filters findings through `verifier.agent.md`.

## Roles

- `spec-reviewer`: checks PR intent, acceptance criteria, and untouched call-sites, siblings, and matching configs.
- `security-reviewer`: checks entry-point to sink vulnerabilities and enforces fail-closed checks on secrets, tokens, and unsafe logging.
- `test-reviewer`: checks test strength, edge cases, over-mocking, and weakened assertions.
- `verifier`: drops unverified blocking claims, deduplicates low-severity notes, and coordinates the 1-attempt auto-fix loop.

## Overlay Configuration

Add `.review/rules.json` in a target repository to define project invariants, security paths, and optional `mode: "gate"` opt-in.
See `references/review-protocol.md` for the full review contract and precision metrics workflow.
