#!/usr/bin/env node
// Deterministic post-merge / CI KG librarian with optional Jev sidecar diff triage.
// Keeps Artifact nodes and gate statuses synced without LLM spend, and optionally
// queries the Jev sidecar to flag stale Decisions, Constraints, or Findings.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

import { isAllowedProtocol } from "./lib/env.mjs";

function defaultRun(bin, args, cwd) {
  const res = spawnSync(bin, args, { cwd, encoding: "utf8", shell: false });
  return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

export function artifactIdForPath(filePath) {
  const slug = filePath
    .replaceAll("\\", "/")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  const hash = createHash("sha256").update(filePath.replaceAll("\\", "/")).digest("hex").slice(0, 8);
  return `art:${slug || "file"}-${hash}`;
}

export function extractChangedFiles({ base = "HEAD~1", head = "HEAD", cwd = process.cwd(), run = defaultRun }) {
  const out = run("git", ["diff", "--name-only", `${base}..${head}`], cwd);
  if (out.status !== 0) return [];
  return out.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll("\\", "/"))
    .filter((file) => file && !file.startsWith(".kg/") && !file.startsWith("node_modules/"));
}

export function syncArtifactsDeterministic({
  files,
  gateStatus,
  gateSummary = "Post-merge CI gate sync",
  actor = process.env.KG_ACTOR || "agent:kg-librarian",
  cwd = process.cwd(),
  run = defaultRun,
}) {
  const synced = [];
  const errors = [];
  for (const file of files) {
    const id = artifactIdForPath(file);
    const upsert = run(
      "kg",
      ["upsert-artifact", "-a", actor, id, "--path", file, "-k", "file", "-r", "Automated post-merge librarian sync"],
      cwd,
    );
    if (upsert.status !== 0) {
      errors.push({ file, op: "upsert-artifact", error: (upsert.stderr || upsert.stdout).trim() });
      continue;
    }
    if (gateStatus && ["pass", "fail"].includes(gateStatus)) {
      const gate = run(
        "kg",
        [
          "set-gate",
          "-a",
          actor,
          id,
          gateStatus,
          `--summary=${gateSummary.replaceAll('"', "'")}`,
          "-r",
          "Automated post-merge gate sync",
        ],
        cwd,
      );
      if (gate.status !== 0) {
        errors.push({ file, op: "set-gate", error: (gate.stderr || gate.stdout).trim() });
      }
    }
    synced.push({ id, path: file, gateStatus: gateStatus ?? null });
  }
  return { synced, errors };
}

export async function triageDiffWithJev({
  files,
  graph,
  jevUrl = process.env.KG_JEV_SIDECAR_URL || "http://127.0.0.1:8788",
  fetchFn = globalThis.fetch,
}) {
  if (!files || files.length === 0) {
    return { mode: "skipped", impacted_node_ids: [], confidence: "high" };
  }
  if (!isAllowedProtocol(jevUrl)) {
    return { mode: "deterministic_fallback", impacted_node_ids: [], reason: "disallowed sidecar URL" };
  }
  const url = `${jevUrl.replace(/\/$/, "")}/retrieve`;
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        graph,
        query: `Decisions, constraints, or findings potentially impacted by changes to: ${files.slice(0, 20).join(", ")}`,
        max_nodes: 10,
      }),
      redirect: "manual",
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) {
      return {
        mode: "deterministic_fallback",
        impacted_node_ids: [],
        reason: `Jev sidecar HTTP ${response.status}`,
      };
    }
    const payload = await response.json();
    const ids = Array.isArray(payload.node_ids)
      ? payload.node_ids
      : Array.isArray(payload.nodes)
        ? payload.nodes.map((n) => n.id).filter(Boolean)
        : [];
    return {
      mode: "jev_sidecar",
      impacted_node_ids: ids,
      confidence: payload.confidence ?? "medium",
    };
  } catch (err) {
    return {
      mode: "deterministic_fallback",
      impacted_node_ids: [],
      reason: err?.message ?? "Jev sidecar unreachable",
    };
  }
}

export async function runLibrarian({
  base = "HEAD~1",
  head = "HEAD",
  gateStatus,
  gateSummary,
  graph,
  jevUrl,
  actor,
  cwd = process.cwd(),
  run = defaultRun,
  fetchFn = globalThis.fetch,
}) {
  const files = extractChangedFiles({ base, head, cwd, run });
  const sync = syncArtifactsDeterministic({ files, gateStatus, gateSummary, actor, cwd, run });
  const triage = await triageDiffWithJev({ files, graph, jevUrl, fetchFn });
  return {
    base,
    head,
    changedFiles: files,
    syncedCount: sync.synced.length,
    errors: sync.errors,
    triage,
  };
}

export function parseCliArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    flags[arg.slice(2)] = next && !next.startsWith("--") ? argv[++i] : true;
  }
  return flags;
}

function asString(value, fallback) {
  return typeof value === "string" ? value : fallback;
}

export async function runCli(argv, run = runLibrarian) {
  const flags = parseCliArgs(argv);
  return run({
    base: asString(flags.base, "HEAD~1"),
    head: asString(flags.head, "HEAD"),
    gateStatus: asString(flags["gate-status"], undefined),
    gateSummary: asString(flags["gate-summary"], undefined),
    graph: asString(flags.graph, undefined),
    jevUrl: asString(flags["jev-url"], undefined),
  });
}

async function main() {
  console.log(JSON.stringify(await runCli(process.argv.slice(2))));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err?.message ?? String(err));
    process.exit(1);
  });
}
