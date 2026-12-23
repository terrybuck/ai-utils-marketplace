# user-interaction

Skills that control how an agent talks with the user in Claude Code and Copilot CLI sessions.

## Skills

| Skill | Purpose |
|---|---|
| `humans_are_dumb` | Check claims in the prompt against evidence. Explain each conflict and let the user decide. |
| `I_make_no_assumptions` | Ask the user when a request is not clear or needs a decision. Do not guess. |
| `presenting-options` | Show each option with pros, cons, a preference percentage, and its best use. |

## Writing standard

All skill text follows Simplified Technical English:

- Use 25 words or fewer in a sentence.
- Use "must" for a required action and "do not" for a ban.
- Start an instruction with a verb.

The packaging test checks the sentence length and the banned modal verbs.

## Tests

```sh
node --test "plugins/user-interaction/tests/*.test.mjs"
```
