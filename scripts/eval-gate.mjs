#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runEvalSuite } from "./lib/eval-skill.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function discoverEvalSuites(evalsDir) {
  if (!existsSync(evalsDir)) return [];
  const suites = [];
  for (const entry of readdirSync(evalsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = join(evalsDir, entry.name, "cases.json");
    if (existsSync(candidate)) suites.push(candidate);
  }
  return suites.sort();
}

export function runAllEvalGates({ repoRoot = REPO_ROOT, evalsDir = join(repoRoot, "evals"), mode = "trigger" } = {}) {
  const suitePaths = discoverEvalSuites(evalsDir);
  const reports = suitePaths.map((suitePath) => {
    const suite = JSON.parse(readFileSync(suitePath, "utf8"));
    return runEvalSuite({ suite, repoRoot, mode });
  });
  const allPassed = reports.length > 0 && reports.every((r) => r.status === "pass");
  return {
    status: allPassed ? "pass" : "fail",
    suiteCount: reports.length,
    reports,
  };
}

function auditBullets(reports, key) {
  return reports.flatMap((r) => {
    const messages = r.audit?.[key] ?? [];
    return messages.map((message) => `- \`${r.suite}\`: ${message}`);
  });
}

export function formatGateMarkdown(result) {
  const lines = [
    `## AI Eval Gate: ${result.status.toUpperCase()}`,
    "",
    "| Suite | Status | Triggers | Precision / Recall | Variant Flips | Audit | Power (MDE) |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];
  for (const r of result.reports) {
    const m = r.triggerMetrics;
    const flips = r.triggers.reduce((sum, t) => sum + (t.variantFlips ?? 0), 0);
    const auditLabel = r.audit?.passed ? "PASS" : `FAIL (${r.audit?.errors?.length ?? 0})`;
    const mde = r.audit?.power ? `${Math.round(r.audit.power.mdeApprox * 100)}pp` : "n/a";
    lines.push(
      `| ${r.suite} | ${r.status.toUpperCase()} | ${m.passed}/${m.total} | ${m.precision} / ${m.recall} | ${flips} | ${auditLabel} | ${mde} |`,
    );
  }
  const warnings = auditBullets(result.reports, "warnings");
  if (warnings.length > 0) {
    lines.push("", "**Advisory Warnings**", ...warnings);
  }
  const errors = auditBullets(result.reports, "errors");
  if (errors.length > 0) {
    lines.push("", "**Blocking Audit Errors**", ...errors);
  }
  return `${lines.join("\n")}\n`;
}

export function parseGateArgs(argv) {
  const args = { format: "text", mode: "trigger" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--format" && argv[i + 1]) args.format = argv[++i];
    else if (argv[i] === "--mode" && argv[i + 1]) args.mode = argv[++i];
  }
  return args;
}

function main() {
  const args = parseGateArgs(process.argv.slice(2));
  const result = runAllEvalGates({ repoRoot: REPO_ROOT, mode: args.mode });
  if (args.format === "json") {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (args.format === "markdown") {
    process.stdout.write(formatGateMarkdown(result));
  } else {
    process.stdout.write(formatGateMarkdown(result));
  }
  process.exit(result.status === "pass" ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
