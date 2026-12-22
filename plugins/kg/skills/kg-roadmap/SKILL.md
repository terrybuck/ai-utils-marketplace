---
name: kg-roadmap
description: Prioritize work from the KG priority-first roadmap and render an interactive roadmap UI during feature grilling or backlog triage.
---
# Knowledge Graph Roadmap (`kg-roadmap`)

The Knowledge Graph stores project ideas, slices, and workstreams as `Action` nodes.
Without ordering, a graph turns into an unprioritized shotgun blast of ideas.
Use `roadmap_order` (priority-first timeline rank, smaller = sooner/higher priority) and optional `deadline` (`YYYY-MM-DD`, unused until needed) to keep work ordered.

## 1. Prioritize Next Work from the Roadmap

Before choosing what to work on next:

```bash
kg roadmap --summary
kg frontier --summary
```

- `kg frontier` automatically sorts **placed** actions (`roadmap_order` set) before **unplaced** actions, then falls back to `priority` (`p0`–`p3`).
- Prefer the leftmost (lowest `roadmap_order`) unblocked action on the roadmap.
- When the roadmap has unplaced open ideas, suggest triaging them onto the timeline before starting new speculative work.

## 2. Interactive Priority-Timeline UI (During Feature Grilling)

Whenever the user is grilling out a new feature (e.g., `/grill-me`, domain modeling, or brainstorming) or asks to prioritize ideas:

1. Fetch the current roadmap state with `kg roadmap` (or read `.kg/snapshot.json` if offline).
2. Render an **interactive HTML roadmap UI** in the chat/canvas (using `generative_ui` in Antigravity, or the `Roadmap` tab in `kg-factory`):
   - **Primary axis:** horizontal priority-first timeline (`← Do Next / Highest Priority` to `Later / Lower Priority →`).
   - **Feature boxes:** show rank (`#1`, `#2`, …), title, ID, kind, priority badge, status, and optional deadline badge only if set.
   - **Interactive placement:** Let the user drag boxes between slots on the timeline (or use `←`/`→` buttons). Stage the newly grilled feature in an **Unplaced / New Feature** dock for direct placement.
   - **Output / persistence:** display or apply the resulting `kg upsert-action` and `kg place` commands.
3. Once the user confirms the placement, persist it to the KG:

```bash
# New feature placed directly before an existing roadmap item
kg upsert-action act:my-feature -t "My Feature" -k slice -p p1 -r "Grilled new feature"
kg place act:my-feature --before act:existing-item -r "Place on roadmap priority timeline"

# Reposition an existing item
kg place act:other --after act:my-feature -r "Reprioritize after new feature"

# Move back to unplaced backlog
kg place act:later-idea --unplace -r "Defer off active timeline"
```

## 3. Keeping the KG Clean

- The KG remains pure data: `roadmap_order` is a fractional number (e.g. `100`, `150`, `200`) so inserting between any two boxes only updates one node.
- Do not force deadlines; `deadline` is strictly optional (`--deadline YYYY-MM-DD`).
- Always run `kg place` or `kg upsert-action` with a clear `-r` rationale so roadmap changes are audited in `.kg/events.jsonl`.
