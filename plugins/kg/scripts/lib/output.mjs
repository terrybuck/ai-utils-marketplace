/**
 * Format hook output cleanly for Claude Code or Copilot CLI.
 * Always produces exit-0 compatible output. A Stop block (`blockReason`) asks the agent for one more turn.
 */
export function formatHookOutput({
  event,
  context = null,
  systemMessage = null,
  blockReason = null,
  harness = "claude",
}) {
  if (blockReason && event === "Stop") {
    return JSON.stringify({ decision: "block", reason: blockReason });
  }
  if (!context && !systemMessage) return null;

  if (harness === "copilot") {
    // Copilot CLI reads plain text or JSON; keep a single compact object with additionalContext.
    const out = {};
    if (context) out.additionalContext = context;
    if (systemMessage) out.systemMessage = systemMessage;
    return JSON.stringify(out);
  }

  // Claude Code hookSpecificOutput schema
  if (event === "SessionStart" || event === "PostToolUse") {
    const out = {};
    if (context) {
      out.hookSpecificOutput = {
        hookEventName: event,
        additionalContext: context,
      };
    }
    if (systemMessage) out.systemMessage = systemMessage;
    return JSON.stringify(out);
  }

  if (event === "Stop") {
    if (systemMessage || context) {
      return JSON.stringify({ systemMessage: systemMessage || context });
    }
    return null;
  }

  return context || systemMessage;
}

/**
 * Detect whether the incoming stdin payload came from Claude Code or Copilot CLI.
 */
export function detectHarness(payload = {}) {
  if (payload.sessionId && !payload.session_id) return "copilot";
  if (payload.hookEventName && !payload.hook_event_name) return "copilot";
  return "claude";
}

/**
 * Normalize event names across Claude Code (PascalCase) and Copilot CLI (camelCase).
 */
export function normalizeEventName(raw) {
  const s = String(raw || "").trim();
  const map = {
    sessionstart: "SessionStart",
    posttooluse: "PostToolUse",
    stop: "Stop",
    agentstop: "Stop",
    userpromptsubmit: "UserPromptSubmit",
    userpromptsubmitted: "UserPromptSubmit",
    sessionend: "Stop",
  };
  return map[s.toLowerCase()] || s;
}
