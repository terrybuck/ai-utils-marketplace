---
name: code-quality
description: >
  Steering for small stackable PRs (soft 200 non-test LOC target) and self-documenting
  code with minimal comments. Use when planning slices, writing or refactoring code, or
  opening pull requests.
---

# Code Quality Steering

Keep pull requests small and keep code self-documenting.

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
