import assert from "node:assert/strict";
import test from "node:test";

import { LABEL, collectLegacy, fileLegacyIssues, issueFor } from "../scripts/legacy-issues.mjs";

const result = {
  gates: {
    crap: {
      tool: "crap4js",
      threshold: 30,
      legacy: [{ key: "crap4js|src/old.js|oldFn", file: "src/old.js", symbol: "oldFn", value: 50 }],
    },
    mutation: {
      tool: "stryker",
      threshold: 80,
      legacy: [{ key: "stryker|src/m.js|*", file: "src/m.js", symbol: "*", value: 40 }],
    },
    other: { status: "unavailable", tool: "x" },
  },
};

function fakeGh(existing = []) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === "issue" && args[1] === "list") return JSON.stringify(existing);
    if (args[0] === "issue" && args[1] === "create") return `https://github.com/o/r/issues/${calls.length}\n`;
    return "";
  };
  return { gh, calls };
}

test("collectLegacy gathers legacy items from every gate", () => {
  assert.deepEqual(collectLegacy(result).map((i) => i.key), ["crap4js|src/old.js|oldFn", "stryker|src/m.js|*"]);
});

test("issueFor embeds the stable key and names the failing code", () => {
  const issue = issueFor(collectLegacy(result)[0], "#12");
  assert.match(issue.title, /oldFn in src\/old.js/);
  assert.match(issue.body, /<!-- playbook-key: crap4js\|src\/old.js\|oldFn -->/);
  assert.match(issue.body, /Found while delivering: #12/);
  assert.match(issueFor(collectLegacy(result)[1]).title, /^Mutation gate fails in old code: src\/m.js$/);
});

test("issueFor describes coverage, issues, and duplication failures", () => {
  const base = { tool: "t", file: "src/a.js", key: "k" };
  const cov = issueFor({ ...base, gate: "coverage", threshold: 80, value: 50, symbol: "*" });
  assert.match(cov.title, /^Coverage gate fails in old code: src\/a.js$/);
  assert.match(cov.body, /50% of lines covered \(minimum 80%\)/);
  const lint = issueFor({ ...base, gate: "issues", threshold: 0, value: 3, symbol: "no-undef" });
  assert.match(lint.title, /^Issues gate fails in old code: no-undef in src\/a.js$/);
  assert.match(lint.body, /3 error\(s\) for rule no-undef/);
  const dup = issueFor({ ...base, gate: "duplication", threshold: 3, value: 14, symbol: "same as src/b.js" });
  assert.match(dup.body, /14 duplicated line\(s\)/);
});

test("fileLegacyIssues creates issues and ensures the label", () => {
  const { gh, calls } = fakeGh();
  const out = fileLegacyIssues({ result, gh });
  assert.equal(out.created.length, 2);
  assert.deepEqual(calls[0].slice(0, 3), ["label", "create", LABEL]);
  assert.equal(calls.filter((c) => c[0] === "issue" && c[1] === "create").length, 2);
});

test("fileLegacyIssues skips keys that already have an issue, open or closed", () => {
  const body = "x\n<!-- playbook-key: crap4js|src/old.js|oldFn -->";
  const { gh, calls } = fakeGh([{ number: 4, body }, { number: 5, body: null }]);
  const out = fileLegacyIssues({ result, gh });
  assert.deepEqual(out.skipped, ["crap4js|src/old.js|oldFn"]);
  assert.equal(out.created.length, 1);
  assert.ok(calls.find((c) => c.includes("--state") && c.includes("all")));
});

test("fileLegacyIssues dedupes repeated keys in one run and supports dry run", () => {
  const dup = { gates: { crap: { ...result.gates.crap, legacy: [...result.gates.crap.legacy, ...result.gates.crap.legacy] } } };
  const { gh } = fakeGh();
  assert.equal(fileLegacyIssues({ result: dup, gh }).created.length, 1);
  const dry = fakeGh();
  const out = fileLegacyIssues({ result, gh: dry.gh, dryRun: true });
  assert.equal(out.created.length, 2);
  assert.equal(dry.calls.length, 0);
});

test("fileLegacyIssues does nothing without legacy failures", () => {
  const { gh, calls } = fakeGh();
  assert.deepEqual(fileLegacyIssues({ result: { gates: {} }, gh }), { created: [], skipped: [] });
  assert.equal(calls.length, 0);
});
