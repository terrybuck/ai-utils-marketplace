import assert from "node:assert/strict";
import test from "node:test";
import {
  detectHarness,
  formatHookOutput,
  normalizeEventName,
} from "../scripts/lib/output.mjs";

test("formatHookOutput returns null when both context and systemMessage are empty", () => {
  assert.equal(formatHookOutput({ event: "SessionStart" }), null);
  assert.equal(formatHookOutput({ event: "Stop" }), null);
});

test("formatHookOutput formats Claude Code SessionStart, PostToolUse, Stop, and unknown events", () => {
  const start = JSON.parse(
    formatHookOutput({ event: "SessionStart", context: "brief", systemMessage: "note", harness: "claude" }),
  );
  assert.deepEqual(start, {
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "brief" },
    systemMessage: "note",
  });

  const post = JSON.parse(
    formatHookOutput({ event: "PostToolUse", context: "nudge", harness: "claude" }),
  );
  assert.deepEqual(post, {
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "nudge" },
  });

  const stopMsg = JSON.parse(
    formatHookOutput({ event: "Stop", systemMessage: "soft reminder", harness: "claude" }),
  );
  assert.deepEqual(stopMsg, { systemMessage: "soft reminder" });

  const stopCtx = JSON.parse(
    formatHookOutput({ event: "Stop", context: "fallback context", harness: "claude" }),
  );
  assert.deepEqual(stopCtx, { systemMessage: "fallback context" });

  assert.equal(formatHookOutput({ event: "Custom", context: "plain", harness: "claude" }), "plain");
  assert.equal(formatHookOutput({ event: "Custom", systemMessage: "sys", harness: "claude" }), "sys");
});

test("formatHookOutput formats Copilot CLI JSON output", () => {
  const both = JSON.parse(
    formatHookOutput({ event: "SessionStart", context: "ctx", systemMessage: "msg", harness: "copilot" }),
  );
  assert.deepEqual(both, { additionalContext: "ctx", systemMessage: "msg" });

  const onlyCtx = JSON.parse(
    formatHookOutput({ event: "SessionStart", context: "ctx", harness: "copilot" }),
  );
  assert.deepEqual(onlyCtx, { additionalContext: "ctx" });
});

test("detectHarness distinguishes Copilot camelCase from Claude Code snake_case", () => {
  assert.equal(detectHarness({ sessionId: "1" }), "copilot");
  assert.equal(detectHarness({ hookEventName: "sessionStart" }), "copilot");
  assert.equal(detectHarness({ session_id: "1", sessionId: "1" }), "claude");
  assert.equal(detectHarness({ hook_event_name: "SessionStart", hookEventName: "sessionStart" }), "claude");
  assert.equal(detectHarness({}), "claude");
});

test("normalizeEventName maps camelCase and preserves unknown events", () => {
  assert.equal(normalizeEventName("sessionStart"), "SessionStart");
  assert.equal(normalizeEventName("  postToolUse "), "PostToolUse");
  assert.equal(normalizeEventName("stop"), "Stop");
  assert.equal(normalizeEventName("sessionEnd"), "Stop");
  assert.equal(normalizeEventName("CustomEvent"), "CustomEvent");
  assert.equal(normalizeEventName(""), "");
});

test("formatHookOutput shapes Antigravity output as injectSteps, a continue decision, or nothing", () => {
  const step = (text) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
  for (const event of ["SessionStart", "PreInvocation"]) {
    const out = JSON.parse(formatHookOutput({ event, context: "ctx", systemMessage: "msg", harness: "antigravity" }));
    assert.deepEqual(out, step("ctx"));
  }
  assert.deepEqual(
    JSON.parse(formatHookOutput({ event: "Stop", systemMessage: "remind", harness: "antigravity" })),
    { decision: "continue", reason: "remind" },
  );
  assert.equal(formatHookOutput({ event: "PostToolUse", context: "x", harness: "antigravity" }), null);
});

test("detectHarness recognizes Antigravity payload fields and normalizeEventName maps PreInvocation", () => {
  assert.equal(detectHarness({ conversationId: "c" }), "antigravity");
  assert.equal(detectHarness({ workspacePaths: ["/w"] }), "antigravity");
  assert.equal(detectHarness({ artifactDirectoryPath: "/a" }), "antigravity");
  assert.equal(normalizeEventName("preInvocation"), "PreInvocation");
  assert.equal(normalizeEventName("PreInvocation"), "PreInvocation");
});
