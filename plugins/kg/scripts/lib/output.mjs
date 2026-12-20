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
  if (harness === "antigravity") {
    if (event === "Stop") {
      const reason = blockReason || systemMessage || context;
      return reason ? JSON.stringify({ decision: "continue", reason }) : null;
    }
    if (event === "SessionStart" || event === "PreInvocation") {
      const msg = context || systemMessage;
      return msg ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: msg } }] }) : null;
    }
    // Antigravity PostToolUse only accepts overwriteResult; nudges are queued for PreInvocation.
    return null;
  }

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
 * Detect whether the incoming stdin payload came from Claude Code, Copilot CLI, or Antigravity.
 */
export function detectHarness(payload = {}) {
  if (payload.conversationId || payload.workspacePaths || payload.artifactDirectoryPath) return "antigravity";
  if (payload.sessionId && !payload.session_id) return "copilot";
  if (payload.hookEventName && !payload.hook_event_name) return "copilot";
  return "claude";
}

/**
 * Normalize event names across Claude Code (PascalCase), Copilot CLI (camelCase), and Antigravity.
 */
export function normalizeEventName(raw) {
  const s = String(raw || "").trim();
  const map = {
    sessionstart: "SessionStart",
    preinvocation: "PreInvocation",
    posttooluse: "PostToolUse",
    stop: "Stop",
    agentstop: "Stop",
    userpromptsubmit: "UserPromptSubmit",
    userpromptsubmitted: "UserPromptSubmit",
    sessionend: "Stop",
  };
  return map[s.toLowerCase()] || s;
}
