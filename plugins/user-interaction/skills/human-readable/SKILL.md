---
name: human-readable
description: Write human-facing UI copy, roadmap summaries, inbox items, and explanations in plain English grounded in the human_ai_interface Knowledge Graph.
---
# Human-Readable Interface Standard

Keep structured graph data for AI agents. Write all human-facing UI text, roadmap cards, inbox items, and summaries in plain English.

## Core Rules

1. **Answer What and Why first.**
   - State what the task, decision, or risk is in simple words.
   - State why it matters, what it unlocks, or what breaks without it.
2. **Prove faithfulness before fluency.**
   - Ground every explanation in recorded facts from the graph, code, or PR.
   - Show missing details as unknown or not recorded yet.
   - Do not invent rationale, hide gaps, or imply completion without evidence.
3. **Lower verification cost.**
   - Co-locate plain explanations next to the diff, evidence, and action controls.
   - Keep raw node IDs, commit hashes, and technical codes as secondary metadata.
   - Use plain labels instead of internal jargon (`Decision Needed` instead of `ADR`, `Blocking Risk` instead of `Empirical Finding`).
4. **Use Simplified Technical English.**
   - Keep each sentence to 25 words or fewer.
   - Use active voice, present tense, and common words.
   - Put one idea in each sentence.
   - Use a short list instead of a long joined sentence.

## Human-AI Boundary

- Store strict IDs, schemas, and edges in the Knowledge Graph for AI tools.
- Translate graph state into plain English in the KG Factory UI and in human inbox items.
- Check the `human_ai_interface` Knowledge Graph (`kg --graph human_ai_interface export full`) before changing human-facing explanation patterns.
