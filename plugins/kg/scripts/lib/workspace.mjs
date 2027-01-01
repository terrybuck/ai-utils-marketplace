import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const PROJECT_MARKERS = [
  ".git",
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "Makefile",
  "CMakeLists.txt",
  "README.md",
];

/**
 * Walk upward from startDir looking for `.kg/config.json` or `.kgignore`.
 */
export function findKgWorkspace(startDir) {
  let dir = resolve(startDir || process.cwd());
  while (true) {
    const ignorePath = join(dir, ".kgignore");
    if (existsSync(ignorePath)) {
      return { root: dir, ignored: true, kgDir: null, config: null };
    }
    const kgDir = join(dir, ".kg");
    const configPath = join(kgDir, "config.json");
    if (existsSync(configPath)) {
      const config = safeReadJson(configPath);
      return { root: dir, ignored: false, kgDir, config };
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { root: resolve(startDir || process.cwd()), ignored: false, kgDir: null, config: null };
}

// Two repositories can claim one graph after a rename; the one with more events holds the current history.
function keepFullestPerGraph(workspaces) {
  const byGraph = new Map();
  for (const workspace of workspaces) {
    const { graph, url = "" } = workspace.config || {};
    const key = graph ? `${url} ${graph}` : workspace.root;
    byGraph.set(key, [...(byGraph.get(key) || []), { workspace, count: readLastKgEvent(workspace.kgDir)?.count || 0 }]);
  }
  return [...byGraph.values()].map((claims) => {
    const [kept, ...others] = claims.sort((a, b) => b.count - a.count);
    return { ...kept.workspace, sameGraphAs: others.map(({ workspace }) => basename(workspace.root)) };
  });
}

/**
 * Find KG workspaces one level below dir, for sessions that start in a folder holding several repositories.
 * Repositories left out because another one holds the same graph are named in its `sameGraphAs`.
 */
export function findChildKgWorkspaces(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const workspaces = entries
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => join(resolve(dir), entry.name))
    .filter((root) => existsSync(join(root, ".kg", "config.json")))
    .map((root) => findKgWorkspace(root))
    .filter((workspace) => !workspace.ignored);
  return keepFullestPerGraph(workspaces).sort((a, b) => a.root.localeCompare(b.root));
}

/**
 * Check whether a directory looks like a real project (excluding $HOME and tmpdir).
 */
export function detectProjectMarkers(dir) {
  const resolved = resolve(dir);
  if (resolved === resolve(homedir()) || resolved === resolve(tmpdir())) {
    return [];
  }
  const found = [];
  for (const marker of PROJECT_MARKERS) {
    if (existsSync(join(resolved, marker))) found.push(marker);
  }
  return found;
}

/**
 * Sanitize a directory name into a valid KG graph identifier ([a-zA-Z0-9_-], 1..64 chars).
 */
export function suggestGraphName(dir) {
  const raw = basename(resolve(dir))
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 64);
  return raw || "project";
}

/**
 * Read the last valid JSON event line from `.kg/events.jsonl` to inspect seq and timestamp.
 */
export function readLastKgEvent(kgDir) {
  if (!kgDir) return null;
  const eventsPath = join(kgDir, "events.jsonl");
  if (!existsSync(eventsPath)) return null;
  try {
    const content = readFileSync(eventsPath, "utf8").trim();
    if (!content) return null;
    const lines = content.split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) return null;

    let last = null;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        last = JSON.parse(lines[i]);
        break;
      } catch {
        continue;
      }
    }
    if (!last || typeof last !== "object") return null;

    return {
      seq: last.seq ?? lines.length,
      ts: last.ts || null,
      op: last.op || null,
      actor: last.actor || null,
      count: lines.length,
      mtimeMs: statSync(eventsPath).mtimeMs,
    };
  } catch {
    return null;
  }
}

function filterByLabel(nodes, label) {
  const matched = [];
  for (const n of nodes) {
    if (n.label === label || (Array.isArray(n.labels) && n.labels.includes(label))) {
      matched.push(n);
    }
  }
  return matched;
}

/**
 * Build a compact read-only summary from `.kg/snapshot.json` when the KG server is offline.
 */
export function summarizeOfflineSnapshot(kgDir, graphName = "unknown") {
  if (!kgDir) return null;
  const snapPath = join(kgDir, "snapshot.json");
  if (!existsSync(snapPath)) return null;
  const snap = safeReadJson(snapPath);
  if (!snap || typeof snap !== "object") return null;

  const nodes = Array.isArray(snap.nodes) ? snap.nodes : [];
  const edges = Array.isArray(snap.edges) ? snap.edges : [];

  const actions = filterByLabel(nodes, "Action");
  const decisions = filterByLabel(nodes, "Decision");
  const findings = filterByLabel(nodes, "Finding");

  const inProgress = actions.filter((a) => (a.props?.status || a.status) === "in_progress");
  const openActions = actions.filter((a) => (a.props?.status || a.status) === "open" && (a.props?.kind || a.kind) !== "workstream");
  const pendingDecisions = decisions.filter((d) => (d.props?.status || d.status) === "proposed");
  const blockingFindings = findings.filter(
    (f) => (f.props?.blocking ?? f.blocking) === true && (f.props?.status || f.status) !== "resolved",
  );

  const lines = [
    `[KG offline snapshot: ${graphName}] ${nodes.length} nodes, ${edges.length} edges (read-only; server unreachable)`,
  ];

  if (inProgress.length > 0) {
    lines.push("In progress:");
    for (const a of inProgress.slice(0, 5)) {
      const p = a.props || a;
      lines.push(`  - ${p.id}: ${p.title}`);
    }
  }
  if (openActions.length > 0) {
    lines.push("Open actions:");
    for (const a of openActions.slice(0, 5)) {
      const p = a.props || a;
      lines.push(`  - ${p.id}: ${p.title}`);
    }
  }
  if (blockingFindings.length > 0) {
    lines.push("Blocking findings:");
    for (const f of blockingFindings.slice(0, 5)) {
      const p = f.props || f;
      lines.push(`  - ${p.id}: ${p.title}`);
    }
  }
  if (pendingDecisions.length > 0) {
    lines.push(`Pending ADRs: ${pendingDecisions.map((d) => (d.props || d).id).slice(0, 5).join(", ")}`);
  }

  return lines.join("\n");
}

function safeReadJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}
