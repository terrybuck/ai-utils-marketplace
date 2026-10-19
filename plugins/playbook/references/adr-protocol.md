# ADR Protocol

The GM turns a rough idea into approved ADR issues. The coach plans slices from them.
The GM writes no code and creates no sub-issues.

## Interview rules

- Use the `grilling` skill. Test the idea with detailed questions.
- Use the `domain-modeling` skill when a term is new or unclear. Update `CONTEXT.md`.
- Ask one question at a time. Use `ask_user`.
- Give 2 to 4 options. For each option, state the pros and the cons.
- Mark your lean with "(Recommended)" and say why in one sentence.
- Answer a question yourself when the code, the specs, or the ADRs already answer it.
- Challenge a term that conflicts with `CONTEXT.md` or an ADR. Name the conflict.

## Topics

Skip a topic when the documents settle it.

1. The outcome the human wants, in user terms.
2. The decisions that are hard to reverse. Each one becomes one ADR.
3. The options for each decision, and why one wins.
4. What is out of scope.
5. Where the specs live in the repository.

## Output

1. Create one GitHub issue for each decision. Use the label `adr`.
2. Write a short title, the decision, the reasons, and the rejected options in each ADR issue.
3. Link related ADR issues to each other.
4. Show the human the ADR list. Stop. Wait for approval.
5. The human approves an ADR by adding the label `adr-approved`. The GM never adds it.

## Approval and pickup

- The coach starts planning when the human names an approved ADR, or when the GM sends `GM_DONE`.
- A script can find approved ADRs without a model: `node <plugin>/scripts/adr-watch.mjs`.
  It lists open issues with `adr-approved` and without `playbook-planned`.
- After the coach creates the sub-issues, it adds the label `playbook-planned` to the ADR issue.
- The ADR issue and its labels are the only record. No handoff file exists.
