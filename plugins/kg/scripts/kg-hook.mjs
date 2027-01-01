#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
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
  buildNudgeMessage,
  canNudge,
  computeMetrics,
  decideNudge,
  detectPromptSignal,
  detectToolSignals,
  markNudged,
  parseNudgeConfig,
  recordSignals,
  syncKgBaseline,
} from "./lib/nudge.mjs";
import {
  detectProjectMarkers,
  findChildKgWorkspaces,
  findKgWorkspace,
  readLastKgEvent,
  suggestGraphName,
  summarizeOfflineSnapshot,
} from "./lib/workspace.mjs";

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

function pullKgBriefSection({ workspace, conn, kgBin, suggestedGraph, env, sync = true, timeoutMs = 5000 }) {
  const graphName = workspace.config?.graph || suggestedGraph;
  if (conn.reachable && conn.trusted && kgBin) {
    if (sync) runKg(kgBin, ["sync"], { cwd: workspace.root, url: conn.url, env, timeoutMs: 4000 });
    const brief = runKg(kgBin, ["brief", "--summary"], {
      cwd: workspace.root,
      url: conn.url,
      env,
      timeoutMs,
    });
    if (brief.ok && brief.stdout) {
      return `[KG ${conn.mode}: ${graphName} @ ${conn.url}]\n${brief.stdout}`;
    }
  }
  const offline = summarizeOfflineSnapshot(workspace.kgDir, graphName);
  return offline || `[KG offline: ${graphName}] Server unreachable at ${conn.url} and no .kg/snapshot.json found.`;
}

const ACTOR_BY_HARNESS = {
  antigravity: "agent:antigravity",
  copilot: "agent:copilot",
  claude: "agent:claude",
};

async function findOrBootstrapKg(conns, env) {
  const existing = findKgBinary(env);
  if (existing) return existing;
  const source = conns.find((conn) => conn.reachable && conn.trusted);
  return source ? bootstrapKgBinary({ url: source.url, env }) : null;
}

async function connectKg({ configUrls, harness, env }) {
  const conns = await Promise.all(configUrls.map((configUrl) => resolveConnection({ configUrl, env })));
  const kgBin = await findOrBootstrapKg(conns, env);
  if (conns.some((conn) => conn.trusted)) {
    const urls = new Set(conns.map((conn) => conn.url));
    exportSessionEnv({
      envFile: env.CLAUDE_ENV_FILE,
      // KG_URL overrides every repository's own server, so export it only when they all use the same one.
      url: urls.size === 1 ? conns[0].url : null,
      kgBin,
      actor: ACTOR_BY_HARNESS[harness] || "agent:claude",
    });
  }
  return { conns, kgBin };
}

// The SessionStart hook is killed at 25 s, so live calls end early enough to still print the snapshots.
const MULTI_REPO_DEADLINE_MS = 20_000;
const LIVE_BRIEF_TIMEOUT_MS = 5_000;
const MIN_LIVE_BRIEF_MS = 1_000;
// Claude Code moves hook output over 10,000 characters out of the context.
const MULTI_REPO_TOTAL_CHARS = 8_000;
const CLIP_NOTE = "\n  ... run `kg brief --summary` here for the rest";

function clipSection(text, maxChars) {
  return text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - CLIP_NOTE.length))}${CLIP_NOTE}` : text;
}

// Without a sync, the server can lack the graph or trail the committed events, and would then brief too little.
function isServerBehind(conn, workspace) {
  const graphs = conn.health?.graphs;
  if (!conn.reachable || !Array.isArray(graphs)) return false;
  const serverSeq = graphs.find((g) => g?.graph === workspace.config?.graph)?.db_last_seq || 0;
  return serverSeq < (readLastKgEvent(workspace.kgDir)?.seq || 0);
}

function briefChildWorkspace({ workspace, conn, kgBin, env, remainingMs }) {
  const behind = isServerBehind(conn, workspace);
  const live = !behind && remainingMs >= MIN_LIVE_BRIEF_MS;
  const brief = pullKgBriefSection({
    workspace,
    conn: live ? conn : { ...conn, reachable: false },
    kgBin,
    suggestedGraph: suggestGraphName(workspace.root),
    env,
    // A sync rewrites .kg/ files, and most of these repositories are not the one the session will work on.
    sync: false,
    timeoutMs: Math.min(LIVE_BRIEF_TIMEOUT_MS, remainingMs),
  });
  const lines = [`## ${basename(workspace.root)}/`];
  if (workspace.sameGraphAs.length > 0) lines.push(`Also the graph of: ${workspace.sameGraphAs.join(", ")} (fewer events, not shown)`);
  if (behind) lines.push(`The server at ${conn.url} is behind this repository's .kg/ folder. Run \`kg sync\` here before you use it.`);
  return [...lines, brief].join("\n");
}

// One malformed config must not stop the briefs of the other repositories.
function configUrlOf({ config }) {
  return typeof config?.url === "string" ? config.url : null;
}

async function briefChildWorkspaces({ workspaces, harness, env, startedMs }) {
  const configUrls = [...new Set(workspaces.map(configUrlOf))];
  const { conns, kgBin } = await connectKg({ configUrls, harness, env });
  const maxChars = Math.floor(MULTI_REPO_TOTAL_CHARS / workspaces.length);
  const sections = workspaces.map((workspace) => {
    const conn = conns[configUrls.indexOf(configUrlOf(workspace))];
    const remainingMs = MULTI_REPO_DEADLINE_MS - (Date.now() - startedMs);
    return clipSection(briefChildWorkspace({ workspace, conn, kgBin, env, remainingMs }), maxChars);
  });
  return [
    `Knowledge Graphs in this folder: ${workspaces.length}. Run \`kg\` inside the repository you work on.`,
    ...sections,
  ].join("\n\n");
}

// One state file serves every child repository, so event counts are kept per .kg folder.
function startMultiRepoState({ sessionId, root, workspaces, env }) {
  const nowMs = Date.now();
  const childEventCounts = Object.fromEntries(
    workspaces.map(({ kgDir }) => [kgDir, readLastKgEvent(kgDir)?.count || 0]),
  );
  writeSessionState(
    sessionId,
    root,
    {
      ...keepThrottle(readSessionState(sessionId, root, env)),
      startedAtMs: nowMs,
      baselineMs: nowMs,
      childEventCounts,
      stopNudged: false,
    },
    env,
  );
}

// Resume and compaction must not reset the nudge budget.
function keepThrottle({ nudgeCount, lastNudgeMs, sig }) {
  return nudgeCount == null ? {} : { nudgeCount, lastNudgeMs, sig };
}

async function handleSessionStart({ cwd, sessionId, harness, env }) {
  const startedMs = Date.now();
  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored) return null;

  if (!workspace.kgDir && detectProjectMarkers(workspace.root).length === 0) {
    const workspaces = findChildKgWorkspaces(workspace.root);
    if (workspaces.length > 0) {
      const context = await briefChildWorkspaces({ workspaces, harness, env, startedMs });
      startMultiRepoState({ sessionId, root: workspace.root, workspaces, env });
      return formatHookOutput({ event: "SessionStart", context, harness });
    }
  }

  const { conns: [conn], kgBin } = await connectKg({ configUrls: [workspace.config?.url], harness, env });

  const lastEvent = readLastKgEvent(workspace.kgDir);
  const previous = readSessionState(sessionId, workspace.root, env);
  const startMetrics = workspace.kgDir
    ? computeMetrics(workspace.root, lastEvent, parseNudgeConfig(env))
    : { files: 0, commits: 0 };
  writeSessionState(
    sessionId,
    workspace.root,
    {
      ...keepThrottle(previous),
      startedAtMs: Date.now(),
      initialEventMtimeMs: lastEvent?.mtimeMs || 0,
      initialEventCount: lastEvent?.count || 0,
      baselineMs: Date.now(),
      filesBase: startMetrics.files,
      commitsBase: startMetrics.commits,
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
      "KG workflow: Check `kg context <id>` before coding. Mark `in_progress` at start. " +
        "Record blockers with `kg finding` and ADRs with `kg propose-decision`. Mark `done` with `--evidence`.",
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
  const initialCount = state.childEventCounts?.[kgDir] ?? state.initialEventCount;
  if (initialCount != null && lastEvent.count > initialCount) return true;
  if (state.initialEventMtimeMs && lastEvent.mtimeMs > state.initialEventMtimeMs) return true;
  if (state.startedAtMs && lastEvent.mtimeMs >= state.startedAtMs) return true;
  return false;
}

const SHELL_TOOLS = ["bash", "shell", "powershell", "run_command", "terminal"];
const METRICS_INTERVAL_MS = 60_000;

async function evaluateNudge({ workspace, state, sessionId, env, nowMs, force, atStop = false }) {
  const config = parseNudgeConfig(env);
  if (!canNudge(state, nowMs, config)) return { state, nudge: null };

  const due = force || nowMs - (state.lastMetricsMs || 0) >= METRICS_INTERVAL_MS;
  if (!due) return { state, nudge: null };

  const lastEvent = readLastKgEvent(workspace.kgDir);
  const metrics = computeMetrics(workspace.root, lastEvent, config);
  let next = syncKgBaseline({ ...state, lastMetricsMs: nowMs }, lastEvent, metrics, nowMs);
  if (next.filesBase == null) next = { ...next, filesBase: metrics.files, commitsBase: metrics.commits };

  const decision = await decideNudge({ state: next, metrics, nowMs, config, env, atStop });
  if (!decision.due) {
    writeSessionState(sessionId, workspace.root, next, env);
    return { state: next, nudge: null };
  }
  const nudge = buildNudgeMessage(decision);
  next = markNudged(next, nowMs, metrics);
  writeSessionState(sessionId, workspace.root, next, env);
  return { state: next, nudge };
}

function handleUserPromptSubmit({ cwd, payload, sessionId, env }) {
  if (!detectPromptSignal(payload.prompt)) return null;
  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored || !workspace.kgDir) return null;
  const state = readSessionState(sessionId, workspace.root, env);
  writeSessionState(sessionId, workspace.root, recordSignals(state, ["direction"], Date.now()), env);
  return null;
}

// Antigravity cannot inject context after a tool call, so nudges wait in session state for the next PreInvocation.
function handlePreInvocation({ cwd, payload, sessionId, harness, env }) {
  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored || !workspace.kgDir) return null;

  let state = readSessionState(sessionId, workspace.root, env);
  let stateChanged = false;

  if (payload.invocationNum === 0 && typeof payload.lastUserInput === "string") {
    const signals = [];
    if (detectPromptSignal(payload.lastUserInput)) signals.push("direction");
    if (/\/grill-me\b|domain-modeling/i.test(payload.lastUserInput)) signals.push("grilling");
    if (signals.length > 0) {
      state = recordSignals(state, signals, Date.now());
      stateChanged = true;
    }
  }

  const { pendingNudge: pending = null, ...rest } = state;
  if (pending) {
    state = rest;
    stateChanged = true;
  }

  if (stateChanged) writeSessionState(sessionId, workspace.root, state, env);
  if (!pending) return null;
  return formatHookOutput({ event: "PreInvocation", context: pending, harness });
}

async function handlePostToolUse({ cwd, payload, sessionId, harness, env }) {
  const toolName = String(payload.tool_name || payload.toolName || payload.toolCall?.name || "").toLowerCase();
  const toolInput = payload.tool_input || payload.toolArgs || payload.toolCall?.args || {};

  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored || !workspace.kgDir) return null;

  const nowMs = Date.now();
  const signals = detectToolSignals(toolName, toolInput);
  let state = readSessionState(sessionId, workspace.root, env);
  if (signals.length > 0) {
    state = recordSignals(state, signals, nowMs);
    writeSessionState(sessionId, workspace.root, state, env);
  }

  const sections = [];
  if (SHELL_TOOLS.includes(toolName) && signals.includes("commit") && !wasKgUpdatedInSession(workspace.kgDir, state)) {
    sections.push(
      "KG reminder: You committed or opened a PR without updating the Knowledge Graph. " +
        "Update the graph with `kg` and commit `.kg/` when scope, findings, or decisions change.",
    );
  }

  const { nudge } = await evaluateNudge({
    workspace,
    state,
    sessionId,
    env,
    nowMs,
    force: signals.includes("adr"),
  });
  if (nudge) sections.push(nudge);

  if (sections.length === 0) return null;
  const message = sections.join("\n\n");
  if (harness === "antigravity") {
    const latest = readSessionState(sessionId, workspace.root, env);
    const pendingNudge = latest.pendingNudge ? `${latest.pendingNudge}\n\n${message}` : message;
    writeSessionState(sessionId, workspace.root, { ...latest, pendingNudge }, env);
    return null;
  }
  return formatHookOutput({ event: "PostToolUse", context: message, harness });
}

async function handleStop({ cwd, payload, sessionId, harness, env }) {
  if (payload?.stop_hook_active || payload?.stopHookActive || payload?.continuationActive) return null;
  if (harness === "antigravity" && payload?.terminationReason && payload.terminationReason !== "NO_TOOL_CALL") {
    return null;
  }

  const workspace = findKgWorkspace(cwd);
  if (workspace.ignored || !workspace.kgDir) return null;

  let state = readSessionState(sessionId, workspace.root, env);
  const { nudge } = await evaluateNudge({ workspace, state, sessionId, env, nowMs: Date.now(), force: true, atStop: true });
  if (nudge) return formatHookOutput({ event: "Stop", blockReason: nudge, harness });

  state = readSessionState(sessionId, workspace.root, env);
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
      `KG reminder: ${files.length} file${files.length === 1 ? "" : "s"} changed (${sample}${more}) ` +
      `without a Knowledge Graph update. Record progress, findings, or evidence with \`kg\`.`,
    harness,
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const payload = await readStdinJson();
  const harness = detectHarness(payload);
  const event = normalizeEventName(args.event || payload.hook_event_name || payload.hookEventName || payload.event);
  const cwd =
    payload.cwd ||
    (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd();
  const sessionId = payload.session_id || payload.sessionId || payload.conversationId || "";

  let output = null;
  if (event === "SessionStart") {
    output = await handleSessionStart({ cwd, sessionId, harness, env: process.env });
  } else if (event === "PreInvocation") {
    output = handlePreInvocation({ cwd, payload, sessionId, harness, env: process.env });
  } else if (event === "UserPromptSubmit") {
    output = handleUserPromptSubmit({ cwd, payload, sessionId, env: process.env });
  } else if (event === "PostToolUse") {
    output = await handlePostToolUse({ cwd, payload, sessionId, harness, env: process.env });
  } else if (event === "Stop") {
    output = await handleStop({ cwd, payload, sessionId, harness, env: process.env });
  }

  if (output) {
    process.stdout.write(`${output}\n`);
  }
}

main().catch(() => {
  // Soft-fail: hooks must never break an agent session
  process.exit(0);
});
