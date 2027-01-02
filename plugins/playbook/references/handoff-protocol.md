# Handoff Protocol

Agents hand off work by session messages only. No handoff files exist. The sub-issue, the ADR
issue, and the pull request are the only durable records. The verdict is not a handoff file.
The referee prints it with `gate.mjs verdict` and writes it in the PR body and in `REFEREE_DONE`.

## Rules

- Create each role with `create_session`. Set `kickoff.agent`, `kickoff.mode: "interactive"`,
  `coordinate_with_creator: true`, and `notify_on_idle: "always"`.
- Follow "Model routing" below before you set `kickoff.model`.
- An idle notice carries no result. Send the result message with `send_session_message`
  before the session goes idle.
- Reply to the creator session named in the kickoff prompt.
- Keep a message short. Send coordinates, not copied bodies, diffs, or logs.
- If a session dies, its work is lost. The coach reads the ADR issue. Closed sub-issues are done.
  The coach restarts each open slice from its sub-issue.

## Model routing

Agent files do not pin models. The harness or external routing selects the model for each role.
An external router, such as the KG Factory runner, sends its choice in the `models` kickoff field.

- When your kickoff prompt has `models`, find the role that you start. Set `kickoff.model` to its model.
- When `models` is absent or does not name the role, do not set `kickoff.model`.
- Copy the `models` line into each kickoff prompt that you write.
- Never choose or change a model yourself.

The coach can put `modelTier` (`fast`, `standard`, or `frontier`) on a slice in the plan.
The tier states how hard the slice is. The router turns the tier into a model.

## Plugin path

Scripts live in the playbook plugin directory. That directory holds `plugin.json` with
`"name": "playbook"`. The coach finds it and writes its absolute path in every kickoff prompt.
Write `<plugin>` for that path.

## Kickoff prompt

Every kickoff prompt has these fields, one per line:

```text
role: player | referee
plugin: <absolute path of the playbook plugin>
slice: <sub-issue number or URL>
kg_action_id: <KG action ID>         (optional, when repo uses .kg/)
adr: <ADR issue number or URL>        (referee only)
base: <slice base branch>
player_branch: <player branch>        (referee only)
player_gate_result: <absolute path>   (referee only)
player_reports: <absolute paths>      (referee only)
models: <role>=<model>, ...           (optional, set by an external router)
pr: <pull request number>             (review feedback only)
attempt: <n>
```

The player gets the sub-issue and base branch. The referee gets the ADR issue, the
sub-issue, player branch, and the same base branch. The referee also gets the player's gate
result and report paths. These paths point to the primary checkout's local report folder.
Gate runs use `base` so that the whole slice is the Blocking scope.

## Reviewer kickoff prompt

The referee creates `code-reviewer` and `test-reviewer` in parallel with `create_session`.
Set `kickoff.mode: "interactive"`, `coordinate_with_creator: true`, and `notify_on_idle: "always"`.
Follow "Model routing" for `kickoff.model`. Each reviewer prompt has these fields:

```text
role: code-reviewer | test-reviewer
plugin: <absolute path of the playbook plugin>
slice: <sub-issue number or URL>
adr: <ADR issue number or URL>        (code-reviewer only)
base: <slice base branch>
referee_branch: <referee branch>
attempt: <0-3>
```

## Enforcer kickoff prompt

The referee creates the enforcer with `create_session`. Set `kickoff.agent: "enforcer"`,
`kickoff.mode: "interactive"`, `coordinate_with_creator: true`, and `notify_on_idle: "always"`.
Follow "Model routing" for `kickoff.model`. Set `workspace_type: "worktree"` and set `base_branch` to the
referee branch. The enforcer prompt has these fields:

```text
role: enforcer
plugin: <absolute path of the playbook plugin>
slice: <sub-issue number or URL>
adr: <ADR issue number or URL>
base: <slice base branch>
referee_branch: <referee branch>
gate_result: <absolute path>
failing: <gate names and keys from the result file>
findings: <short review findings, or none>
attempt: <1-3>
```

## Messages

Start each message with its type on the first line. Then write `key: value` lines.

### GM_DONE (GM to coach)

Send it when the human says the ADRs are approved.

```text
GM_DONE
adrs: <ADR issue numbers or URLs>
```

### PLAYER_DONE (player to coach)

```text
PLAYER_DONE
slice: #<n>
branch: <branch>
worktree: <path>
gates: pass | fail | unavailable
self_repair_passes: <0-2>
gate_result: <absolute result path>
reports: <absolute report paths>
unavailable: <tool names or none>
```

### REFEREE_DONE (referee to coach)

```text
REFEREE_DONE
slice: #<n>
branch: <referee branch that holds the PR>
pr: <pull request URL>
verdict: GO
attempts_used: <0-3>
flags: <changed thresholds or toolchain files, or none>
merged: <yes, or no (<reason>)>
unavailable: <tool names or none>
```

The referee sends `REFEREE_DONE` only when its final verdict is `GO`. A `NO-GO` that
the enforcer cannot fix ends in `ESCALATION`. `attempts_used` counts enforcer passes.
The PR body holds the reason for each gate.
On `GO` with no Flags, the referee merges the PR and sends `merged: yes`.
With Flags, or when the merge fails, the referee leaves the PR open and sends `merged: no (<reason>)`.

### CODE_REVIEW_DONE (code-reviewer to referee)

```text
CODE_REVIEW_DONE
slice: #<n>
branch: <referee branch>
attempt: <0-3>
findings: <one short line per finding with file and line, or none>
```

### TEST_REVIEW_DONE (test-reviewer to referee)

```text
TEST_REVIEW_DONE
slice: #<n>
branch: <referee branch>
attempt: <0-3>
findings: <one short line per finding with file and line, or none>
```

### ENFORCER_DONE (enforcer to referee)

Send it when the fixes are committed. The enforcer does not run the gates.

```text
ENFORCER_DONE
slice: #<n>
branch: <enforcer branch>
attempt: <1-3>
fixed: <gate names and keys fixed>
not_fixed: <keys not fixed, or none>
tests: pass | fail
```

### ESCALATION (referee to coach)

Send it when the verdict is still NO-GO after 3 enforcer passes.

```text
ESCALATION
slice: #<n>
branch: <branch>
verdict: NO-GO
attempts_used: 3
failing: <gate names and keys from the result file>
reason: <one sentence>
```

### BLOCKED (any role to coach)

Send it when the brief is missing a fact or the work cannot continue.

```text
BLOCKED
slice: #<n>
question: <one sentence>
```

### GATE_UNAVAILABLE (any role to coach and the human)

Send it at the moment a gate is `unavailable`. The referee also sends it with `tool: manual test`
when it cannot run the program.

```text
GATE_UNAVAILABLE
slice: #<n>
tool: <name>
reason: <one sentence>
```

## Coach actions

| Message | Coach action |
|---|---|
| GM_DONE | Read the named ADR issues. Plan the slices. Label each planned ADR `playbook-planned`. |
| PLAYER_DONE | Start the referee for that slice. |
| REFEREE_DONE | Give the human the GO verdict. With `merged: yes`, tell the human the PR is merged. With `merged: no`, tell the human the PR is ready for review and give the reason. Start dependent slices. |
| ESCALATION | Tell the human. Give the NO-GO verdict and the failing keys. Ask for a decision. |
| BLOCKED | Answer from the ADR and specs, or ask the human. Edit the sub-issue if the brief was wrong. |
| GATE_UNAVAILABLE | Tell the human at once. Continue. |
