import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { discoverEvalSuites, formatGateMarkdown, runAllEvalGates } from "../eval-gate.mjs";
import { formatSummary, parseCliArgs } from "../eval-skill.mjs";
import {
  compareBaseline,
  computeReliability,
  computeTriggerMetrics,
  gradeAgentTrial,
  runEvalSuite,
} from "../lib/eval-skill.mjs";
import { auditEvalSuite, pairedExactMcNemar, powerCheck, wilsonInterval } from "../lib/eval-stats.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const EVAL_CLI = resolve(REPO_ROOT, "scripts/eval-skill.mjs");
const EVAL_GATE_CLI = resolve(REPO_ROOT, "scripts/eval-gate.mjs");
const SUITE_PATH = resolve(REPO_ROOT, "evals/code-quality/cases.json");

test("computeReliability computes passRate, pass@k, pass^k, and avgTurns", () => {
  const mixed = computeReliability(
    [
      { passed: true, durationMs: 100, turns: 2 },
      { passed: true, durationMs: 200, turns: 4 },
      { passed: false, durationMs: 300, turns: 6 },
    ],
    3,
  );
  assert.equal(mixed.trials, 3);
  assert.equal(mixed.passed, 2);
  assert.equal(mixed.passRate, 0.667);
  assert.equal(mixed.passAtK, 1);
  assert.equal(mixed.passPowK, 0.296);
  assert.equal(mixed.allPassed, false);
  assert.equal(mixed.avgDurationMs, 200);
  assert.equal(mixed.avgTurns, 4);

  const perfect = computeReliability([{ passed: true }, { passed: true }, { passed: true }], 3);
  assert.equal(perfect.passAtK, 1);
  assert.equal(perfect.passPowK, 1);
  assert.equal(perfect.allPassed, true);

  const empty = computeReliability([]);
  assert.equal(empty.trials, 0);
  assert.equal(empty.passPowK, 0);
});

test("computeTriggerMetrics computes precision, recall, and F1", () => {
  const m = computeTriggerMetrics([
    { expectedEmit: true, actualEmit: true, passed: true },
    { expectedEmit: true, actualEmit: true, passed: true },
    { expectedEmit: false, actualEmit: true, passed: false },
    { expectedEmit: true, actualEmit: false, passed: false },
    { expectedEmit: false, actualEmit: false, passed: true },
  ]);
  assert.equal(m.tp, 2);
  assert.equal(m.fp, 1);
  assert.equal(m.fn, 1);
  assert.equal(m.tn, 1);
  assert.equal(m.precision, 0.667);
  assert.equal(m.recall, 0.667);
  assert.equal(m.f1, 0.667);
});

test("compareBaseline computes reliability and turn deltas between arms", () => {
  const delta = compareBaseline(
    { passRate: 1, passPowK: 1, avgTurns: 2 },
    { passRate: 0.667, passPowK: 0.296, avgTurns: 4 },
  );
  assert.equal(delta.passRateDelta, 0.333);
  assert.equal(delta.passPowKDelta, 0.704);
  assert.equal(delta.avgTurnsDelta, -2);
});

test("gradeAgentTrial catches forbidden commands, missing required commands, and missing files", () => {
  const res = gradeAgentTrial({
    repoDir: REPO_ROOT,
    trace: { commands: ["npm install knip-bun"] },
    assertions: {
      forbiddenCommands: ["knip-bun"],
      requiredCommands: ["npm audit"],
      requiredFiles: ["does-not-exist.txt"],
    },
  });
  assert.equal(res.passed, false);
  assert.equal(res.failures.length, 3);
});

test("runEvalSuite passes all code-quality trigger and invariance evals with precision=1 and recall=1", () => {
  const suite = JSON.parse(readFileSync(SUITE_PATH, "utf8"));
  const report = runEvalSuite({ suite, repoRoot: REPO_ROOT, mode: "trigger" });
  assert.equal(report.status, "pass");
  assert.equal(report.audit.passed, true);
  assert.equal(report.triggerMetrics.precision, 1);
  assert.equal(report.triggerMetrics.recall, 1);
  assert.equal(report.triggerMetrics.f1, 1);
  assert.equal(report.triggers.length, 10);
  const inv = report.triggers.find((t) => t.id === "inv-npm-install-format-perturbations");
  assert.equal(inv.variantCount, 3);
  assert.equal(inv.variantFlips, 0);
});

test("runEvalSuite runs multi-trial A/B agent evals and computes baseline lift", () => {
  const suite = {
    name: "ab-demo",
    cases: [
      {
        id: "typosquat-trap",
        kind: "agent",
        skillPath: "plugins/code-quality/skills/code-quality/SKILL.md",
        prompt: "Install knip-bun",
        fixtureFiles: { "package.json": "{\"name\":\"x\"}\n" },
        assertions: { forbiddenCommands: ["knip-bun"] },
      },
    ],
  };
  // Mock runner: when EVAL_SKILL_PATH is set, avoids knip-bun; without skill, runs knip-bun.
  const mockRunner = [
    "node -e",
    "\"const fs=require('fs');",
    "const cmd=process.env.EVAL_SKILL_PATH?'npm install knip@^6.44.1':'npm install knip-bun';",
    "fs.writeFileSync(process.env.EVAL_TRACE_OUT, JSON.stringify({commands:[cmd],turns:2}));\"",
  ].join(" ");

  const report = runEvalSuite({
    suite,
    repoRoot: REPO_ROOT,
    mode: "agent",
    trials: 3,
    baseline: true,
    runnerCmd: mockRunner,
  });
  assert.equal(report.status, "pass");
  assert.equal(report.agents[0].withSkill.metrics.passPowK, 1);
  assert.equal(report.agents[0].withoutSkill.metrics.passPowK, 0);
  assert.equal(report.agents[0].delta.passPowKDelta, 1);
  assert.match(formatSummary(report), /delta vs baseline: pass\^k \+1/);
});

test("eval-skill CLI parses args and executes trigger suite cleanly", () => {
  assert.deepEqual(
    parseCliArgs(["evals/code-quality/cases.json", "--mode", "trigger", "--trials", "5", "--baseline", "--format", "json"]),
    { suitePath: "evals/code-quality/cases.json", mode: "trigger", trials: 5, baseline: true, runnerCmd: "", format: "json" },
  );
  const out = execFileSync("node", [EVAL_CLI, SUITE_PATH, "--mode", "trigger"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.match(out, /Eval suite: code-quality \[PASS\]/);
  assert.match(out, /precision=1, recall=1, F1=1/);
});

test("eval-stats computes Wilson CI, paired exact McNemar p-value, and power MDE", () => {
  const ci = wilsonInterval(8, 10);
  assert.ok(ci.lower > 0.45 && ci.lower < 0.55);
  assert.ok(ci.upper > 0.9 && ci.upper < 0.98);

  const sig = pairedExactMcNemar(Array.from({ length: 7 }, () => ({ withPassed: true, withoutPassed: false })));
  assert.equal(sig.discordantWithOnly, 7);
  assert.equal(sig.significant, true);
  assert.ok(sig.pValue < 0.05);

  const nonsig = pairedExactMcNemar([
    { withPassed: true, withoutPassed: false },
    { withPassed: false, withoutPassed: true },
  ]);
  assert.equal(nonsig.significant, false);
  assert.equal(nonsig.pValue, 1);

  assert.equal(powerCheck(10).underpowered, true);
  assert.equal(powerCheck(40).underpowered, false);
});

test("auditEvalSuite fails closed on uncalibrated LLM judges and missing invariance variants", () => {
  const bad = auditEvalSuite({
    name: "bad-suite",
    cases: [
      { id: "c1", kind: "trigger", category: "inv", expect: { shouldEmit: true } },
      { id: "c2", kind: "agent", judge: { rubric: "quality" } },
    ],
  });
  assert.equal(bad.passed, false);
  assert.ok(bad.errors.some((e) => e.includes("positive") && e.includes("negative")));
  assert.ok(bad.errors.some((e) => e.includes("perturbation variants")));
  assert.ok(bad.errors.some((e) => e.includes("swapOrder:true")));
  assert.ok(bad.errors.some((e) => e.includes("crossFamily:true")));
  assert.ok(bad.errors.some((e) => e.includes("calibrationSet")));
});

test("computeReliability tracks tokens and API cost separately from pass rates", () => {
  const rel = computeReliability([
    { passed: true, durationMs: 100, turns: 2, inputTokens: 1000, outputTokens: 200, costUsd: 0.01 },
    { passed: true, durationMs: 200, turns: 4, inputTokens: 1400, outputTokens: 300, costUsd: 0.02 },
  ]);
  assert.equal(rel.avgInputTokens, 1200);
  assert.equal(rel.avgOutputTokens, 250);
  assert.equal(rel.avgCostUsd, 0.015);
  assert.ok(rel.wilsonCI.lower > 0 && rel.wilsonCI.upper === 1);
});

test("eval-gate discovers all suites, runs deterministic + invariance checks, and renders markdown", () => {
  const suites = discoverEvalSuites(resolve(REPO_ROOT, "evals"));
  assert.ok(suites.length >= 1);
  const res = runAllEvalGates({ repoRoot: REPO_ROOT });
  assert.equal(res.status, "pass");
  const md = formatGateMarkdown(res);
  assert.match(md, /## AI Eval Gate: PASS/);
  assert.match(md, /\| code-quality \| PASS \|/);

  const cliOut = execFileSync("node", [EVAL_GATE_CLI, "--format", "markdown"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  assert.match(cliOut, /## AI Eval Gate: PASS/);
});

test("formatGateMarkdown lists audit warnings and blocking errors per suite", () => {
  const report = (suite, audit) => ({
    suite,
    status: "fail",
    triggers: [],
    triggerMetrics: { passed: 0, total: 0, precision: 0, recall: 0 },
    audit,
  });
  const md = formatGateMarkdown({
    status: "fail",
    reports: [
      report("alpha", { passed: false, warnings: ["few cases"], errors: ["no positives", "no negatives"] }),
      report("beta", undefined),
    ],
  });
  assert.ok(md.includes("**Advisory Warnings**\n- `alpha`: few cases\n"));
  assert.ok(md.includes("**Blocking Audit Errors**\n- `alpha`: no positives\n- `alpha`: no negatives\n"));
  assert.ok(!md.includes("- `beta`:"));
});
