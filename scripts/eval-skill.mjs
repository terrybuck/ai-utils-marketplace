#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runEvalSuite } from "./lib/eval-skill.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function parseCliArgs(argv) {
  const args = { suitePath: "", mode: "all", trials: 3, baseline: false, runnerCmd: "", format: "text" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--mode" && argv[i + 1]) args.mode = argv[++i];
    else if (a === "--trials" && argv[i + 1]) args.trials = Math.max(1, Number(argv[++i]) || 3);
    else if (a === "--baseline") args.baseline = true;
    else if (a === "--runner-cmd" && argv[i + 1]) args.runnerCmd = argv[++i];
    else if (a === "--format" && argv[i + 1]) args.format = argv[++i];
    else if (!a.startsWith("-") && !args.suitePath) args.suitePath = a;
  }
  return args;
}

export function formatSummary(report) {
  const lines = [`Eval suite: ${report.suite} [${report.status.toUpperCase()}]`];
  if (report.triggers.length > 0) {
    const m = report.triggerMetrics;
    lines.push(
      `Triggers: ${m.passed}/${m.total} passed (precision=${m.precision}, recall=${m.recall}, F1=${m.f1}, TP=${m.tp} FP=${m.fp} TN=${m.tn} FN=${m.fn})`,
    );
    for (const t of report.triggers.filter((r) => !r.passed)) {
      lines.push(`  FAIL ${t.id}: ${t.failures.join("; ")}`);
    }
  }
  if (report.agents.length > 0) {
    lines.push("Agent evals:");
    for (const a of report.agents) {
      if (a.skipped) {
        lines.push(`  SKIP ${a.id}: ${a.reason}`);
        continue;
      }
      const m = a.withSkill.metrics;
      const ci = m.wilsonCI ? ` 95%CI=[${m.wilsonCI.lower},${m.wilsonCI.upper}]` : "";
      let row = `  ${m.allPassed ? "PASS" : "FAIL"} ${a.id}: ${m.passed}/${m.trials} (pass@k=${m.passAtK}, pass^k=${m.passPowK}${ci})`;
      if (a.delta) {
        row += ` | delta vs baseline: pass^k ${a.delta.passPowKDelta >= 0 ? "+" : ""}${a.delta.passPowKDelta}`;
        if (a.delta.pairedTest) row += ` (McNemar p=${a.delta.pairedTest.pValue})`;
      }
      lines.push(row);
    }
  }
  if (report.audit && !report.audit.passed) {
    lines.push("Audit errors:");
    for (const err of report.audit.errors) lines.push(`  FAIL ${err}`);
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.suitePath) {
    console.error("Usage: eval-skill.mjs <suite.json> [--mode trigger|agent|all] [--trials N] [--baseline] [--runner-cmd <cmd>] [--format text|json]");
    process.exit(2);
  }
  const suite = JSON.parse(readFileSync(resolve(process.cwd(), args.suitePath), "utf8"));
  const report = runEvalSuite({
    suite,
    repoRoot: REPO_ROOT,
    mode: args.mode,
    trials: args.trials,
    baseline: args.baseline,
    runnerCmd: args.runnerCmd,
  });
  process.stdout.write(args.format === "json" ? `${JSON.stringify(report, null, 2)}\n` : formatSummary(report));
  process.exit(report.status === "pass" ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
