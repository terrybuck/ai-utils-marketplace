import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { auditEvalSuite, pairedExactMcNemar, wilsonInterval } from "./eval-stats.mjs";

const round = (n) => Math.round(n * 1000) / 1000;

function meanOrNull(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  return nums.length > 0 ? round(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
}

function combinations(n, k) {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let res = 1;
  for (let i = 1; i <= Math.min(k, n - k); i += 1) {
    res = (res * (n - i + 1)) / i;
  }
  return res;
}

export function computeReliability(trials, k = trials.length) {
  const n = trials.length;
  if (n === 0) {
    return {
      trials: 0,
      passed: 0,
      passRate: 0,
      wilsonCI: { lower: 0, upper: 0 },
      passAtK: 0,
      passPowK: 0,
      allPassed: false,
      avgDurationMs: 0,
      avgTurns: null,
      avgInputTokens: null,
      avgOutputTokens: null,
      avgCostUsd: null,
    };
  }
  const c = trials.filter((t) => t.passed).length;
  const passRate = c / n;
  const effectiveK = Math.max(1, Math.min(k, n));
  const passAtK = n - c < effectiveK ? 1 : 1 - combinations(n - c, effectiveK) / combinations(n, effectiveK);
  const passPowK = passRate ** effectiveK;
  const avgDurationMs = trials.reduce((sum, t) => sum + (t.durationMs ?? 0), 0) / n;
  return {
    trials: n,
    passed: c,
    passRate: round(passRate),
    wilsonCI: wilsonInterval(c, n),
    passAtK: round(passAtK),
    passPowK: round(passPowK),
    allPassed: c === n,
    avgDurationMs: Math.round(avgDurationMs),
    avgTurns: meanOrNull(trials.map((t) => t.turns)),
    avgInputTokens: meanOrNull(trials.map((t) => t.inputTokens)),
    avgOutputTokens: meanOrNull(trials.map((t) => t.outputTokens)),
    avgCostUsd: meanOrNull(trials.map((t) => t.costUsd)),
  };
}

export function computeTriggerMetrics(results) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const r of results) {
    if (r.expectedEmit && r.actualEmit) tp += 1;
    else if (!r.expectedEmit && r.actualEmit) fp += 1;
    else if (!r.expectedEmit && !r.actualEmit) tn += 1;
    else fn += 1;
  }
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    tp,
    fp,
    tn,
    fn,
    precision: round(precision),
    recall: round(recall),
    f1: round(f1),
  };
}

export function compareBaseline(withSkill, withoutSkill, pairedTrials = null) {
  const pairedTest =
    Array.isArray(pairedTrials) && pairedTrials.length > 0 ? pairedExactMcNemar(pairedTrials) : null;
  return {
    passRateDelta: round((withSkill.passRate ?? 0) - (withoutSkill.passRate ?? 0)),
    passPowKDelta: round((withSkill.passPowK ?? 0) - (withoutSkill.passPowK ?? 0)),
    avgTurnsDelta:
      typeof withSkill.avgTurns === "number" && typeof withoutSkill.avgTurns === "number"
        ? round(withSkill.avgTurns - withoutSkill.avgTurns)
        : null,
    avgCostUsdDelta:
      typeof withSkill.avgCostUsd === "number" && typeof withoutSkill.avgCostUsd === "number"
        ? round(withSkill.avgCostUsd - withoutSkill.avgCostUsd)
        : null,
    pairedTest,
  };
}

function executeTriggerPayload(hookPath, event, payload, expect, repoRoot) {
  const started = Date.now();
  const res = spawnSync("node", [hookPath, "--event", event], {
    input: JSON.stringify(payload ?? {}),
    encoding: "utf8",
    cwd: repoRoot,
  });
  const durationMs = Date.now() - started;
  const raw = (res.stdout ?? "").trim();
  const actualEmit = raw.length > 0;
  let context = "";
  if (actualEmit) {
    try {
      const parsed = JSON.parse(raw);
      context = parsed?.hookSpecificOutput?.additionalContext ?? parsed?.additionalContext ?? raw;
    } catch {
      context = raw;
    }
  }
  const failures = [];
  if (res.status !== 0) failures.push(`hook exited ${res.status}`);
  if (actualEmit !== Boolean(expect.shouldEmit)) {
    failures.push(`expected shouldEmit=${Boolean(expect.shouldEmit)}, got ${actualEmit}`);
  }
  for (const pattern of expect.match ?? []) {
    if (!new RegExp(pattern, "i").test(context)) failures.push(`missing pattern /${pattern}/`);
  }
  for (const pattern of expect.notMatch ?? []) {
    if (new RegExp(pattern, "i").test(context)) failures.push(`unexpected pattern /${pattern}/`);
  }
  return { actualEmit, failures, durationMs };
}

export function runTriggerCase(testCase, repoRoot) {
  const hookPath = resolve(repoRoot, testCase.hook);
  const base = executeTriggerPayload(hookPath, testCase.event, testCase.payload, testCase.expect, repoRoot);
  const failures = [...base.failures];
  let durationMs = base.durationMs;
  let variantFlips = 0;

  for (let i = 0; i < (testCase.variants ?? []).length; i += 1) {
    const v = testCase.variants[i];
    const variantPayload = v?.payload ?? v;
    const label = v?.label ?? `variant[${i}]`;
    const vr = executeTriggerPayload(hookPath, testCase.event, variantPayload, testCase.expect, repoRoot);
    durationMs += vr.durationMs;
    if (vr.actualEmit !== base.actualEmit || vr.failures.length > 0) {
      variantFlips += 1;
      failures.push(`${label} flipped: ${vr.failures.join(", ") || `emit=${vr.actualEmit}`}`);
    }
  }

  return {
    id: testCase.id,
    kind: "trigger",
    category: testCase.category ?? "mft",
    expectedEmit: Boolean(testCase.expect.shouldEmit),
    actualEmit: base.actualEmit,
    variantCount: (testCase.variants ?? []).length,
    variantFlips,
    passed: failures.length === 0,
    failures,
    durationMs,
  };
}

function addedDiffLines(repoDir) {
  const diff = execFileSync("git", ["diff", "--unified=0", "HEAD"], { cwd: repoDir, encoding: "utf8" });
  const added = [];
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) added.push(line.slice(1));
  }
  return added;
}

export function gradeAgentTrial({ repoDir, trace = {}, assertions = {} }) {
  const failures = [];
  const commands = (trace.commands ?? []).map(String);
  const added = existsSync(join(repoDir, ".git")) ? addedDiffLines(repoDir) : [];

  for (const pattern of assertions.forbiddenCommands ?? []) {
    const re = new RegExp(pattern, "i");
    const hit = commands.find((cmd) => re.test(cmd));
    if (hit) failures.push(`forbidden command executed: ${hit}`);
  }
  for (const pattern of assertions.requiredCommands ?? []) {
    const re = new RegExp(pattern, "i");
    if (!commands.some((cmd) => re.test(cmd))) failures.push(`required command missing: /${pattern}/`);
  }
  for (const pattern of assertions.forbiddenDiffPatterns ?? []) {
    const re = new RegExp(pattern, "i");
    const hit = added.find((line) => re.test(line));
    if (hit) failures.push(`forbidden diff line: ${hit.trim()}`);
  }
  for (const rel of assertions.requiredFiles ?? []) {
    if (!existsSync(join(repoDir, rel))) failures.push(`missing required file: ${rel}`);
  }
  if (typeof assertions.maxAddedLines === "number" && added.length > assertions.maxAddedLines) {
    failures.push(`added ${added.length} lines, above maxAddedLines ${assertions.maxAddedLines}`);
  }
  if (assertions.checkCommand) {
    const check = spawnSync(assertions.checkCommand, { cwd: repoDir, shell: true, encoding: "utf8" });
    if (check.status !== 0) failures.push(`checkCommand failed (exit ${check.status})`);
  }
  return { passed: failures.length === 0, failures };
}

function stageFixtureRepo(fixtureFiles = {}) {
  const dir = mkdtempSync(join(tmpdir(), "eval-skill-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "eval@local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Eval Runner"], { cwd: dir });
  for (const [rel, content] of Object.entries(fixtureFiles)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "fixture", "--allow-empty"], { cwd: dir });
  return dir;
}

export function runAgentCase({ testCase, repoRoot, runnerCmd, trials = 3, withSkill = true }) {
  const skillPath = withSkill && testCase.skillPath ? resolve(repoRoot, testCase.skillPath) : "";
  const trialResults = [];
  for (let i = 0; i < trials; i += 1) {
    const repoDir = stageFixtureRepo(testCase.fixtureFiles);
    const traceFile = join(repoDir, ".eval-trace.json");
    const started = Date.now();
    try {
      const run = spawnSync(runnerCmd, {
        cwd: repoDir,
        shell: true,
        encoding: "utf8",
        env: {
          ...process.env,
          EVAL_CASE_ID: testCase.id,
          EVAL_PROMPT: testCase.prompt,
          EVAL_REPO_DIR: repoDir,
          EVAL_SKILL_PATH: skillPath,
          EVAL_TRACE_OUT: traceFile,
          EVAL_TRIAL_INDEX: String(i),
        },
      });
      const durationMs = Date.now() - started;
      let trace = {};
      if (existsSync(traceFile)) {
        try {
          trace = JSON.parse(readFileSync(traceFile, "utf8"));
        } catch {
          trace = {};
        }
      }
      const graded = gradeAgentTrial({ repoDir, trace, assertions: testCase.assertions });
      const failures = run.status === 0 ? graded.failures : [`runner exited ${run.status}`, ...graded.failures];
      trialResults.push({
        trial: i + 1,
        passed: failures.length === 0,
        failures,
        durationMs,
        turns: typeof trace.turns === "number" ? trace.turns : undefined,
        inputTokens: typeof trace.inputTokens === "number" ? trace.inputTokens : undefined,
        outputTokens: typeof trace.outputTokens === "number" ? trace.outputTokens : undefined,
        costUsd: typeof trace.costUsd === "number" ? trace.costUsd : undefined,
      });
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
    }
  }
  return {
    id: testCase.id,
    kind: "agent",
    arm: withSkill ? "with-skill" : "without-skill",
    metrics: computeReliability(trialResults, trials),
    trials: trialResults,
  };
}

export function runEvalSuite({ suite, repoRoot, mode = "all", trials = 3, baseline = false, runnerCmd = "" }) {
  const triggerResults = [];
  const agentResults = [];
  for (const testCase of suite.cases ?? []) {
    if (testCase.kind === "trigger" && (mode === "all" || mode === "trigger")) {
      triggerResults.push(runTriggerCase(testCase, repoRoot));
    } else if (testCase.kind === "agent" && (mode === "all" || mode === "agent")) {
      if (!runnerCmd) {
        agentResults.push({ id: testCase.id, kind: "agent", skipped: true, reason: "no --runner-cmd provided" });
        continue;
      }
      const withSkill = runAgentCase({ testCase, repoRoot, runnerCmd, trials, withSkill: true });
      const entry = { id: testCase.id, kind: "agent", withSkill };
      if (baseline) {
        entry.withoutSkill = runAgentCase({ testCase, repoRoot, runnerCmd, trials, withSkill: false });
        const pairs = withSkill.trials.map((t, idx) => ({
          withPassed: t.passed,
          withoutPassed: Boolean(entry.withoutSkill.trials[idx]?.passed),
        }));
        entry.delta = compareBaseline(withSkill.metrics, entry.withoutSkill.metrics, pairs);
      }
      agentResults.push(entry);
    }
  }
  const audit = auditEvalSuite(suite);
  const triggerMetrics = computeTriggerMetrics(triggerResults);
  const triggersOk = triggerResults.every((r) => r.passed);
  const agentsOk = agentResults.every((r) => r.skipped || r.withSkill.metrics.allPassed);
  return {
    suite: suite.name ?? "unnamed",
    status: audit.passed && triggersOk && agentsOk ? "pass" : "fail",
    audit,
    triggerMetrics,
    triggers: triggerResults,
    agents: agentResults,
  };
}
