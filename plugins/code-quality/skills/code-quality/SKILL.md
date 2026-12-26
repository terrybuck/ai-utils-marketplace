---
name: code-quality
description: >
  Steering for small stackable PRs (soft 200 non-test LOC target), self-documenting
  code with minimal comments, and dependency safety checks before installing packages.
  Use when planning slices, installing dependencies, writing or refactoring code, or
  opening pull requests.
---

# Code Quality Steering

Keep pull requests small, keep code self-documenting, and safety-check every new dependency.

## Small, stackable PRs

- Target 200 changed production lines or fewer per PR.
- Exclude test files, snapshots, and lockfiles from the line count.
- Treat 200 lines as a soft upper limit.
- Do not sacrifice clarity, cohesion, or correctness to hit an exact line count.
- Stack PRs when a change is larger than one focused slice.
- Base each dependent PR on its predecessor branch and rebase the stack after feedback.
- Split work along clean seams: preparatory refactor, core logic, then wiring or UI.

## Self-documenting code

- Let code speak for itself through clear names, small functions, and shallow control flow.
- Do not add comments that narrate what the code does.
- Remove existing redundant comments in files you touch.
- Replace a comment by extracting a well-named helper, constant, or guard clause.
- Keep a comment only for a non-obvious constraint, invariant, or external workaround that code cannot express.

## Package and dependency safety

- Never install or import a new third-party package without checking its provenance first.
- Verify the exact package name and registry scope to avoid typosquats and lookalike packages.
- Check the maintainer, repository, license, and recent CVEs or security advisories before adding a package.
- Check whether the package runs `postinstall` scripts, executes project config files, or downloads native binaries on first run.
- Pin a known-safe version range in manifests and lockfiles rather than floating unpinned versions in CI.
- Keep static analyzers and linters in read-only mode in CI (never run `--fix` against untrusted repositories).
