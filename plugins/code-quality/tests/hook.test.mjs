import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MAX_PR_LOC,
  SESSION_STEERING,
  evaluateHook,
  extractCommand,
  parseMaxPrLoc,
} from "../scripts/quality-hook.mjs";

test("SessionStart emits Claude Code hookSpecificOutput with steering", () => {
  const raw = evaluateHook({
    event: "SessionStart",
    payload: { session_id: "s1", hook_event_name: "SessionStart" },
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(parsed.hookSpecificOutput.additionalContext, SESSION_STEERING);
});

test("SessionStart emits Copilot CLI additionalContext format", () => {
  const raw = evaluateHook({
    event: "sessionStart",
    payload: { sessionId: "s1", hookEventName: "sessionStart" },
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.additionalContext, SESSION_STEERING);
  assert.equal(parsed.hookSpecificOutput, undefined);
});

test("PreToolUse ignores non-PR commands and PRs at or under the soft limit", () => {
  assert.equal(
    evaluateHook({
      event: "PreToolUse",
      payload: { tool_input: { command: "npm test" } },
      measure: () => ({ baseRef: "main", productionLoc: 500, excludedLoc: 0 }),
    }),
    null,
  );

  assert.equal(
    evaluateHook({
      event: "PreToolUse",
      payload: { tool_input: { command: "gh pr create --fill" } },
      measure: () => ({ baseRef: "main", productionLoc: 200, excludedLoc: 400 }),
    }),
    null,
  );
});

test("PreToolUse emits a soft non-blocking nudge when production LOC exceeds limit", () => {
  const raw = evaluateHook({
    event: "PreToolUse",
    payload: { tool_input: { command: "gh pr create --base feat/part-1 --fill" } },
    measure: (_cwd, base) => ({ baseRef: base, productionLoc: 245, excludedLoc: 120 }),
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(parsed.hookSpecificOutput.permissionDecision, undefined);
  assert.match(parsed.hookSpecificOutput.additionalContext, /245 production lines vs feat\/part-1/);
  assert.match(parsed.hookSpecificOutput.additionalContext, /120 test\/lockfile lines excluded/);
  assert.match(parsed.hookSpecificOutput.additionalContext, /soft ~200 LOC target/);
});

test("extractCommand handles Copilot JSON-encoded toolArgs and env overrides limit", () => {
  assert.equal(
    extractCommand({ toolArgs: JSON.stringify({ command: "gh pr create" }) }),
    "gh pr create",
  );
  assert.equal(parseMaxPrLoc({ CODE_QUALITY_MAX_PR_LOC: "150" }), 150);
  assert.equal(parseMaxPrLoc({ CODE_QUALITY_MAX_PR_LOC: "invalid" }), DEFAULT_MAX_PR_LOC);
});
