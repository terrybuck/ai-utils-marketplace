import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { buildProfile, checkTool } from "../scripts/catalog.mjs";
import {
  evaluateCoverage,
  evaluateDeadCode,
  evaluateDuplication,
  evaluateIssues,
  runGates,
  summaryMarkdown,
  verdictFor,
  verdictMarkdown,
} from "../scripts/gate.mjs";
import { parseKnipJson } from "../scripts/parsers.mjs";

const changed = new Map([["src/new.js", [[10, 19]]]]);
const lines = (entries) => new Map(entries);

test("evaluateCoverage measures changed executable lines only", () => {
  const files = [
    { file: "src/new.js", lines: lines([[5, 0], [10, 1], [11, 1], [12, 1], [13, 1], [14, 1], [15, 1], [16, 1], [17, 1], [18, 0]]) },
    { file: "src/old.js", lines: lines([[1, 0], [2, 1]]) },
    { file: "src/fine.js", lines: lines([[1, 1]]) },
  ];
  const result = evaluateCoverage(files, changed);
  assert.equal(result.status, "pass");
  assert.equal(result.changedCoverage, 88.89);
  assert.deepEqual(result.legacy.map((l) => [l.key, l.value]), [["coverage|src/old.js|*", 50]]);
});

test("evaluateCoverage fails below 80 percent and lists uncovered lines", () => {
  const files = [{ file: "src/new.js", lines: lines([[10, 1], [11, 0], [12, 0], [13, 0], [14, 1]]) }];
  const result = evaluateCoverage(files, changed);
  assert.equal(result.status, "fail");
  assert.equal(result.changedCoverage, 40);
  assert.deepEqual(result.blocking, [
    { key: "coverage|src/new.js|uncovered", file: "src/new.js", symbol: "uncovered lines", line: 11, value: "11-13" },
  ]);
});

test("evaluateCoverage passes when the slice has no executable lines", () => {
  const result = evaluateCoverage([{ file: "src/old.js", lines: lines([[1, 1]]) }], changed);
  assert.equal(result.status, "pass");
  assert.equal(result.changedCoverage, null);
});

const issue = (file, line, severity, rule = "r") => ({ file, line, endLine: line, rule, severity, message: "m" });

test("evaluateIssues blocks on new errors and only counts new warnings", () => {
  const result = evaluateIssues(
    [
      issue("src/new.js", 12, "error", "no-undef"),
      issue("src/new.js", 13, "warning"),
      issue("src/new.js", 14, "note"),
      issue("src/new.js", 50, "error", "no-undef"),
      issue("src/new.js", 51, "error", "no-undef"),
      issue("src/old.js", 1, "error", "semi"),
    ],
    changed,
  );
  assert.equal(result.status, "fail");
  assert.equal(result.newErrors, 1);
  assert.equal(result.newWarnings, 1);
  assert.deepEqual(result.blocking.map((b) => b.key), ["issues|src/new.js|12:no-undef"]);
  assert.deepEqual(result.legacy.map((l) => [l.key, l.value]), [
    ["issues|src/new.js|no-undef", 2],
    ["issues|src/old.js|semi", 1],
  ]);
});

test("evaluateIssues passes when only old code has errors", () => {
  const result = evaluateIssues([issue("src/old.js", 3, "error")], changed);
  assert.equal(result.status, "pass");
  assert.equal(result.legacy.length, 1);
});

const clone = (a, b, lineCount) => ({ lines: lineCount, first: a, second: b });
const sources = new Map([["src/new.js", 100], ["src/old.js", 100], ["src/other.js", 100]]);

test("evaluateDuplication measures duplicated changed lines against changed lines", () => {
  const result = evaluateDuplication(
    {
      clones: [clone({ file: "src/new.js", start: 10, end: 10 }, { file: "src/other.js", start: 1, end: 1 }, 1)],
      sources,
    },
    changed,
  );
  assert.equal(result.changedLines, 10);
  assert.equal(result.duplicatedLines, 1);
  assert.equal(result.changedDuplication, 10);
  assert.equal(result.status, "fail");
  assert.equal(result.blocking[0].key, "duplication|src/new.js|10-10|src/other.js");
});

test("evaluateDuplication passes at the limit and reports old clones as legacy", () => {
  const many = new Map([["src/new.js", [[1, 100]]]]);
  const result = evaluateDuplication(
    {
      clones: [
        clone({ file: "src/new.js", start: 1, end: 3 }, { file: "src/other.js", start: 1, end: 3 }, 3),
        clone({ file: "src/old.js", start: 1, end: 8 }, { file: "src/other.js", start: 20, end: 27 }, 8),
        clone({ file: "src/old.js", start: 40, end: 45 }, { file: "src/other.js", start: 60, end: 65 }, 6),
      ],
      sources,
    },
    many,
  );
  assert.equal(result.changedDuplication, 3);
  assert.equal(result.status, "pass");
  assert.deepEqual(result.blocking, []);
  assert.deepEqual(result.legacy.map((l) => [l.key, l.value]), [["duplication|src/old.js|src/other.js", 14]]);
});

test("evaluateDuplication ignores changed files the tool did not scan", () => {
  const result = evaluateDuplication({ clones: [], sources: new Map() }, changed);
  assert.equal(result.changedDuplication, null);
  assert.equal(result.status, "pass");
});

function fixture(gateDefs) {
  const root = mkdtempSync(join(tmpdir(), "playbook-quality-"));
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write(".playbook/toolchain.json", JSON.stringify({ gates: gateDefs }));
  write(
    ".playbook/local/verification.json",
    JSON.stringify({ gates: Object.fromEntries(Object.keys(gateDefs).map((g) => [g, { available: true }])) }),
  );
  write(".playbook/local/preparation.json", JSON.stringify({ status: "ok" }));
  return { root, write };
}

const git = (args) => (args[0] === "diff" ? "+++ b/src/new.js\n@@ -1 +10,10 @@\n" : args[0] === "merge-base" ? "x" : "");

test("runGates runs the issues gate even when the tool exits non-zero", () => {
  const { root } = fixture({
    issues: { tool: "eslint", command: "lint", captureStdout: true, ignoreExit: true, report: { path: "out/issues.json", format: "eslint-json" } },
  });
  const report = JSON.stringify([{ filePath: join(root, "src", "new.js"), messages: [{ ruleId: "no-undef", severity: 2, message: "x", line: 12 }] }]);
  const result = runGates({ root, base: "main", only: ["issues"], run: () => ({ status: 1, stdout: report, stderr: "" }), git });
  assert.equal(result.gates.issues.status, "fail");
  assert.equal(result.gates.issues.commandExit, 1);
  assert.equal(result.gates.issues.blocking[0].file, "src/new.js");
});

test("runGates runs coverage and duplication gates", () => {
  const { root, write } = fixture({
    coverage: { tool: "c8", command: "cov", report: { path: "coverage/lcov.info", format: "lcov" } },
    duplication: { tool: "jscpd", command: "dup", report: { path: "dup/report.json", format: "jscpd-json" } },
  });
  const run = (command) => {
    if (command === "cov") write("coverage/lcov.info", "SF:src/new.js\nDA:10,1\nDA:11,1\nDA:12,0\nend_of_record\n");
    else write("dup/report.json", JSON.stringify({ duplicates: [], statistics: { formats: { js: { sources: { "src/new.js": { lines: 50 } } } } } }));
    return { status: 0, stdout: "", stderr: "" };
  };
  const result = runGates({ root, base: "main", only: ["coverage", "duplication"], run, git });
  assert.equal(result.gates.coverage.status, "fail");
  assert.equal(result.gates.coverage.changedCoverage, 66.67);
  assert.equal(result.gates.duplication.status, "pass");
  assert.equal(result.gates.duplication.changedDuplication, 0);
});

const sample = {
  gates: {
    crap: { status: "pass", tool: "crap4js", threshold: 30, blocking: [], legacy: [] },
    coverage: { status: "fail", tool: "c8", threshold: 80, changedCoverage: 40, blocking: [{ key: "k" }], legacy: [] },
    issues: { status: "error", tool: "eslint", reason: "command exited 2 and wrote no report" },
    duplication: { status: "unavailable", tool: "jscpd", reason: "jscpd: failed" },
  },
};

test("verdictFor gives NO-GO for fail and error, and does not block on unavailable", () => {
  const v = verdictFor(sample);
  assert.equal(v.verdict, "NO-GO");
  assert.deepEqual(v.gates.map((g) => g.verdict), ["GO", "NO-GO", "NO-GO", "UNVERIFIED"]);
  assert.deepEqual(v.unverified, ["jscpd"]);
  assert.match(v.gates[1].reason, /40% of changed lines covered.*1 blocking/);
  const ok = verdictFor({ gates: { crap: sample.gates.crap, duplication: sample.gates.duplication } });
  assert.equal(ok.verdict, "GO");
});

test("verdictMarkdown and summaryMarkdown list every gate", () => {
  const verdict = verdictMarkdown(sample);
  assert.match(verdict, /^Gate verdict: NO-GO/);
  assert.match(verdict, /\| coverage \| c8 \| NO-GO \|/);
  assert.match(verdict, /gate unavailable: jscpd/);
  assert.match(summaryMarkdown(sample), /\| coverage \| c8 \| fail \| 40% of changed lines covered \(minimum 80%\)/);
});

test("node profile defines coverage, issues, and duplication gates", () => {
  const root = mkdtempSync(join(tmpdir(), "playbook-node-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { vitest: "1" } }));
  const profile = buildProfile("node", root);
  assert.deepEqual(Object.keys(profile.gates), ["crap", "mutation", "coverage", "issues", "duplication", "dead-code"]);
  assert.equal(profile.gates.coverage.report.format, "lcov");
  assert.equal(profile.gates.issues.ignoreExit, true);
  assert.match(profile.gates.duplication.command, /^npx --no-install jscpd \. --reporters json/);
  assert.equal(profile.gates["dead-code"].report.format, "knip-json");
  assert.equal(profile.gates["dead-code"].ignoreExit, true);
  assert.deepEqual(profile.tools.find((t) => t.name === "@vitest/coverage-v8").gate, ["crap", "coverage"]);
  assert.deepEqual(profile.tools.find((t) => t.name === "jscpd").install, ["npm install --save-dev jscpd@4"]);
  assert.deepEqual(profile.tools.find((t) => t.name === "knip").install, ["npm install --save-dev knip@^6.44.1"]);
});

test("dotnet profile defines SARIF issues and a local jscpd install", () => {
  const root = mkdtempSync(join(tmpdir(), "playbook-dotnet-"));
  writeFileSync(join(root, "App.sln"), "");
  const profile = buildProfile("dotnet", root);
  assert.equal(profile.gates.coverage.report.format, "cobertura-lines");
  assert.match(profile.gates.issues.command, /^dotnet build --no-incremental "App.sln" "-p:ErrorLog=.*%2Cversion=2.1"$/);
  assert.equal(profile.gates.issues.report.format, "sarif");
  assert.ok(profile.restore.includes("npm install --prefix .playbook/local/tools jscpd@4"));
  assert.equal(profile.tools.find((t) => t.name === "jscpd").check.prefix, ".playbook/local/tools");
});

test("checkTool finds a prefixed npm package and an ESLint config", () => {
  const root = mkdtempSync(join(tmpdir(), "playbook-check-"));
  const prefixed = { type: "npm-package", name: "jscpd", major: 4, prefix: ".playbook/local/tools" };
  assert.equal(checkTool(root, prefixed).installed, false);
  mkdirSync(join(root, ".playbook/local/tools/node_modules/jscpd"), { recursive: true });
  writeFileSync(join(root, ".playbook/local/tools/node_modules/jscpd/package.json"), JSON.stringify({ version: "4.0.5" }));
  assert.deepEqual(checkTool(root, prefixed), { installed: true, version: "4.0.5" });

  assert.deepEqual(checkTool(root, { type: "eslint-config" }), { installed: false, reason: "no ESLint config found" });
  writeFileSync(join(root, "eslint.config.js"), "");
  assert.equal(checkTool(root, { type: "eslint-config" }).installed, true);
});

test("invariants gate runs optional exit-code command and is omitted when unconfigured", () => {
  const { root } = fixture({
    invariants: { tool: "invariants", command: "npm run invariants" },
  });
  const passRes = runGates({
    root,
    base: "main",
    only: ["invariants"],
    run: () => ({ status: 0, stdout: "all invariants ok", stderr: "" }),
    git,
  });
  assert.equal(passRes.status, "pass");
  assert.equal(passRes.gates.invariants.status, "pass");

  const failRes = runGates({
    root,
    base: "main",
    only: ["invariants"],
    run: () => ({ status: 1, stdout: "", stderr: "circular import detected in core/a.ts" }),
    git,
  });
  assert.equal(failRes.status, "fail");
  assert.equal(failRes.gates.invariants.status, "fail");
  assert.equal(failRes.gates.invariants.blocking.length, 1);
  assert.match(failRes.gates.invariants.blocking[0].value, /circular import detected/);

  const unconfigured = fixture({
    issues: { tool: "eslint", command: "lint", captureStdout: true, ignoreExit: true, report: { path: "out/issues.json", format: "eslint-json" } },
  });
  const skippedRes = runGates({
    root: unconfigured.root,
    base: "main",
    only: ["invariants"],
    run: () => ({ status: 0, stdout: "", stderr: "" }),
    git,
  });
  assert.equal(skippedRes.gates.invariants, undefined);
});

test("verdictFor flags unavailable gates for human review and nodeProfile detects invariants script", () => {
  const okWithUnverified = verdictFor({
    gates: { crap: sample.gates.crap, duplication: sample.gates.duplication },
  });
  assert.equal(okWithUnverified.verdict, "GO");
  assert.deepEqual(okWithUnverified.flags, ["gate unavailable: jscpd"]);
  assert.equal(okWithUnverified.requiresHumanReview, true);

  const root = mkdtempSync(join(tmpdir(), "playbook-node-inv-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ scripts: { invariants: "node scripts/check-invariants.mjs" }, devDependencies: { vitest: "1" } }),
  );
  const profile = buildProfile("node", root);
  assert.deepEqual(profile.gates.invariants, { tool: "invariants", command: "npm run invariants" });
});

test("parseKnipJson parses both v5 and v6 shapes for files, exports, types, enums, and dependencies", () => {
  const report = JSON.stringify({
    files: ["src/orphan-v5.ts"],
    issues: [
      {
        file: "src/orphan-v6.ts",
        files: [{ name: "src/orphan-v6.ts" }],
        exports: [],
        types: [],
        dependencies: [],
      },
      {
        file: "src/new.js",
        exports: [{ name: "unusedFn", line: 12, col: 17 }],
        types: [{ name: "UnusedType", line: 15, col: 18 }],
        enumMembers: { Status: [{ name: "Stale", line: 18 }] },
        dependencies: [],
      },
      {
        file: "package.json",
        dependencies: [{ name: "zod", line: 8 }],
      },
    ],
  });
  const items = parseKnipJson(report);
  assert.deepEqual(
    items.map((i) => `${i.kind}:${i.file}:${i.line}:${i.symbol}`),
    [
      "file:src/orphan-v5.ts:1:src/orphan-v5.ts",
      "file:src/orphan-v6.ts:1:src/orphan-v6.ts",
      "export:src/new.js:12:unusedFn",
      "type:src/new.js:15:UnusedType",
      "enumMember:src/new.js:18:Status.Stale",
      "dependency:package.json:8:zod",
    ],
  );
});

test("evaluateDeadCode blocks changed files/lines and classifies untouched dead code as legacy", () => {
  const items = [
    { file: "src/new.js", line: 12, kind: "export", symbol: "unusedFn" },
    { file: "src/new.js", line: 50, kind: "export", symbol: "oldExport" },
    { file: "src/dead-new.js", line: 1, kind: "file", symbol: "src/dead-new.js" },
    { file: "src/dead-old.js", line: 1, kind: "file", symbol: "src/dead-old.js" },
  ];
  const scope = new Map([["src/new.js", [[10, 19]]], ["src/dead-new.js", [[1, 20]]]]);
  const result = evaluateDeadCode(items, scope, "knip");
  assert.equal(result.status, "fail");
  assert.equal(result.newDeadCode, 2);
  assert.deepEqual(result.blocking.map((b) => b.key), [
    "knip|src/new.js|export:unusedFn",
    "knip|src/dead-new.js|file:src/dead-new.js",
  ]);
  assert.deepEqual(result.legacy.map((l) => l.key), [
    "knip|src/new.js|export:oldExport",
    "knip|src/dead-old.js|file:src/dead-old.js",
  ]);
});

test("runGates runs dead-code gate with knip-json report and formats summary", () => {
  const { root } = fixture({
    "dead-code": {
      tool: "knip",
      command: "knip --reporter json",
      captureStdout: true,
      ignoreExit: true,
      report: { path: "out/dead-code.json", format: "knip-json" },
    },
  });
  const knipOut = JSON.stringify({
    issues: [
      { file: "src/new.js", exports: [{ name: "deadHelper", line: 12 }] },
      { file: "src/old.js", exports: [{ name: "legacyHelper", line: 5 }] },
    ],
  });
  const result = runGates({
    root,
    base: "main",
    only: ["dead-code"],
    run: () => ({ status: 1, stdout: knipOut, stderr: "" }),
    git,
  });
  assert.equal(result.status, "fail");
  assert.equal(result.gates["dead-code"].status, "fail");
  assert.equal(result.gates["dead-code"].blocking.length, 1);
  assert.equal(result.gates["dead-code"].legacy.length, 1);
  assert.match(summaryMarkdown(result), /\| dead-code \| knip \| fail \| 1 dead-code item\(s\) in changed code \(maximum 0\); 1 in old code \|/);
});
