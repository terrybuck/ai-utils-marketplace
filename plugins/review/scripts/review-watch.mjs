#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ensureLabels, fetchPrLabelSet, parseFlags } from "./lib/cli.mjs";

export const PRECISION_THRESHOLD = 0.7;

const LABEL_TO_ROLE = {
  "review:role-spec": "spec-reviewer",
  "review:role-security": "security-reviewer",
  "review:role-test": "test-reviewer",
};

export function extractQueuedRoles(labelNames = []) {
  const roles = labelNames.map((l) => LABEL_TO_ROLE[l]).filter(Boolean);
  return roles.length > 0 ? roles : ["spec-reviewer", "security-reviewer", "test-reviewer"];
}

export function selectPendingReviews(prs = []) {
  const pending = [];
  for (const pr of prs) {
    const names = (pr.labels || []).map((l) => (typeof l === "string" ? l : l.name));
    if (!names.includes("review:needed")) continue;
    if (names.includes("review:in-progress")) continue;
    pending.push({
      number: pr.number,
      title: pr.title,
      url: pr.url,
      headRefName: pr.headRefName,
      roles: extractQueuedRoles(names),
      retryAttempted: names.includes("retry:attempted"),
    });
  }
  return pending;
}

export function pollPendingPrs({ repo, limit = 20, exec = execFileSync } = {}) {
  const args = [
    "pr",
    "list",
    "--state",
    "open",
    "--label",
    "review:needed",
    "--limit",
    String(limit),
    "--json",
    "number,title,url,headRefName,labels",
  ];
  if (repo) args.push("--repo", repo);
  const raw = exec("gh", args, { encoding: "utf8" });
  const prs = JSON.parse(raw || "[]");
  return selectPendingReviews(prs);
}

export function claimPr({ pr, repo, exec = execFileSync }) {
  const repoArgs = repo ? ["--repo", repo] : [];
  ensureLabels(["review:in-progress"], repoArgs, exec);
  exec("gh", ["pr", "edit", String(pr), "--add-label", "review:in-progress", ...repoArgs], { stdio: "ignore" });
  return { claimed: Number(pr), label: "review:in-progress" };
}

export function releasePr({ pr, repo, exec = execFileSync }) {
  const repoArgs = repo ? ["--repo", repo] : [];
  exec("gh", ["pr", "edit", String(pr), "--remove-label", "review:in-progress", ...repoArgs], { stdio: "ignore" });
  return { released: Number(pr), label: "review:needed" };
}

export function completePr({ pr, verdict, repo, retryAttempted = false, exec = execFileSync }) {
  const repoArgs = repo ? ["--repo", repo] : [];
  const finalLabel = verdict === "pass" ? "review:pass" : "review:changes-requested";
  const removeLabel = verdict === "pass" ? "review:changes-requested" : "review:pass";
  const toAdd = retryAttempted ? [finalLabel, "retry:attempted"] : [finalLabel];
  ensureLabels(toAdd, repoArgs, exec);

  const existing = fetchPrLabelSet(pr, repoArgs, exec);
  const toRemove = ["review:needed", "review:in-progress", removeLabel].filter((l) => existing.has(l));
  const args = ["pr", "edit", String(pr), ...repoArgs];
  for (const label of toAdd) args.push("--add-label", label);
  for (const label of toRemove) args.push("--remove-label", label);
  exec("gh", args, { stdio: "ignore" });
  return { completed: Number(pr), verdict, label: finalLabel };
}

export function recordMetrics({ metricsPath, entry }) {
  const data = existsSync(metricsPath) ? JSON.parse(readFileSync(metricsPath, "utf8")) : { runs: [] };
  data.runs.push({ recordedAt: new Date().toISOString(), ...entry });
  mkdirSync(dirname(metricsPath), { recursive: true });
  writeFileSync(metricsPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return evaluatePrecision(data.runs);
}

export function evaluatePrecision(runs = [], threshold = PRECISION_THRESHOLD) {
  const totals = {};
  for (const run of runs) {
    for (const [role, m] of Object.entries(run.roles || {})) {
      if (!totals[role]) totals[role] = { raw: 0, verified: 0, posted: 0, fixedOrOutdated: 0 };
      totals[role].raw += Number(m.raw || 0);
      totals[role].verified += Number(m.verified || 0);
      totals[role].posted += Number(m.posted || 0);
      totals[role].fixedOrOutdated += Number(m.fixedOrOutdated || 0);
    }
  }

  const summary = {};
  const needsTightening = [];
  for (const [role, t] of Object.entries(totals)) {
    const filterPassRate = t.raw > 0 ? Number((t.verified / t.raw).toFixed(3)) : 1;
    const fixOutdatedRate = t.posted > 0 ? Number((t.fixedOrOutdated / t.posted).toFixed(3)) : 1;
    const belowThreshold = filterPassRate < threshold || fixOutdatedRate < threshold;
    if (belowThreshold) needsTightening.push(role);
    summary[role] = { ...t, filterPassRate, fixOutdatedRate, belowThreshold };
  }
  return { prCount: runs.length, threshold, roles: summary, needsTightening };
}

export function runCli(argv, deps = {}) {
  const flags = parseFlags(argv);
  const exec = deps.exec ?? execFileSync;
  const repo = typeof flags.repo === "string" ? flags.repo : undefined;

  if (flags.claim) {
    return { exitCode: 0, output: claimPr({ pr: flags.claim, repo, exec }) };
  }
  if (flags.release) {
    return { exitCode: 0, output: releasePr({ pr: flags.release, repo, exec }) };
  }
  if (flags.complete) {
    const verdict = flags.verdict === "pass" ? "pass" : "changes-requested";
    return {
      exitCode: 0,
      output: completePr({ pr: flags.complete, verdict, repo, retryAttempted: Boolean(flags["retry-attempted"]), exec }),
    };
  }
  if (flags["record-metrics"]) {
    const metricsPath = typeof flags["metrics-file"] === "string"
      ? flags["metrics-file"]
      : join(process.cwd(), ".review", "metrics.json");
    const entry = JSON.parse(String(flags["record-metrics"]));
    return { exitCode: 0, output: recordMetrics({ metricsPath, entry }) };
  }

  const pending = pollPendingPrs({ repo, limit: Number(flags.limit || 20), exec });
  const exitCode = flags["fail-if-pending"] && pending.length > 0 ? 1 : 0;
  return { exitCode, output: { count: pending.length, pending } };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const res = runCli(process.argv.slice(2));
  console.log(JSON.stringify(res.output));
  process.exit(res.exitCode);
}
