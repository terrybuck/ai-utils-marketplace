import { execFileSync } from "node:child_process";

const HIGH_SIGNAL_PATTERNS = [
  /^README(\..+)?$/i,
  /^(AGENTS|CLAUDE|CONTEXT)\.md$/i,
  /^docs\//i,
  /^plan(s|ning)?\//i,
  /(^|\/)adr(s)?\//i,
  /adr[-_]\d+/i,
  /^package\.json$/,
  /^pyproject\.toml$/,
  /^Cargo\.toml$/,
  /^go\.mod$/,
  /^docker-compose(\..+)?\.ya?ml$/i,
  /^\.github\/workflows\//,
];

export function isHighSignalFile(relPath) {
  const normalized = String(relPath || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized || normalized.startsWith(".kg/")) return false;
  return HIGH_SIGNAL_PATTERNS.some((re) => re.test(normalized));
}

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function isGitRepo(cwd) {
  return runGit(["rev-parse", "--is-inside-work-tree"], cwd) === "true";
}

function getRepoPrefix(cwd) {
  const prefix = runGit(["rev-parse", "--show-prefix"], cwd);
  return prefix ? prefix.replace(/\\/g, "/") : "";
}

function stripPrefix(filePath, prefix) {
  const norm = String(filePath || "").replace(/\\/g, "/");
  if (!prefix) return norm;
  return norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
}

/**
 * Inspect git history since the last KG update to determine if the codebase
 * has drifted enough to warrant incremental ingestion.
 */
export function detectGitDrift({
  cwd,
  lastEventTs = null,
  nowMs = Date.now(),
  commitThreshold = 5,
  staleDaysThreshold = 7,
} = {}) {
  if (!isGitRepo(cwd)) {
    return { isGit: false, drifted: false, commitsSinceKg: 0, highSignalFiles: [], daysSinceKg: 0 };
  }

  let sinceIso = lastEventTs;
  let lastKgCommitHash = null;
  const lastKgLine = runGit(["log", "-1", "--format=%H %cI", "--", ".kg/events.jsonl"], cwd);
  if (lastKgLine) {
    const [hash, commitIso] = lastKgLine.split(/\s+/);
    lastKgCommitHash = hash || null;
    if (!sinceIso && commitIso) {
      sinceIso = commitIso;
    }
  }
  if (!sinceIso) {
    return { isGit: true, drifted: false, commitsSinceKg: 0, highSignalFiles: [], daysSinceKg: 0 };
  }

  const lastMs = Date.parse(sinceIso);
  const daysSinceKg = Number.isFinite(lastMs) ? Math.max(0, (nowMs - lastMs) / 86_400_000) : 0;
  // Offset by +1s so git's inclusive --since does not re-match a commit made at the exact lastEventTs second
  const querySinceIso = Number.isFinite(lastMs) ? new Date(lastMs + 1000).toISOString() : sinceIso;

  // Use --first-parent -m so merge commits surface changed files, and --relative for monorepo subdirs
  const logOut = runGit(
    [
      "-c",
      "core.quotePath=false",
      "log",
      "--first-parent",
      "-m",
      "--relative",
      `--since=${querySinceIso}`,
      "--name-only",
      "--pretty=format:COMMIT:%H",
      "--",
      ".",
      ":(exclude).kg",
    ],
    cwd,
  );
  if (!logOut) {
    return { isGit: true, drifted: false, commitsSinceKg: 0, highSignalFiles: [], daysSinceKg: Math.floor(daysSinceKg) };
  }

  const commits = new Set();
  const changedFiles = new Set();
  let currentCommit = null;

  for (const rawLine of logOut.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("COMMIT:")) {
      currentCommit = line.slice("COMMIT:".length);
      continue;
    }
    if (currentCommit && currentCommit === lastKgCommitHash) continue;
    if (line.startsWith(".kg/")) continue;
    if (currentCommit) commits.add(currentCommit);
    changedFiles.add(line);
  }

  const commitsSinceKg = commits.size;
  const highSignalFiles = [...changedFiles].filter(isHighSignalFile).sort();

  const drifted =
    highSignalFiles.length > 0 ||
    commitsSinceKg >= commitThreshold ||
    (commitsSinceKg >= 1 && daysSinceKg >= staleDaysThreshold);

  return {
    isGit: true,
    drifted,
    commitsSinceKg,
    highSignalFiles,
    daysSinceKg: Math.floor(daysSinceKg),
  };
}

/**
 * Check if the working tree under `cwd` has non-.kg code changes (unstaged or staged).
 * Uses NUL-delimited porcelain output to handle spaces, unicode, renames, and subdirectories.
 */
export function hasCodeChangesOutsideKg(cwd) {
  if (!isGitRepo(cwd)) return { hasChanges: false, files: [] };
  let raw = "";
  try {
    raw = execFileSync("git", ["-c", "core.quotePath=false", "status", "--porcelain", "-z", "--", "."], {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return { hasChanges: false, files: [] };
  }
  if (!raw) return { hasChanges: false, files: [] };

  const prefix = getRepoPrefix(cwd);
  const tokens = raw.split("\0");
  const files = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const rel = stripPrefix(entry.slice(3), prefix);
    // For renames/copies (R/C), the next NUL token is the original path; consume it.
    if (xy.includes("R") || xy.includes("C")) {
      i += 1;
    }
    if (rel && !rel.startsWith(".kg/") && rel !== ".kg") {
      files.push(rel);
    }
  }
  return { hasChanges: files.length > 0, files };
}

/**
 * Decide what ingestion state the workspace is currently in.
 */
export function assessIngestionState({
  workspace,
  lastEvent = null,
  projectMarkers = [],
  remoteGraphs = [],
  suggestedGraph = null,
  drift = null,
} = {}) {
  if (workspace?.ignored) {
    return { status: "ignored", message: null };
  }

  if (!workspace?.kgDir) {
    if (projectMarkers.length === 0) {
      return { status: "not_a_project", message: null };
    }
    if (suggestedGraph && remoteGraphs.includes(suggestedGraph)) {
      return {
        status: "unattached_remote_graph",
        message:
          `KG notice: Graph "${suggestedGraph}" already exists on the KG server, but .kg/ is not initialized in this checkout. ` +
          `Run \`kg init ${suggestedGraph} && kg sync\` to attach it.`,
      };
    }
    return {
      status: "uninitialized",
      message:
        `KG notice: This project (${suggestedGraph || "repo"}) has no Knowledge Graph (.kg/) yet. ` +
        `If starting real project work or onboarding this repo, offer to run the \`kg-ingest\` skill to bootstrap it. ` +
        `(Add an empty \`.kgignore\` file to opt out.)`,
    };
  }

  if (!lastEvent || lastEvent.count === 0) {
    const graphName = workspace.config?.graph || suggestedGraph || "project";
    return {
      status: "empty",
      message:
        `KG notice: Graph "${graphName}" is initialized in .kg/ but has no events yet (seq: 0). ` +
        `Use the \`kg-ingest\` skill to survey the repository and seed phases, constraints, actions, and artifacts.`,
    };
  }

  if (drift?.drifted) {
    const details = [];
    if (drift.commitsSinceKg > 0) {
      details.push(`${drift.commitsSinceKg} commit${drift.commitsSinceKg === 1 ? "" : "s"} since last KG update`);
    }
    if (drift.highSignalFiles.length > 0) {
      const sample = drift.highSignalFiles.slice(0, 8).join(", ");
      const more = drift.highSignalFiles.length > 8 ? ` (+${drift.highSignalFiles.length - 8} more)` : "";
      details.push(`high-signal changes: ${sample}${more}`);
    }
    return {
      status: "drifted",
      message:
        `KG drift detected (${details.join("; ")}). ` +
        `Consider incremental ingestion via the \`kg-ingest\` skill before or after your task so the graph reflects these changes.`,
    };
  }

  return { status: "synced", message: null };
}
