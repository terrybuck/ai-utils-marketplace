#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

function getStatePath(sessionId, cwd, env = process.env) {
  const rawId = String(sessionId || "").trim();
  const safeId = rawId
    ? rawId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64)
    : `cwd_${createHash("sha256").update(resolve(cwd || process.cwd())).digest("hex").slice(0, 12)}`;

  const pluginData = env.CLAUDE_PLUGIN_DATA || env.COPILOT_PLUGIN_DATA || env.PLUGIN_DATA;
  if (pluginData) {
    return join(pluginData, `kg-hook-state-${safeId}.json`);
  }
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  const userTmpDir = join(tmpdir(), `kg-hook-${uid}`);
  try {
    mkdirSync(userTmpDir, { recursive: true, mode: 0o700 });
  } catch {
    // Non-fatal
  }
  return join(userTmpDir, `state-${safeId}.json`);
}

function readSessionState(sessionId, cwd, env = process.env) {
  const p = getStatePath(sessionId, cwd, env);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

function writeSessionState(sessionId, cwd, state, env = process.env) {
  const p = getStatePath(sessionId, cwd, env);
  try {
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
    writeFileSync(p, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
  } catch {
    // Non-fatal
  }
}

function parseNonNegativeInt(raw, fallback) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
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
    return rawOutput
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((w) => w && /^[a-zA-Z0-9_-]+$/.test(w));
  }
  return [];
}

function pullKgBriefSection({ workspace, conn, kgBin, suggestedGraph, env }) {
  const graphName = workspace.config?.graph || suggestedGraph;
  if (conn.reachable && conn.trusted && kgBin) {
    runKg(kgBin, ["sync"], { cwd: workspace.root, url: conn.url, env, timeoutMs: 4000 });
    const brief = runKg(kgBin, ["brief", "--summary"], {
      cwd: workspace.root,
      url: conn.url,
      env,
      timeoutMs: 5000,
    });
    if (brief.ok && brief.stdout) {
      return `[KG ${conn.mode}: ${graphName} @ ${conn.url}]\n${brief.stdout}`;
    }
  }
  const offline = summarizeOfflineSnapshot(workspace.kgDir, graphName);
  return offline || `[KG offline: ${graphName}] Server unreachable at ${conn.url} and no .kg/snapshot.json found.`;
}

async function handleSessionStart({ cwd, sessionId, harness, env }) {
  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored) return null;

  const conn = await resolveConnection({ configUrl: workspace.config?.url, env });
  let kgBin = findKgBinary(env);
  if (!kgBin && conn.reachable && conn.trusted) {
    kgBin = await bootstrapKgBinary({ url: conn.url, env });
  }

  if (conn.trusted) {
    exportSessionEnv({
      envFile: env.CLAUDE_ENV_FILE,
      url: conn.url,
      kgBin,
      actor: harness === "copilot" ? "agent:copilot" : "agent:claude",
    });
  }

  const lastEvent = readLastKgEvent(workspace.kgDir);
  writeSessionState(
    sessionId,
    workspace.root,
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
  if (!workspace.kgDir && projectMarkers.length > 0 && conn.reachable && conn.trusted && kgBin) {
    const res = runKg(kgBin, ["graphs"], { cwd: workspace.root, url: conn.url, env, timeoutMs: 4000 });
    if (res.ok) remoteGraphs = parseRemoteGraphNames(res.stdout);
  }

  const drift = workspace.kgDir
    ? detectGitDrift({
        cwd: workspace.root,
        lastEventTs: lastEvent?.ts || null,
        commitThreshold: parseNonNegativeInt(env.KG_DRIFT_COMMITS, 5),
        staleDaysThreshold: parseNonNegativeInt(env.KG_DRIFT_DAYS, 7),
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
    sections.push(pullKgBriefSection({ workspace, conn, kgBin, suggestedGraph, env }));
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
  if (state.initialEventCount != null && lastEvent.count > state.initialEventCount) return true;
  if (state.initialEventMtimeMs && lastEvent.mtimeMs > state.initialEventMtimeMs) return true;
  if (state.startedAtMs && lastEvent.mtimeMs >= state.startedAtMs) return true;
  return false;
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

  const state = readSessionState(sessionId, workspace.root, env);
  if (wasKgUpdatedInSession(workspace.kgDir, state)) return null;

  return formatHookOutput({
    event: "PostToolUse",
    context:
      "KG reminder: You just committed or opened a PR without updating the Knowledge Graph in this session. " +
      "If this completed an action, resolved a finding, or changed architecture, update it with `kg` and commit `.kg/`.",
    harness,
  });
}

function handleStop({ cwd, payload, sessionId, harness, env }) {
  if (payload?.stop_hook_active) return null;

  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored || !workspace.kgDir) return null;

  const state = readSessionState(sessionId, workspace.root, env);
  if (state.stopNudged) return null;

  const { hasChanges, files } = hasCodeChangesOutsideKg(workspace.root);
  if (!hasChanges) return null;

  if (wasKgUpdatedInSession(workspace.kgDir, state)) return null;

  writeSessionState(sessionId, workspace.root, { ...state, stopNudged: true }, env);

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
  const sessionId = payload.session_id || payload.sessionId || "";

  let output = null;
  if (event === "SessionStart") {
    output = await handleSessionStart({ cwd, sessionId, harness, env: process.env });
  } else if (event === "PostToolUse") {
    output = handlePostToolUse({ cwd, payload, sessionId, harness, env: process.env });
  } else if (event === "Stop") {
    output = handleStop({ cwd, payload, sessionId, harness, env: process.env });
  }

  if (output) {
    process.stdout.write(`${output}\n`);
  }
}

main().catch(() => {
  // Soft-fail: hooks must never break an agent session
  process.exit(0);
});
