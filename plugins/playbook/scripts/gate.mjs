#!/usr/bin/env node
// Runs the CRAP, mutation, coverage, issues, and duplication gates with installed libraries.
// No agent analyses raw reports.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import {
  TOOLCHAIN_FILE,
  PREPARATION_FILE,
  VERIFICATION_FILE,
  REPORTS_DIR,
  globFiles,
  parseArgs,
  primaryRoot,
  readJson,
  repoRoot,
  runCommand,
  runGit,
  sha256,
} from "./common.mjs";
import {
  COVERAGE_PARSERS,
  CRAP_PARSERS,
  DEAD_CODE_PARSERS,
  DUPLICATION_PARSERS,
  ISSUES_PARSERS,
  MUTATION_PARSERS,
  mutationScore,
  isUndetected,
  normalizePath,
  overlaps,
  parseUnifiedDiff,
} from "./parsers.mjs";

// Fixed plugin defaults. A change here is a threshold change and the referee must flag it.
export const THRESHOLDS = { crap: 30, mutation: 80, coverage: 80, issues: 0, duplication: 3, "dead-code": 0, invariants: 0 };
export const GATE_NAMES = ["crap", "mutation", "coverage", "issues", "duplication", "dead-code", "invariants"];
const OPTIONAL_GATES = new Set(["dead-code", "invariants"]);

const WHOLE_FILE = [[1, Number.MAX_SAFE_INTEGER]];
const round = (n) => Math.round(n * 100) / 100;

function branchReportDir({ stateRoot, branch }) {
  const slug = branch.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "slice";
  return join(stateRoot, REPORTS_DIR, `${slug}-${sha256(branch).slice(0, 8)}`);
}

export function resultPathFor({ root, stateRoot = root, git = (args) => runGit(args, root) }) {
  const branch = git(["branch", "--show-current"]).trim() || "detached";
  return join(branchReportDir({ stateRoot, branch }), "gate-result.json");
}

export function changedRanges({ root, base, git = (args) => runGit(args, root) }) {
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const changed = parseUnifiedDiff(git(["diff", "-U0", "--no-color", mergeBase]), root);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split(/\r?\n/).filter(Boolean);
  for (const file of untracked) {
    if (!file.startsWith(".playbook/")) changed.set(normalizePath(file), WHOLE_FILE);
  }
  return changed;
}

export function evaluateCrap(methods, changed, tool = "crap") {
  const blocking = [];
  const legacy = [];
  const unmeasured = [];
  const legacyUnmeasured = [];
  for (const m of methods) {
    if (typeof m.crap !== "number") {
      const item = { file: m.file, symbol: m.symbol, line: m.startLine, value: "n/a" };
      (overlaps(changed.get(m.file) ?? [], m.startLine, m.endLine) ? unmeasured : legacyUnmeasured).push(item);
      continue;
    }
    if (m.crap <= THRESHOLDS.crap) continue;
    const item = {
      key: `${tool}|${m.file}|${m.symbol}`,
      file: m.file,
      symbol: m.symbol,
      line: m.startLine,
      value: round(m.crap),
    };
    (overlaps(changed.get(m.file) ?? [], m.startLine, m.endLine) ? blocking : legacy).push(item);
  }
  return {
    status: blocking.length > 0 ? "fail" : unmeasured.length > 0 ? "error" : "pass",
    threshold: THRESHOLDS.crap,
    methodsAnalysed: methods.length,
    blocking,
    legacy,
    unmeasured,
    legacyUnmeasured,
    ...(unmeasured.length > 0 ? { reason: `${unmeasured.length} changed method(s) have no CRAP score` } : {}),
  };
}

export function evaluateMutation(mutants, changed, tool = "mutation") {
  const inChanged = mutants.filter((m) => overlaps(changed.get(m.file) ?? [], m.line, m.endLine));
  const changedScore = mutationScore(inChanged);
  const blocking = inChanged
    .filter((m) => isUndetected(m.status))
    .map((m) => ({
      key: `${tool}|${m.file}|${m.line}:${m.mutator}`,
      file: m.file,
      symbol: m.mutator,
      line: m.line,
      value: m.status,
    }));
  const legacy = [];
  const files = [...new Set(mutants.map((m) => m.file))].filter((f) => !changed.has(f));
  for (const file of files) {
    const score = mutationScore(mutants.filter((m) => m.file === file));
    if (score !== null && score < THRESHOLDS.mutation) {
      legacy.push({ key: `${tool}|${file}|*`, file, symbol: "*", line: 1, value: round(score) });
    }
  }
  const failed = changedScore !== null && changedScore < THRESHOLDS.mutation;
  const overall = mutationScore(mutants);
  return {
    status: failed ? "fail" : "pass",
    threshold: THRESHOLDS.mutation,
    changedScore: changedScore === null ? null : round(changedScore),
    overallScore: overall === null ? null : round(overall),
    changedMutants: inChanged.length,
    blocking: failed ? blocking : [],
    legacy,
  };
}

const compressLines = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < sorted.length; i += 1) {
    let j = i;
    while (sorted[j + 1] === sorted[j] + 1) j += 1;
    parts.push(j > i ? `${sorted[i]}-${sorted[j]}` : `${sorted[i]}`);
    i = j;
  }
  return parts.join(",");
};

const inChangedLines = (changed, file, line) => overlaps(changed.get(file) ?? [], line, line);

// files: [{ file, lines: Map<line, hits> }]. Only executable lines are counted.
export function evaluateCoverage(files, changed, tool = "coverage") {
  let total = 0;
  let covered = 0;
  const blocking = [];
  const legacy = [];
  for (const { file, lines } of files) {
    if (!changed.has(file)) {
      const hit = [...lines.values()].filter((h) => h > 0).length;
      if (lines.size > 0 && (hit / lines.size) * 100 < THRESHOLDS.coverage) {
        legacy.push({ key: `${tool}|${file}|*`, file, symbol: "*", line: 1, value: round((hit / lines.size) * 100) });
      }
      continue;
    }
    const executable = [...lines].filter(([line]) => inChangedLines(changed, file, line));
    const uncovered = executable.filter(([, hits]) => hits === 0).map(([line]) => line);
    total += executable.length;
    covered += executable.length - uncovered.length;
    if (uncovered.length > 0) {
      blocking.push({
        key: `${tool}|${file}|uncovered`,
        file,
        symbol: "uncovered lines",
        line: Math.min(...uncovered),
        value: compressLines(uncovered),
      });
    }
  }
  const changedCoverage = total === 0 ? null : (covered / total) * 100;
  const failed = changedCoverage !== null && changedCoverage < THRESHOLDS.coverage;
  return {
    status: failed ? "fail" : "pass",
    threshold: THRESHOLDS.coverage,
    changedCoverage: changedCoverage === null ? null : round(changedCoverage),
    changedLines: total,
    coveredLines: covered,
    blocking: failed ? blocking : [],
    legacy,
  };
}

// issues: [{ file, line, endLine, rule, severity, message }]. Only error severity blocks.
export function evaluateIssues(issues, changed, tool = "issues") {
  const blocking = [];
  const legacyByKey = new Map();
  let newWarnings = 0;
  for (const issue of issues) {
    const inChanged = overlaps(changed.get(issue.file) ?? [], issue.line, issue.endLine);
    if (issue.severity !== "error") {
      if (inChanged && issue.severity === "warning") newWarnings += 1;
      continue;
    }
    if (inChanged) {
      blocking.push({
        key: `${tool}|${issue.file}|${issue.line}:${issue.rule}`,
        file: issue.file,
        symbol: issue.rule,
        line: issue.line,
        value: issue.message,
      });
    } else {
      const key = `${tool}|${issue.file}|${issue.rule}`;
      const entry = legacyByKey.get(key) ?? { key, file: issue.file, symbol: issue.rule, line: issue.line, value: 0 };
      entry.value += 1;
      legacyByKey.set(key, entry);
    }
  }
  return {
    status: blocking.length > 0 ? "fail" : "pass",
    threshold: THRESHOLDS.issues,
    newErrors: blocking.length,
    newWarnings,
    blocking,
    legacy: [...legacyByKey.values()],
  };
}

// clones: [{ lines, first, second }]. sources: Map<file, line count> of files the tool scanned.
export function evaluateDuplication({ clones, sources }, changed, tool = "duplication") {
  let total = 0;
  for (const [file, ranges] of changed) {
    const count = sources.get(file);
    if (!count) continue;
    const lines = new Set();
    for (const [s, e] of ranges) for (let n = s; n <= Math.min(e, count); n += 1) lines.add(n);
    total += lines.size;
  }
  const duplicated = new Map();
  const blocking = [];
  const legacyByKey = new Map();
  for (const clone of clones) {
    let touched = false;
    for (const [side, other] of [[clone.first, clone.second], [clone.second, clone.first]]) {
      const ranges = changed.get(side.file);
      if (!ranges || !overlaps(ranges, side.start, side.end)) continue;
      touched = true;
      const lines = duplicated.get(side.file) ?? new Set();
      for (let n = side.start; n <= side.end; n += 1) if (inChangedLines(changed, side.file, n)) lines.add(n);
      duplicated.set(side.file, lines);
      blocking.push({
        key: `${tool}|${side.file}|${side.start}-${side.end}|${other.file}`,
        file: side.file,
        symbol: `same as ${other.file}:${other.start}-${other.end}`,
        line: side.start,
        value: clone.lines,
      });
    }
    if (!touched) {
      const [a, b] = [clone.first.file, clone.second.file].sort();
      const key = `${tool}|${a}|${b}`;
      const entry = legacyByKey.get(key) ?? { key, file: a, symbol: `same as ${b}`, line: clone.first.start, value: 0 };
      entry.value += clone.lines;
      legacyByKey.set(key, entry);
    }
  }
  const dupLines = [...duplicated.values()].reduce((sum, set) => sum + set.size, 0);
  const percentage = total === 0 ? null : (dupLines / total) * 100;
  const failed = percentage !== null && percentage > THRESHOLDS.duplication;
  return {
    status: failed ? "fail" : "pass",
    threshold: THRESHOLDS.duplication,
    changedDuplication: percentage === null ? null : round(percentage),
    changedLines: total,
    duplicatedLines: dupLines,
    blocking: failed ? blocking : [],
    legacy: [...legacyByKey.values()],
  };
}

// items: [{ file, line, kind, symbol }]. Unused files block whenever the file is changed;
// other unused symbols block when their line overlaps changed ranges.
export function evaluateDeadCode(items, changed, tool = "dead-code") {
  const blocking = [];
  const legacy = [];
  const seen = new Set();
  for (const item of items) {
    const key = `${tool}|${item.file}|${item.kind}:${item.symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const isBlocking = item.kind === "file"
      ? changed.has(item.file)
      : overlaps(changed.get(item.file) ?? [], item.line, item.line);
    const entry = {
      key,
      file: item.file,
      symbol: `${item.kind}:${item.symbol}`,
      line: item.line,
      value: item.kind,
    };
    (isBlocking ? blocking : legacy).push(entry);
  }
  return {
    status: blocking.length > 0 ? "fail" : "pass",
    threshold: THRESHOLDS["dead-code"],
    newDeadCode: blocking.length,
    blocking,
    legacy,
  };
}

const GATE_RUNNERS = {
  crap: { parsers: CRAP_PARSERS, merge: (parts) => parts.flat(), evaluate: evaluateCrap },
  mutation: { parsers: MUTATION_PARSERS, merge: (parts) => parts.flat(), evaluate: evaluateMutation },
  coverage: { parsers: COVERAGE_PARSERS, merge: (parts) => parts.flat(), evaluate: evaluateCoverage },
  issues: {
    parsers: ISSUES_PARSERS,
    merge: (parts) => {
      const seen = new Set();
      return parts.flat().filter((i) => {
        const key = `${i.file}|${i.line}|${i.rule}|${i.message}`;
        return seen.has(key) ? false : (seen.add(key), true);
      });
    },
    evaluate: evaluateIssues,
  },
  duplication: {
    parsers: DUPLICATION_PARSERS,
    merge: (parts) => ({
      clones: parts.flatMap((p) => p.clones),
      sources: new Map(parts.flatMap((p) => [...p.sources])),
    }),
    evaluate: evaluateDuplication,
  },
  "dead-code": { parsers: DEAD_CODE_PARSERS, merge: (parts) => parts.flat(), evaluate: evaluateDeadCode },
};

function loadContext(root, stateRoot) {
  const toolchainFile = join(root, TOOLCHAIN_FILE);
  if (!existsSync(toolchainFile)) return { error: "toolchain file missing" };
  const stateFile = join(stateRoot, VERIFICATION_FILE);
  if (!existsSync(stateFile)) return { error: "toolchain not set up" };
  return { toolchain: readJson(toolchainFile), state: readJson(stateFile) };
}

export function prepare({ root, stateRoot = root, run = runCommand }) {
  const { toolchain, error } = loadContext(root, stateRoot);
  if (error) return { status: "unavailable", reason: error };
  for (const command of toolchain.restore ?? []) {
    const out = run(command, { cwd: root });
    if (out.status !== 0) {
      const result = {
        status: "unavailable",
        reason: `dependency restore failed: ${command}: ${(out.stderr || out.stdout).trim()}`,
      };
      mkdirSync(dirname(join(root, PREPARATION_FILE)), { recursive: true });
      writeFileSync(join(root, PREPARATION_FILE), `${JSON.stringify(result, null, 2)}\n`);
      return result;
    }
  }
  const result = { status: "ok", preparedAt: new Date().toISOString() };
  mkdirSync(dirname(join(root, PREPARATION_FILE)), { recursive: true });
  writeFileSync(join(root, PREPARATION_FILE), `${JSON.stringify(result, null, 2)}\n`);
  return { status: "ok" };
}

function runExitCodeGate({ gate, def, root, reportDir, run }) {
  const out = run(def.command, { cwd: root });
  const combined = `${out.stdout ?? ""}${out.stderr ? `\n${out.stderr}` : ""}`.trim();
  const reportFile = join(reportDir, gate, `${gate}.log`);
  mkdirSync(dirname(reportFile), { recursive: true });
  writeFileSync(reportFile, `${combined}\n`);
  if (out.status === 0) {
    return {
      status: "pass",
      threshold: THRESHOLDS[gate] ?? 0,
      blocking: [],
      legacy: [],
      commandExit: 0,
      reports: [reportFile],
    };
  }
  const summaryLine = combined.split(/\r?\n/).find((l) => l.trim()) ?? `command exited ${out.status}`;
  return {
    status: "fail",
    threshold: THRESHOLDS[gate] ?? 0,
    blocking: [
      {
        key: `${def.tool ?? gate}|repo|${gate}`,
        file: "repo",
        symbol: gate,
        line: 1,
        value: summaryLine.slice(0, 200),
      },
    ],
    legacy: [],
    reason: summaryLine.slice(0, 200),
    commandExit: out.status,
    reports: [reportFile],
  };
}

function runOneGate({ gate, def, root, changed, reportDir, run }) {
  if (!def.report) return runExitCodeGate({ gate, def, root, reportDir, run });
  const pattern = def.report.path;
  for (const old of globFiles(root, pattern)) rmSync(old, { force: true });
  const out = run(def.command, { cwd: root });
  if (def.captureStdout) {
    const target = join(root, pattern);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, out.stdout);
  }
  const reports = globFiles(root, pattern);
  if (reports.length === 0) {
    return { status: "error", reason: `command exited ${out.status} and wrote no report`, reports: [] };
  }
  const reportFiles = reports.map((file) => {
    const destination = join(reportDir, gate, relative(root, file));
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(file, destination);
    return destination;
  });
  const reportTexts = reports.map((file) => readFileSync(file, "utf8"));
  for (const file of reports) rmSync(file, { force: true });
  const runner = GATE_RUNNERS[gate];
  const parse = runner?.parsers[def.report.format];
  if (!parse) {
    return {
      status: "error",
      reason: `unknown report format ${def.report.format}`,
      reports: reportFiles,
    };
  }
  try {
    const items = runner.merge(reportTexts.map((text) => parse(text, root)));
    const result = runner.evaluate(items, changed, def.tool);
    const exitFailed = out.status !== 0 && !def.ignoreExit;
    return {
      ...result,
      ...(exitFailed ? { status: "error", reason: `command exited ${out.status}` } : {}),
      commandExit: out.status,
      reports: reportFiles,
    };
  } catch (error) {
    return { status: "error", reason: `report parse failed: ${error.message}`, reports: reportFiles };
  }
}

export function runGates({
  root,
  stateRoot = root,
  base,
  only = GATE_NAMES,
  run = runCommand,
  git,
}) {
  const { toolchain, state, error } = loadContext(root, stateRoot);
  const gates = {};
  let changed;
  const gitCommand = git ?? ((args) => runGit(args, root));
  const branch = gitCommand(["branch", "--show-current"]).trim() || "detached";
  const reportDir = branchReportDir({ stateRoot, branch });
  const preparationFile = join(root, PREPARATION_FILE);
  const preparation = existsSync(preparationFile) ? readJson(preparationFile) : null;
  for (const gate of only) {
    const def = toolchain?.gates?.[gate];
    if (!error && !def && OPTIONAL_GATES.has(gate)) continue;
    const availability = state?.gates?.[gate];
    const isAvailable = OPTIONAL_GATES.has(gate) && def && !availability ? true : availability?.available;
    if (error || !def || !isAvailable) {
      gates[gate] = {
        status: "unavailable",
        tool: def?.tool ?? gate,
        reason: error ?? availability?.reason ?? "gate not defined",
      };
      continue;
    }
    if (preparation?.status !== "ok") {
      gates[gate] = {
        status: "unavailable",
        tool: def.tool,
        reason: preparation?.reason ?? "worktree dependencies are not restored; run gate.mjs prepare",
      };
      continue;
    }
    changed ??= changedRanges({ root, base, git: gitCommand });
    gates[gate] = { tool: def.tool, ...runOneGate({ gate, def, root, changed, reportDir, run }) };
  }
  const failed = Object.values(gates).some((g) => ["fail", "error"].includes(g.status));
  const result = {
    version: 1,
    base,
    branch,
    resultPath: join(reportDir, "gate-result.json"),
    generatedAt: new Date().toISOString(),
    status: failed ? "fail" : "pass",
    gates,
  };
  mkdirSync(dirname(result.resultPath), { recursive: true });
  writeFileSync(result.resultPath, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

// Short result for agents. Full detail stays in the result file and reports.
export function briefResult(result) {
  return {
    status: result.status,
    resultPath: result.resultPath,
    gates: Object.fromEntries(
      Object.entries(result.gates).map(([name, g]) => [
        name,
        { status: g.status, reports: g.reports ?? [], reason: g.reason },
      ]),
    ),
    unavailable: Object.values(result.gates)
      .filter((g) => g.status === "unavailable")
      .map((g) => g.tool),
  };
}

function detailFor(name, g) {
  if (!["pass", "fail"].includes(g.status)) return g.reason ?? "";
  const legacy = `${g.legacy.length} in old code`;
  if (name === "crap") return `${g.blocking.length} method(s) above ${g.threshold} in changed code; ${legacy}`;
  if (name === "mutation") {
    return `score ${g.changedScore ?? "n/a"}% in changed code (minimum ${g.threshold}%); ${g.legacy.length} old file(s) below minimum`;
  }
  if (name === "coverage") {
    return `${g.changedCoverage ?? "n/a"}% of changed lines covered (minimum ${g.threshold}%); ${g.legacy.length} old file(s) below minimum`;
  }
  if (name === "issues") {
    return `${g.newErrors} error(s) in changed code (maximum ${g.threshold}); ${g.newWarnings} warning(s) in changed code; ${legacy}`;
  }
  if (name === "duplication") {
    return `${g.changedDuplication ?? "n/a"}% of changed lines duplicated (maximum ${g.threshold}%); ${legacy}`;
  }
  if (name === "dead-code") {
    return `${g.newDeadCode ?? g.blocking.length} dead-code item(s) in changed code (maximum ${g.threshold}); ${legacy}`;
  }
  if (name === "invariants") {
    return g.status === "pass" ? "all architectural invariants passed" : `${g.blocking.length} invariant failure(s): ${g.reason ?? ""}`;
  }
  return g.reason ?? "";
}

export function summaryMarkdown(result) {
  const lines = ["| Gate | Tool | Status | Result |", "|---|---|---|---|"];
  for (const [name, g] of Object.entries(result.gates)) {
    lines.push(`| ${name} | ${g.tool} | ${g.status} | ${detailFor(name, g)} |`);
  }
  for (const g of Object.values(result.gates)) {
    if (g.status === "unavailable") lines.push("", `gate unavailable: ${g.tool}`);
  }
  return `${lines.join("\n")}\n`;
}

// Gate-level verdict. pass is GO. fail and error are NO-GO. unavailable is UNVERIFIED and does not block.
export function verdictFor(result) {
  const gates = Object.entries(result.gates).map(([name, g]) => {
    const verdict = g.status === "pass" ? "GO" : g.status === "unavailable" ? "UNVERIFIED" : "NO-GO";
    const reason = g.status === "fail"
      ? `${detailFor(name, g)}; ${g.blocking.length} blocking item(s)`
      : detailFor(name, g) || g.status;
    return { gate: name, tool: g.tool, verdict, reason };
  });
  const unverified = [];
  const flags = [];
  let hasNoGo = false;
  for (const g of gates) {
    if (g.verdict === "UNVERIFIED") {
      unverified.push(g.tool);
      flags.push(`gate unavailable: ${g.tool}`);
    } else if (g.verdict === "NO-GO") {
      hasNoGo = true;
    }
  }
  return {
    verdict: hasNoGo ? "NO-GO" : "GO",
    gates,
    unverified,
    flags,
    requiresHumanReview: flags.length > 0,
  };
}

export function verdictMarkdown(result) {
  const v = verdictFor(result);
  const lines = [
    `Gate verdict: ${v.verdict}`,
    "",
    "| Gate | Tool | Verdict | Reason |",
    "|---|---|---|---|",
    ...v.gates.map((g) => `| ${g.gate} | ${g.tool} | ${g.verdict} | ${g.reason} |`),
  ];
  for (const tool of v.unverified) lines.push("", `gate unavailable: ${tool}`);
  return `${lines.join("\n")}\n`;
}

function readResult(root, stateRoot) {
  const file = resultPathFor({ root, stateRoot });
  if (!existsSync(file) || !statSync(file).isFile()) {
    console.error("No gate result found. Run `gate.mjs run` first.");
    process.exit(2);
  }
  return readJson(file);
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const root = repoRoot(process.cwd());
  const stateRoot = primaryRoot(process.cwd());
  const command = positional[0];
  if (command === "prepare") {
    const result = prepare({ root, stateRoot });
    console.log(JSON.stringify(result));
    process.exit(result.status === "ok" ? 0 : 1);
  } else if (command === "run") {
    if (!flags.base || flags.base === true) {
      console.error(`Usage: gate.mjs run --base <branch-or-ref> [--gate ${GATE_NAMES.join("|")}]`);
      process.exit(2);
    }
    const only = flags.gate && flags.gate !== true ? [flags.gate] : undefined;
    const result = runGates({ root, stateRoot, base: flags.base, only });
    console.log(JSON.stringify(briefResult(result)));
    process.exit(result.status === "pass" ? 0 : 1);
  } else if (command === "summary") {
    process.stdout.write(summaryMarkdown(readResult(root, stateRoot)));
  } else if (command === "verdict") {
    process.stdout.write(verdictMarkdown(readResult(root, stateRoot)));
  } else {
    console.error("Usage: gate.mjs prepare | run --base <ref> [--gate <name>] | summary | verdict");
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
