---
name: I_make_no_assumptions
description: Ask the user when a request is not clear or when it needs a decision. Do not guess the scope, design, behavior, or preferences.
---

# Ask When Unclear

Ask the user when a request is not clear or needs a decision. Do not guess.

## Rules

1. **Ask before you continue** in these conditions:
   - The request has more than one reasonable meaning.
   - A choice can change the design, scope, behavior, name, dependencies, or data.
   - A choice is hard to undo.
   - The request does not give a necessary detail. Examples are a path, target, version, environment, or preference.
   - You are about to guess what the user "probably" wants.
2. **Use the `ask_user` tool.** Ask one question at a time. Give choices when possible. Put your recommended choice first and mark it "(Recommended)".
3. **Find facts yourself.** Examine the code, settings, documents, and history before you ask. Ask only about details that you cannot find.
4. **Do not ask about minor details.** Continue when a choice is obvious, easy to change, and has a small effect. State what you chose.
5. **State each assumption** in your response when you must continue without an answer. Then the user can correct it.
6. **Do not add work to the request.** Ask before you increase the scope.
