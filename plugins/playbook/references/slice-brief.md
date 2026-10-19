# Slice Brief

A Slice brief is the body of one GitHub sub-issue. The player reads only this brief. The
player does not read the ADR issue or other sub-issues. Put everything the player needs
in the brief. A brief with a missing fact is a defect.

## Where it lives

- The ADR issue is the parent. Each vertical slice is one sub-issue of the ADR issue.
- Closing the sub-issue marks the slice done. The merge of the slice PR closes it.

## Required sections

Use these headings in this order.

1. **Outcome** - One sentence. State the behavior a user sees when the slice is done.
2. **Slice type** - Name the vertical path: for example UI, API, domain, and data.
3. **Spec content** - Copy the relevant spec text. Add the spec file path and line range
   for each excerpt. Do not write "see the spec".
4. **ADR decisions** - Copy each ADR decision that governs this slice. Add the ADR issue
   number and the decision title. State the rule in one sentence.
5. **Acceptance criteria** - Number each criterion (AC1, AC2). Write each as a testable
   statement. Each criterion names one observable result.
6. **Test list** - List the first tests to write, in order. Start with the simplest case.
   The player can add tests.
7. **Code pointers** - List existing files, types, and patterns to reuse. Name them by path.
8. **Out of scope** - List what the player must not build.
9. **Dependencies** - Name the predecessor sub-issue, or write `none`.
10. **Base branch** - Name the branch to start from. For a dependent slice, name the
    predecessor slice branch.

## Rules

- Write in Simplified Technical English. See `simplified-technical-english.md`.
- Make the slice vertical. It must cross every layer needed for one working behavior.
- Do not split by layer (for example "database only").
- Keep the slice small enough for one player session.
- Do not link to a spec in place of copying its content.
- Do not put thresholds, tool names, or run commands in the brief. The gate scripts own them.

## Template

```markdown
## Outcome
<one sentence>

## Slice type
<layers crossed>

## Spec content
<copied text> (`path/to/spec.md` lines 10-24)

## ADR decisions
- ADR #<n> "<title>": <rule>

## Acceptance criteria
- AC1: <testable statement>

## Test list
1. <first test>

## Code pointers
- `path/to/file`: <why>

## Out of scope
- <item>

## Dependencies
<#issue or none>

## Base branch
<branch>
```
