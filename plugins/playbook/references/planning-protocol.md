# Planning Protocol

The coach plans vertical slices with the human, in an interview. The coach reads the ADRs
and specs first and asks only what the documents do not answer.

## Inputs

- The human names the ADR issue at kickoff, as a number or URL. Do not guess it.
- ADRs are GitHub issues. Read the named ADR issue and each ADR it links.
- Specs are repository files. Find them with the ADR links and the repository layout.
  Ask the human when the spec location is unclear.

## Interview rules

- Ask one question at a time. Use `ask_user`.
- Give 2 to 4 options. For each option, state the pros and the cons.
- Mark your lean with "(Recommended)" and say why in one sentence.
- Answer a question yourself when the ADR, a spec, or the code already answers it.
- Challenge a term that conflicts with `CONTEXT.md` or the ADRs. Name the conflict.
- Use the exact glossary terms.

## Topics

Cover these topics. Skip a topic when the documents settle it.

1. Which behaviors the ADR requires, in user terms.
2. How to cut each behavior into one vertical slice. A slice crosses every layer it needs. Aim for 200 changed production lines or fewer (tests do not count). Stack dependent slices for larger changes, without sacrificing quality.
3. The order of the slices and which slices depend on others.
4. The acceptance criteria for each slice.
5. What is out of scope for each slice.

## Output

1. Create one sub-issue for each slice under the ADR issue. Use `slice-brief.md`.
2. Put the full brief in the sub-issue. The player reads nothing else.
3. Record dependencies in the sub-issues and in your plan summary.
4. Show the human a plan summary: slice titles, dependencies, and parallel groups.
5. Stop. Wait for the human to approve the plan. Do not start any player before approval.

When the human changes the plan, edit the sub-issues and ask for approval again.
