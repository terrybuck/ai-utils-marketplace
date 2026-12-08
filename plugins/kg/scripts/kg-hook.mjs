#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bootstrapKgBinary,
  exportSessionEnv,
  findKgBinary,
  resolveConnection,
  runKg,
} from "./lib/env.mjs";
import {
  assessIngestionState,
  detectGitDrift,
  hasCodeChangesOutsideKg,
} from "./lib/drift.mjs";
import {
  detectHarness,
  formatHookOutput,
  normalizeEventName,
} from "./lib/output.mjs";
import {
  detectProjectMarkers,
  findKgWorkspace,
  readLastKgEvent,
  suggestGraphName,
  summarizeOfflineSnapshot,
} from "./lib/workspace.mjs";

const COMMIT_OR_PR_RE = /\b(git\s+(commit|merge)\b|gh\s+pr\s+(create|merge)\b)/;

function parseArgs(argv) {
  let event = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--event" && argv[i + 1]) {
      event = argv[i + 1];
      i += 1;
    }
  }
  return { event };
}

async function readStdinJson() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getStatePath(sessionId, env = process.env) {
  const safeId = String(sessionId || "default").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const baseDir = env.CLAUDE_PLUGIN_DATA || env.COPILOT_PLUGIN_DATA || env.PLUGIN_DATA || tmpdir();
  return join(baseDir, `kg-hook-state-${safeId}.json`);
}

function readSessionState(sessionId, env = process.env) {
  const p = getStatePath(sessionId, env);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

function writeSessionState(sessionId, state, env = process.env) {
  const p = getStatePath(sessionId, env);
  try {
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, JSON.stringify(state), "utf8");
  } catch {
    // Non-fatal
  }
}

function parseRemoteGraphNames(rawOutput) {
  if (!rawOutput) return [];
  try {
    const parsed = JSON.parse(rawOutput);
    if (Array.isArray(parsed)) {
      return parsed.map((g) => (typeof g === "string" ? g : g?.name || g?.graph)).filter(Boolean);
    }
    if (Array.isArray(parsed?.graphs)) {
      return parsed.graphs.map((g) => (typeof g === "string" ? g : g?.name || g?.graph)).filter(Boolean);
    }
  } catch {
    // Fallback: line-oriented text
    return rawOutput
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((w) => w && /^[a-zA-Z0-9_-]+$/.test(w));
  }
  return [];
}

async function handleSessionStart({ cwd, sessionId, harness, env }) {
  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored) return null;

  const conn = await resolveConnection({ configUrl: workspace.config?.url, env });
  let kgBin = findKgBinary(env);
  if (!kgBin && conn.reachable) {
    kgBin = await bootstrapKgBinary({ url: conn.url, env });
  }

  exportSessionEnv({
    envFile: env.CLAUDE_ENV_FILE,
    url: conn.url,
    kgBin,
    actor: harness === "copilot" ? "agent:copilot" : "agent:claude",
  });

  const lastEvent = readLastKgEvent(workspace.kgDir);
  writeSessionState(
    sessionId,
    {
      startedAtMs: Date.now(),
      initialEventMtimeMs: lastEvent?.mtimeMs || 0,
      initialEventCount: lastEvent?.count || 0,
      stopNudged: false,
    },
    env,
  );

  const suggestedGraph = suggestGraphName(workspace.root);
  const projectMarkers = workspace.kgDir ? [] : detectProjectMarkers(workspace.root);

  let remoteGraphs = [];
  if (!workspace.kgDir && projectMarkers.length > 0 && conn.reachable && kgBin) {
    const res = runKg(kgBin, ["graphs"], { cwd: workspace.root, url: conn.url, env, timeoutMs: 4000 });
    if (res.ok) remoteGraphs = parseRemoteGraphNames(res.stdout);
  }

  const commitThreshold = Number(env.KG_DRIFT_COMMITS) || 5;
  const staleDaysThreshold = Number(env.KG_DRIFT_DAYS) || 7;
  const drift = workspace.kgDir
    ? detectGitDrift({
        cwd: workspace.root,
        lastEventTs: lastEvent?.ts || null,
        commitThreshold,
        staleDaysThreshold,
      })
    : null;

  const assessment = assessIngestionState({
    workspace,
    lastEvent,
    projectMarkers,
    remoteGraphs,
    suggestedGraph,
    drift,
  });

  const sections = [];

  if (workspace.kgDir) {
    const graphName = workspace.config?.graph || suggestedGraph;
    if (conn.reachable && kgBin) {
      // Best-effort sync before pulling brief
      runKg(kgBin, ["sync"], { cwd: workspace.root, url: conn.url, env, timeoutMs: 5000 });
      const brief = runKg(kgBin, ["brief", "--summary"], {
        cwd: workspace.root,
        url: conn.url,
        env,
        timeoutMs: 6000,
      });
      if (brief.ok && brief.stdout) {
        sections.push(`[KG ${conn.mode}: ${graphName} @ ${conn.url}]\n${brief.stdout}`);
      } else {
        const offline = summarizeOfflineSnapshot(workspace.kgDir, graphName);
        if (offline) sections.push(offline);
      }
    } else {
      const offline = summarizeOfflineSnapshot(workspace.kgDir, graphName);
      if (offline) {
        sections.push(offline);
      } else {
        sections.push(`[KG offline: ${graphName}] Server unreachable at ${conn.url} and no .kg/snapshot.json found.`);
      }
    }
  }

  if (assessment.message) {
    sections.push(assessment.message);
  }

  if (workspace.kgDir) {
    sections.push(
      "KG workflow: check `kg context <id>` before coding; mark `in_progress` when starting; " +
        "record blockers/root causes with `kg finding` and trade-offs with `kg propose-decision`; " +
        "mark `done` with `--evidence` when verified.",
    );
  }

  if (sections.length === 0) return null;
  return formatHookOutput({
    event: "SessionStart",
    context: sections.join("\n\n"),
    harness,
  });
}

function wasKgUpdatedInSession(kgDir, state) {
  const lastEvent = readLastKgEvent(kgDir);
  if (!lastEvent) return false;
  const countIncreased = state.initialEventCount != null && lastEvent.count > state.initialEventCount;
  const mtimeIncreased = Boolean(state.initialEventMtimeMs && lastEvent.mtimeMs > state.initialEventMtimeMs);
  return countIncreased || mtimeIncreased;
}

function handlePostToolUse({ cwd, payload, sessionId, harness, env }) {
  const toolName = String(payload.tool_name || payload.toolName || "").toLowerCase();
  if (toolName && !["bash", "shell", "run_command", "terminal"].includes(toolName)) {
    return null;
  }

  const toolInput = payload.tool_input || payload.toolArgs || {};
  const cmd = typeof toolInput === "string" ? toolInput : String(toolInput.command || toolInput.cmd || "");
  if (!COMMIT_OR_PR_RE.test(cmd)) return null;

  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored || !workspace.kgDir) return null;

  const state = readSessionState(sessionId, env);
  if (wasKgUpdatedInSession(workspace.kgDir, state)) return null;

  return formatHookOutput({
    event: "PostToolUse",
    context:
      "KG reminder: You just committed or opened a PR without updating the Knowledge Graph in this session. " +
      "If this completed an action, resolved a finding, or changed architecture, update it with `kg` and commit `.kg/`.",
    harness,
  });
}

function handleStop({ cwd, sessionId, harness, env }) {
  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored || !workspace.kgDir) return null;

  const state = readSessionState(sessionId, env);
  if (state.stopNudged) return null;

  const { hasChanges, files } = hasCodeChangesOutsideKg(workspace.root);
  if (!hasChanges) return null;

  if (wasKgUpdatedInSession(workspace.kgDir, state)) return null;

  writeSessionState(sessionId, { ...state, stopNudged: true }, env);

  const sample = files.slice(0, 5).join(", ");
  const more = files.length > 5 ? ` (+${files.length - 5} more)` : "";
  return formatHookOutput({
    event: "Stop",
    systemMessage:
      `KG reminder: ${files.length} file${files.length === 1 ? "" : "s"} modified (${sample}${more}) ` +
      `without a Knowledge Graph update in this session. Consider recording progress, findings, or evidence with \`kg\`.`,
    harness,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const payload = await readStdinJson();
  const harness = detectHarness(payload);
  const event = normalizeEventName(args.event || payload.hook_event_name || payload.hookEventName || payload.event);
  const cwd = payload.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const sessionId = payload.session_id || payload.sessionId || "default";

  let output = null;
  if (event === "SessionStart") {
    output = await handleSessionStart({ cwd, sessionId, harness, env: process.env });
  } else if (event === "PostToolUse") {
    output = handlePostToolUse({ cwd, payload, sessionId, harness, env: process.env });
  } else if (event === "Stop") {
    output = handleStop({ cwd, sessionId, harness, env: process.env });
  }

  if (output) {
    process.stdout.write(`${output}\n`);
  }
}

main().catch(() => {
  // Soft-fail: hooks must never break an agent session
  process.exit(0);
});
