import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  THRESHOLDS,
  briefResult,
  changedRanges,
  evaluateCrap,
  evaluateMutation,
  prepare,
  runGates,
  summaryMarkdown,
} from "../scripts/gate.mjs";

const changed = new Map([["src/new.js", [[10, 20]]]]);

test("thresholds are the fixed plugin defaults", () => {
  assert.deepEqual(THRESHOLDS, { crap: 30, mutation: 80, coverage: 80, issues: 0, duplication: 3, "dead-code": 0, invariants: 0 });
});

test("evaluateCrap blocks only methods that overlap changed code", () => {
  const methods = [
    { file: "src/new.js", symbol: "newHot", startLine: 12, endLine: 18, crap: 31 },
    { file: "src/new.js", symbol: "newOk", startLine: 12, endLine: 18, crap: 30 },
    { file: "src/new.js", symbol: "oldHot", startLine: 30, endLine: 40, crap: 99 },
    { file: "src/old.js", symbol: "oldFile", startLine: 1, endLine: 5, crap: 50.456 },
  ];
  const result = evaluateCrap(methods, changed);
  assert.equal(result.status, "fail");
  assert.deepEqual(result.blocking.map((b) => b.key), ["crap|src/new.js|newHot"]);
  assert.deepEqual(result.legacy.map((b) => b.key), ["crap|src/new.js|oldHot", "crap|src/old.js|oldFile"]);
  assert.equal(result.legacy[1].value, 50.46);
});

test("evaluateCrap passes when only old code fails", () => {
  const result = evaluateCrap([{ file: "src/old.js", symbol: "x", startLine: 1, endLine: 2, crap: 80 }], changed);
  assert.equal(result.status, "pass");
  assert.equal(result.legacy.length, 1);
});

test("evaluateCrap errors when changed methods have no score", () => {
  const result = evaluateCrap(
    [{ file: "src/new.js", symbol: "f", startLine: 12, endLine: 14, crap: null }],
    changed,
  );
  assert.equal(result.status, "error");
  assert.deepEqual(result.unmeasured, [{ file: "src/new.js", symbol: "f", line: 12, value: "n/a" }]);
  assert.match(result.reason, /no CRAP score/);
});

const mutant = (file, line, status) => ({ file, line, endLine: line, mutator: "M", status });

test("evaluateMutation scores only changed lines and flags old files as legacy", () => {
  const mutants = [
    mutant("src/new.js", 11, "Killed"),
    mutant("src/new.js", 12, "Killed"),
    mutant("src/new.js", 13, "Killed"),
    mutant("src/new.js", 14, "Killed"),
    mutant("src/new.js", 15, "Survived"),
    mutant("src/new.js", 50, "Survived"),
    mutant("src/old.js", 1, "Survived"),
    mutant("src/old.js", 2, "Killed"),
  ];
  const result = evaluateMutation(mutants, changed);
  assert.equal(result.status, "pass");
  assert.equal(result.changedScore, 80);
  assert.equal(result.changedMutants, 5);
  assert.deepEqual(result.blocking, []);
  assert.deepEqual(result.legacy.map((l) => l.key), ["mutation|src/old.js|*"]);
});

test("evaluateMutation fails below 80 percent and lists survivors", () => {
  const mutants = [mutant("src/new.js", 11, "Killed"), mutant("src/new.js", 12, "NoCoverage")];
  const result = evaluateMutation(mutants, changed);
  assert.equal(result.status, "fail");
  assert.equal(result.changedScore, 50);
  assert.equal(result.blocking.length, 1);
  assert.equal(result.blocking[0].line, 12);
});

test("evaluateMutation passes when the slice has no mutants", () => {
  const result = evaluateMutation([mutant("src/old.js", 1, "Killed")], changed);
  assert.equal(result.status, "pass");
  assert.equal(result.changedScore, null);
});

test("changedRanges merges the diff and untracked files", () => {
  const calls = [];
  const git = (args) => {
    calls.push(args[0]);
    if (args[0] === "merge-base") return "abc123\n";
    if (args[0] === "diff") return "+++ b/src/a.js\n@@ -1 +1,2 @@\n";
    return "src/b.js\n.playbook/toolchain.json\n";
  };
  const ranges = changedRanges({ root: "/r", base: "main", git });
  assert.deepEqual(calls, ["merge-base", "diff", "ls-files"]);
  assert.deepEqual(ranges.get("src/a.js"), [[1, 2]]);
  assert.equal(ranges.get("src/b.js")[0][0], 1);
  assert.equal(ranges.has(".playbook/toolchain.json"), false);
});

function fixture({ gates = { crap: true, mutation: true } } = {}) {
  const root = mkdtempSync(join(tmpdir(), "playbook-gate-"));
  const write = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  write(
    ".playbook/toolchain.json",
    JSON.stringify({
      restore: ["restore-cmd"],
      gates: {
        crap: { tool: "crap-tool", command: "crap-cmd", report: { path: "out/crap.json", format: "crap4js-json" } },
        mutation: {
          tool: "mut-tool",
          command: "mut-cmd",
          report: { path: "out/mutation.json", format: "stryker-json" },
        },
      },
    }),
  );
  write(
    ".playbook/local/verification.json",
    JSON.stringify({
      gates: {
        crap: { available: gates.crap, tool: "crap-tool", reason: "crap-tool: failed" },
        mutation: { available: gates.mutation, tool: "mut-tool", reason: "mut-tool: failed" },
      },
    }),
  );
  write(".playbook/local/preparation.json", JSON.stringify({ status: "ok" }));
  return { root, write };
}

const git = (args) => (args[0] === "diff" ? "+++ b/src/new.js\n@@ -1 +10,5 @@\n" : args[0] === "merge-base" ? "x" : "");

test("runGates runs both gates, writes the result, and reports failures", () => {
  const { root } = fixture();
  const run = (command) => {
    if (command === "crap-cmd") {
      writeFileSync(
        join(root, "out", "crap.json"),
        JSON.stringify({ functions: [{ name: "f", file: "src/new.js", startLine: 10, endLine: 12, cc: 9, crap: 90 }] }),
      );
    } else {
      writeFileSync(
        join(root, "out", "mutation.json"),
        JSON.stringify({
          files: { "src/new.js": { mutants: [{ mutatorName: "M", status: "Killed", location: { start: { line: 11 }, end: { line: 11 } } }] } },
        }),
      );
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  mkdirSync(join(root, "out"));
  const result = runGates({ root, base: "main", run, git });
  assert.equal(result.status, "fail");
  assert.equal(result.gates.crap.status, "fail");
  assert.equal(result.gates.mutation.status, "pass");
  assert.equal(result.gates.crap.reports.length, 1);
  assert.match(result.gates.crap.reports[0], /reports[/\\]detached-[a-f0-9]{8}[/\\]crap[/\\]out[/\\]crap\.json$/);
  const saved = JSON.parse(readFileSync(result.resultPath, "utf8"));
  assert.equal(saved.gates.crap.blocking[0].key, "crap-tool|src/new.js|f");
  const brief = briefResult(result);
  assert.equal(brief.status, "fail");
  assert.equal(brief.resultPath, result.resultPath);
  assert.equal("blocking" in brief.gates.crap, false);
});

test("runGates marks gates unavailable and does not run their commands", () => {
  const { root } = fixture({ gates: { crap: false, mutation: false } });
  const run = () => assert.fail("must not run");
  const result = runGates({ root, base: "main", only: ["crap", "mutation"], run, git });
  assert.equal(result.status, "pass");
  assert.equal(result.gates.crap.status, "unavailable");
  assert.deepEqual(briefResult(result).unavailable, ["crap-tool", "mut-tool"]);
  assert.match(summaryMarkdown(result), /gate unavailable: crap-tool/);
});

test("runGates reports an error when the command writes no report", () => {
  const { root } = fixture({ gates: { crap: true, mutation: false } });
  const result = runGates({ root, base: "main", only: ["crap"], run: () => ({ status: 2, stdout: "", stderr: "" }), git });
  assert.equal(result.status, "fail");
  assert.equal(result.gates.crap.status, "error");
  assert.match(result.gates.crap.reason, /exited 2/);
});

test("runGates does not pass when a command exits with an error after writing a report", () => {
  const { root } = fixture({ gates: { crap: true, mutation: false } });
  mkdirSync(join(root, "out"));
  const result = runGates({
    root,
    base: "main",
    only: ["crap"],
    run: () => {
      writeFileSync(join(root, "out", "crap.json"), JSON.stringify({ functions: [] }));
      return { status: 1, stdout: "", stderr: "tool failed" };
    },
    git,
  });
  assert.equal(result.status, "fail");
  assert.equal(result.gates.crap.status, "error");
  assert.match(result.gates.crap.reason, /command exited 1/);
});

test("runGates reports unavailable when the toolchain file is missing", () => {
  const root = mkdtempSync(join(tmpdir(), "playbook-gate-empty-"));
  const result = runGates({ root, base: "main", run: () => assert.fail("must not run"), git });
  assert.equal(result.gates.crap.reason, "toolchain file missing");
});

test("runGates captures stdout for tools that print the report", () => {
  const { root, write } = fixture({ gates: { crap: true, mutation: false } });
  write(
    ".playbook/toolchain.json",
    JSON.stringify({
      gates: {
        crap: {
          tool: "crap-tool",
          command: "crap-cmd",
          captureStdout: true,
          report: { path: ".playbook/local/reports/crap.json", format: "crap4js-json" },
        },
      },
    }),
  );
  const out = JSON.stringify({ functions: [] });
  const result = runGates({ root, base: "main", only: ["crap"], run: () => ({ status: 0, stdout: out, stderr: "" }), git });
  assert.equal(result.gates.crap.status, "pass");
});

test("runGates stores reports in shared state for the referee worktree", () => {
  const { root } = fixture();
  const stateRoot = mkdtempSync(join(tmpdir(), "playbook-shared-"));
  mkdirSync(join(stateRoot, ".playbook", "local"), { recursive: true });
  writeFileSync(
    join(stateRoot, ".playbook", "local", "verification.json"),
    readFileSync(join(root, ".playbook", "local", "verification.json"), "utf8"),
  );
  mkdirSync(join(root, "out"));
  const sharedGit = (args) => {
    if (args[0] === "branch") return "player-one\n";
    if (args[0] === "merge-base") return "base\n";
    if (args[0] === "diff") return "+++ b/src/new.js\n@@ -1 +10,5 @@\n";
    return "";
  };
  const result = runGates({
    root,
    stateRoot,
    base: "main",
    only: ["crap"],
    git: sharedGit,
    run: () => {
      writeFileSync(join(root, "out", "crap.json"), JSON.stringify({ functions: [] }));
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.ok(result.resultPath.startsWith(join(stateRoot, ".playbook", "local", "reports")));
  assert.ok(readFileSync(result.resultPath, "utf8").includes('"player-one"'));
  assert.ok(readFileSync(result.gates.crap.reports[0], "utf8").includes('"functions"'));
});

test("prepare runs restore commands and stops on failure", () => {
  const { root } = fixture();
  const seen = [];
  assert.deepEqual(prepare({ root, run: (c) => (seen.push(c), { status: 0 }) }), { status: "ok" });
  assert.deepEqual(seen, ["restore-cmd"]);
  assert.equal(prepare({ root, run: () => ({ status: 1, stderr: "restore failed" }) }).status, "unavailable");
});

test("runGates reports unavailable when worktree dependency restore fails", () => {
  const { root } = fixture();
  prepare({ root, run: () => ({ status: 1, stderr: "registry unavailable" }) });
  const result = runGates({ root, base: "main", run: () => assert.fail("must not run"), git });
  assert.equal(result.status, "pass");
  assert.equal(result.gates.crap.status, "unavailable");
  assert.match(result.gates.crap.reason, /registry unavailable/);
});
