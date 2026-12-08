/**
 * Format hook output cleanly for Claude Code or Copilot CLI.
 * Always produces exit-0 compatible output (soft nudges only, never hard-blocks).
 */
export function formatHookOutput({ event, context = null, systemMessage = null, harness = "claude" }) {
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
    // Soft nudge only: never emit decision: "block"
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
    sessionend: "Stop",
  };
  return map[s.toLowerCase()] || s;
}
