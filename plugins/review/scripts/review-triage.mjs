#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ensureLabels, fetchPrLabelSet, formatTriageMarkdown, parseFlags, planLabels } from "./lib/cli.mjs";
import { classifyGateWithJev, routeFilesWithJev } from "./lib/jev.mjs";
import { classifyDeterministic, DEFAULT_RULES, loadRules, parseRulesJson } from "./lib/rules.mjs";

function gitDiffFiles(baseRef, headRef, exec = execFileSync) {
  const raw = exec("git", ["diff", "--name-only", `${baseRef}...${headRef}`], { encoding: "utf8" });
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function gitChangedLines(baseRef, headRef, exec = execFileSync) {
  const raw = exec("git", ["diff", "--numstat", `${baseRef}...${headRef}`], { encoding: "utf8" });
  let total = 0;
  for (const line of raw.split(/\r?\n/)) {
    const [added, deleted] = line.split("\t");
    const a = Number(added);
    const d = Number(deleted);
    if (Number.isFinite(a)) total += a;
    if (Number.isFinite(d)) total += d;
  }
  return total;
}

export function loadTrustedRules({ baseRef, repoRoot, exec = execFileSync }) {
  if (baseRef) {
    try {
      const raw = exec("git", ["show", `${baseRef}:.review/rules.json`], { encoding: "utf8" });
      if (raw && raw.trim()) return parseRulesJson(raw);
    } catch {
      return { ...DEFAULT_RULES };
    }
  }
  return loadRules(repoRoot);
}

export async function runTriage({
  files = [],
  changedLines = 0,
  prTitle = "",
  repoRoot = process.cwd(),
  rulesOverlay,
  modeOverride,
  env = process.env,
  fetchImpl = fetch,
}) {
  const loaded = rulesOverlay ?? loadRules(repoRoot);
  const rules = modeOverride === "route" || modeOverride === "gate" ? { ...loaded, mode: modeOverride } : loaded;
  const det = classifyDeterministic({ files, changedLines, rules });

  let action = det.action;
  let roles = det.roles;
  let reason = det.reason;
  let source = "deterministic";
  let focusManifest = det.focusManifest;

  if (rules.mode === "route" && !det.decided) {
    const routed = await routeFilesWithJev({ files: det.allFiles, prTitle, rules, env, fetchImpl });
    source = routed.source;
    focusManifest = routed.focusManifest;
    roles = ["spec-reviewer", "security-reviewer", "test-reviewer"];
    action = "review";
  } else if (rules.mode === "gate" && !det.decided) {
    const gated = await classifyGateWithJev({
      files: det.allFiles,
      changedLines,
      prTitle,
      skipConfidenceThreshold: rules.skipConfidenceThreshold,
      env,
      fetchImpl,
    });
    source = gated.source;
    action = gated.action;
    roles = gated.roles;
    reason = gated.reason;
  }

  const labelPlan = planLabels({ action, roles });
  const result = {
    mode: rules.mode,
    advisory: rules.advisory,
    action,
    source,
    reason,
    roles,
    allFiles: det.allFiles,
    focusManifest,
    invariants: rules.invariants,
    labels: labelPlan,
  };
  return { ...result, markdown: formatTriageMarkdown(result) };
}

export function applyPrLabels({ pr, repo, labels, exec = execFileSync }) {
  const repoArgs = repo ? ["--repo", repo] : [];
  ensureLabels(labels.add, repoArgs, exec);
  const existing = fetchPrLabelSet(pr, repoArgs, exec);
  const toRemove = (labels.remove || []).filter((l) => existing.has(l));
  const args = ["pr", "edit", String(pr), ...repoArgs];
  for (const label of labels.add || []) args.push("--add-label", label);
  for (const label of toRemove) args.push("--remove-label", label);
  if (args.length > 3 + repoArgs.length) {
    exec("gh", args, { stdio: "ignore" });
  }
}

export async function runCli(argv, deps = {}) {
  const flags = parseFlags(argv);
  const env = deps.env ?? process.env;
  const exec = deps.exec ?? execFileSync;
  const baseRef = typeof flags.base === "string" ? flags.base : "origin/main";
  const headRef = typeof flags.head === "string" ? flags.head : "HEAD";
  const usingFilesFlag = typeof flags.files === "string";
  const files = usingFilesFlag
    ? flags.files.split(",").map((s) => s.trim()).filter(Boolean)
    : gitDiffFiles(baseRef, headRef, exec);
  const changedLines = flags["changed-lines"] != null
    ? Number(flags["changed-lines"]) || 0
    : usingFilesFlag
      ? 0
      : gitChangedLines(baseRef, headRef, exec);

  const repoRoot = typeof flags.cwd === "string" ? flags.cwd : process.cwd();
  const rulesOverlay = usingFilesFlag ? loadRules(repoRoot) : loadTrustedRules({ baseRef, repoRoot, exec });
  const prTitle = typeof flags["pr-title"] === "string" ? flags["pr-title"] : String(env.PR_TITLE || "");

  const result = await runTriage({
    files,
    changedLines,
    prTitle,
    repoRoot,
    rulesOverlay,
    modeOverride: typeof flags.mode === "string" ? flags.mode : undefined,
    env,
    fetchImpl: deps.fetchImpl ?? fetch,
  });

  if (flags["apply-labels"] && flags.pr) {
    applyPrLabels({
      pr: flags.pr,
      repo: typeof flags.repo === "string" ? flags.repo : undefined,
      labels: result.labels,
      exec,
    });
  }

  const summaryPath = typeof flags["summary-file"] === "string"
    ? flags["summary-file"]
    : env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    appendFileSync(summaryPath, result.markdown, "utf8");
  }

  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runCli(process.argv.slice(2))
    .then((res) => console.log(JSON.stringify(res)))
    .catch((err) => {
      console.error(err?.message ?? String(err));
      process.exit(1);
    });
}
