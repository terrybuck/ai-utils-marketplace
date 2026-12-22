import { detectGitDrift, hasCodeChangesOutsideKg } from "./drift.mjs";
import { askJev } from "./jev.mjs";

export const COMMIT_OR_PR_RE = /\b(git\s+(commit|merge)\b|gh\s+pr\s+(create|merge)\b)/;

const GRILL_SKILL_RE = /grill|domain-modeling/i;
const ADR_PATH_RE = /(^|\/)adrs?\/|adr[-_]\d+/i;
const ADR_ISSUE_RE = /\bgh\s+issue\s+create\b/;
const DIRECTION_RE =
  /\b(change (of )?(direction|plan|course)|new (direction|approach|plan)|pivot(ing)?|scrap (that|this|it)|start over|rip out|abandon)\b/i;
const FILE_WRITE_TOOLS = new Set([
  "create",
  "edit",
  "write",
  "multiedit",
  "apply_patch",
  "str_replace_editor",
  "write_file",
  "edit_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
]);
const SHELL_TOOLS = new Set(["bash", "shell", "powershell", "run_command", "terminal"]);
const STRONG_REASONS = new Set(["grilling", "adr"]);

const REASON_TEXT = {
  grilling: "a grilling or domain-modeling session finished",
  adr: "an ADR was created",
  direction: "the direction may have changed",
  files: "many files changed",
  commits: "many commits landed",
  time: "a long time passed with code changes",
};

const HOW_TEXT = {
  decision: "Record the decision with `kg propose-decision` and link it to the affected action.",
  progress: "Record progress with `kg upsert-action` or `kg set-status` (add `--evidence` for done).",
  finding: "Record the finding with `kg finding <id> <target_id>`.",
  roadmap:
    "Open the interactive priority-timeline roadmap (via the kg-roadmap skill) so the user can place the new feature on the roadmap, then persist with `kg place`.",
};

export function parseNonNegativeInt(raw, fallback) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function parseThreshold(raw, fallback) {
  const n = Number(raw);
  return raw != null && String(raw).trim() !== "" && n > 0 && n <= 1 ? n : fallback;
}

export function parseNudgeConfig(env = process.env) {
  return {
    enabled: env.KG_NUDGE !== "0",
    cooldownMs: parseNonNegativeInt(env.KG_NUDGE_COOLDOWN_MIN, 10) * 60_000,
    ceilingMs: parseNonNegativeInt(env.KG_NUDGE_CEILING_MIN, 45) * 60_000,
    files: parseNonNegativeInt(env.KG_NUDGE_FILES, 5),
    commits: parseNonNegativeInt(env.KG_DRIFT_COMMITS, 5),
    max: parseNonNegativeInt(env.KG_NUDGE_MAX, 5),
    jevThreshold: parseThreshold(env.KG_JEV_THRESHOLD, 0.5),
  };
}

function toInputObject(toolInput) {
  if (toolInput && typeof toolInput === "object") return toolInput;
  if (typeof toolInput !== "string") return {};
  try {
    const parsed = JSON.parse(toolInput);
    return parsed && typeof parsed === "object" ? parsed : { text: toolInput };
  } catch {
    return { text: toolInput };
  }
}

function writtenPaths(input) {
  const paths = [input.path, input.Path, input.file_path, input.filePath, input.TargetFile, input.target_file].filter(
    (p) => typeof p === "string",
  );
  const patch = [input.text, input.input, input.patch].find((p) => typeof p === "string") || "";
  for (const m of patch.matchAll(/^\*\*\* (?:Add|Update) File:\s*(.+)$/gm)) paths.push(m[1].trim());
  return paths.map((p) => p.replace(/\\/g, "/"));
}

/**
 * Derive nudge signals (grilling, adr, commit) from a completed tool call.
 */
export function detectToolSignals(toolName, toolInput) {
  const name = String(toolName || "").toLowerCase();
  const input = toInputObject(toolInput);
  const signals = [];

  if (name === "skill" && GRILL_SKILL_RE.test(String(input.skill || input.name || ""))) {
    signals.push("grilling");
  }
  if (FILE_WRITE_TOOLS.has(name) && writtenPaths(input).some((p) => ADR_PATH_RE.test(p))) {
    signals.push("adr");
  }
  if (SHELL_TOOLS.has(name)) {
    const cmd = String(input.command || input.CommandLine || input.cmd || input.text || "");
    if (ADR_ISSUE_RE.test(cmd) && /\badr\b/i.test(cmd)) signals.push("adr");
    if (COMMIT_OR_PR_RE.test(cmd)) signals.push("commit");
  }
  return signals;
}

export function detectPromptSignal(prompt) {
  return typeof prompt === "string" && DIRECTION_RE.test(prompt);
}

export function recordSignals(state, names, nowMs) {
  if (names.length === 0) return state;
  const sig = { ...(state.sig || {}) };
  for (const n of names) sig[n] = nowMs;
  return { ...state, sig };
}

/**
 * Signals that can trigger a nudge by themselves. `commit` is context only.
 */
export function hasTriggerSignals(state) {
  const sig = state.sig || {};
  return Boolean(sig.grilling || sig.adr || sig.direction);
}

export function canNudge(state, nowMs, config) {
  if (!config.enabled) return false;
  if ((state.nudgeCount || 0) >= config.max) return false;
  return !(state.lastNudgeMs && nowMs - state.lastNudgeMs < config.cooldownMs);
}

export function computeMetrics(root, lastEvent, config) {
  const { files } = hasCodeChangesOutsideKg(root);
  const drift = detectGitDrift({
    cwd: root,
    lastEventTs: lastEvent?.ts || null,
    commitThreshold: config.commits,
  });
  return { files: files.length, commits: drift.commitsSinceKg, highSignal: drift.highSignalFiles.length };
}

/**
 * Reset baselines and drop signals older than the KG write when `.kg/events.jsonl` grew.
 */
export function syncKgBaseline(state, lastEvent, metrics, nowMs) {
  if (!lastEvent) return state;
  const known = state.kgCount ?? state.initialEventCount ?? 0;
  if (lastEvent.count <= known) return state;
  const sig = {};
  for (const [name, at] of Object.entries(state.sig || {})) {
    if (at > lastEvent.mtimeMs) sig[name] = at;
  }
  return { ...state, sig, kgCount: lastEvent.count, baselineMs: nowMs, filesBase: metrics.files, commitsBase: 0 };
}

export function collectReasons({ state, metrics, nowMs, config, atStop = false }) {
  const sig = state.sig || {};
  // Grilling is only counted at turn end, after the agent has finished the session.
  const reasons = ["grilling", "adr", "direction"].filter((r) => sig[r] && (r !== "grilling" || atStop));
  if (metrics.files - (state.filesBase || 0) >= config.files) reasons.push("files");
  if (metrics.commits - (state.commitsBase || 0) >= config.commits) reasons.push("commits");
  const since = Math.max(state.baselineMs || 0, state.lastNudgeMs || 0);
  if ((metrics.files > 0 || metrics.commits > 0) && since && nowMs - since >= config.ceilingMs) {
    reasons.push("time");
  }
  return reasons;
}

/**
 * Build the Jev state from counts and labels only. Never add prompt, code, or path text here.
 */
export function buildJevState({ reasons, state, metrics, nowMs }) {
  const since = Math.max(state.baselineMs || 0, state.lastNudgeMs || 0, state.startedAtMs || 0);
  return {
    situation: "A coding agent session in a repository with a Knowledge Graph for plans, ADRs, findings, and progress.",
    triggers: reasons,
    recent_signals: Object.keys(state.sig || {}),
    minutes_since_last_kg_update_or_nudge: since ? Math.round((nowMs - since) / 60_000) : 0,
    changed_files: metrics.files,
    commits_since_last_kg_update: metrics.commits,
    high_signal_files_changed: metrics.highSignal,
    nudges_already_sent: state.nudgeCount || 0,
  };
}

function defaultKind(reasons) {
  if (reasons.includes("adr")) return "decision";
  if (reasons.includes("grilling")) return "roadmap";
  return reasons.includes("direction") ? "decision" : "progress";
}

/**
 * Decide whether to nudge. Strong signals always nudge. Other triggers go to Jev when a key is set,
 * and nudge on their own when Jev is unavailable.
 */
export async function decideNudge({ state, metrics, nowMs, config, env = process.env, ask = askJev, atStop = false }) {
  const reasons = collectReasons({ state, metrics, nowMs, config, atStop });
  if (reasons.length === 0) return { due: false, reasons };
  if (reasons.some((r) => STRONG_REASONS.has(r))) {
    return { due: true, reasons, kind: defaultKind(reasons), source: "rules" };
  }
  const jev = await ask({ state: buildJevState({ reasons, state, metrics, nowMs }), env });
  // A direction phrase alone is too noisy to nudge without Jev confirming it.
  if (!jev && reasons.every((r) => r === "direction")) return { due: false, reasons, source: "rules" };
  if (!jev) return { due: true, reasons, kind: defaultKind(reasons), source: "rules" };
  if (jev.noul < config.jevThreshold) return { due: false, reasons, source: "jev" };
  const kind = HOW_TEXT[jev.kind] ? jev.kind : defaultKind(reasons);
  return { due: true, reasons, kind, source: "jev" };
}

export function markNudged(state, nowMs, metrics) {
  return {
    ...state,
    sig: {},
    lastNudgeMs: nowMs,
    nudgeCount: (state.nudgeCount || 0) + 1,
    filesBase: metrics.files,
    commitsBase: metrics.commits,
  };
}

export function buildNudgeMessage({ reasons, kind }) {
  const why = reasons.map((r) => REASON_TEXT[r]).join("; ");
  return `KG update needed (${why}). ${HOW_TEXT[kind]} Use the knowledge-graph-cli skill for syntax, then continue.`;
}
