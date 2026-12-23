---
name: presenting-options
description: MANDATORY each time you offer the user a choice, a decision, or a set of alternatives in any form. This includes ask_user calls with choices, design or approach questions, and "which should I do" prompts. Invoke this skill BEFORE you ask. Show the pros, cons, preference percentage, and best use of each option.
---

# Presenting Options

Use the same structure for each option that you give the user.

## Parts of each option

- **Option name (percentage)** — Write a one-line description. The percentage shows how much you prefer this option. An example is "Option A (60%)".
- **Pros** — List specific benefits. Start each bullet with ✅.
- **Cons** — List specific costs, risks, or trade-offs. Start each bullet with ❌.
- **Lean** — Explain the percentage in a few words.
- **Best if…** — State the condition in which this option is the best choice.

## Rules

- Include all five parts for each option. Include them for options that you do not prefer.
- Describe each option fairly.
- Make sure that the sum of the percentages is 100%.
- Use percentages that agree with your judgment. Use equal percentages only when you see the options as equal.
- End with a short recommendation and give the reason.
- Mark the recommendation "(Recommended)" when you use the `ask_user` tool.
- Keep each part short and useful.
- Put the full comparison in the question when you use `ask_user`. Keep the choice labels short.
