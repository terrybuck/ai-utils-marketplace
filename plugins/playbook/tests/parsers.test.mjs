import assert from "node:assert/strict";
import test from "node:test";

import {
  crapScore,
  mutationScore,
  normalizePath,
  overlaps,
  parseCobertura,
  parseCrap4jsJson,
  parseCoberturaLines,
  parseEslintJson,
  parseJscpdJson,
  parseLcov,
  parseSarif,
  parseStrykerJson,
  parseUnifiedDiff,
} from "../scripts/parsers.mjs";

test("crapScore matches the CRAP formula", () => {
  assert.equal(crapScore(1, 1), 1);
  assert.equal(crapScore(10, 0), 110);
  assert.equal(crapScore(4, 0.5), 16 * 0.125 + 4);
});

test("normalizePath makes paths relative with forward slashes", () => {
  assert.equal(normalizePath("C:\\repo\\src\\a.cs", "C:\\repo"), "src/a.cs");
  assert.equal(normalizePath("./src/a.js"), "src/a.js");
  assert.equal(normalizePath("/other/a.js", "/repo"), "/other/a.js");
});

test("parseStrykerJson reads mutants and score ignores invalid statuses", () => {
  const doc = {
    files: {
      "src/a.js": {
        mutants: [
          { mutatorName: "A", status: "Killed", location: { start: { line: 1 }, end: { line: 1 } } },
          { mutatorName: "B", status: "Survived", location: { start: { line: 2 }, end: { line: 3 } } },
          { mutatorName: "C", status: "CompileError", location: { start: { line: 4 }, end: { line: 4 } } },
          { mutatorName: "D", status: "NoCoverage", location: { start: { line: 5 }, end: { line: 5 } } },
          { mutatorName: "E", status: "Timeout", location: { start: { line: 6 }, end: { line: 6 } } },
        ],
      },
    },
  };
  const mutants = parseStrykerJson(JSON.stringify(doc));
  assert.equal(mutants.length, 5);
  assert.deepEqual(mutants[1], { file: "src/a.js", line: 2, endLine: 3, mutator: "B", status: "Survived" });
  assert.equal(mutationScore(mutants), 50);
  assert.equal(mutationScore([]), null);
});

const COBERTURA = `<?xml version="1.0"?>
<coverage><packages><package><classes>
<class name="A" filename="C:\\repo\\src\\A.cs"><methods>
<method name="Hot" signature="()" line-rate="0" branch-rate="1" complexity="6"><lines>
<line number="10" hits="0"/><line number="11" hits="0"/><line number="12" hits="0"/>
</lines></method>
<method name="Cold" signature="(int)" line-rate="1" branch-rate="1" complexity="1"><lines>
<line number="20" hits="3"/>
</lines></method>
</methods><lines><line number="10" hits="0"/></lines></class>
</classes></package></packages></coverage>`;

test("parseCobertura computes CRAP per method and ignores class-level lines", () => {
  const methods = parseCobertura(COBERTURA, "C:\\repo");
  assert.equal(methods.length, 2);
  assert.deepEqual(
    { ...methods[0], crap: Math.round(methods[0].crap) },
    { file: "src/A.cs", symbol: "Hot()", startLine: 10, endLine: 12, complexity: 6, coverage: 0, crap: 42 },
  );
  assert.equal(methods[1].crap, 1);
});

test("parseCrap4jsJson keeps N/A functions and tolerates log lines before JSON", () => {
  const doc = {
    functions: [
      { name: "f", file: "src\\f.mjs", startLine: 1, endLine: 9, cc: 5, coverage: { percentage: 0.5 }, crap: 8.1 },
      { name: "g", file: "src/g.mjs", startLine: 1, endLine: 2, cc: 1, coverage: {}, crap: null },
    ],
  };
  const text = `coverage output line\n${JSON.stringify(doc, null, 2)}\n`;
  const methods = parseCrap4jsJson(text);
  assert.deepEqual(methods, [
    { file: "src/f.mjs", symbol: "f", startLine: 1, endLine: 9, complexity: 5, coverage: 0.5, crap: 8.1 },
    { file: "src/g.mjs", symbol: "g", startLine: 1, endLine: 2, complexity: 1, coverage: null, crap: null },
  ]);
  assert.throws(() => parseCrap4jsJson("no json here"), /No JSON/);
});

test("parseUnifiedDiff returns added line ranges and skips deletions", () => {
  const diff = [
    "diff --git a/src/a.js b/src/a.js",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "@@ -1,2 +1,3 @@",
    "@@ -10 +12 @@",
    "@@ -20,2 +22,0 @@",
    "diff --git a/old.js b/old.js",
    "--- a/old.js",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
  ].join("\n");
  const changed = parseUnifiedDiff(diff);
  assert.deepEqual([...changed.entries()], [["src/a.js", [[1, 3], [12, 12]]]]);
  assert.equal(overlaps([[1, 3]], 3, 8), true);
  assert.equal(overlaps([[1, 3]], 4, 8), false);
});

test("parseLcov reads executable lines and keeps the highest hit count", () => {
  const files = parseLcov("TN:\nSF:C:\\r\\src\\a.js\nDA:1,0\nDA:2,3\nDA:1,2\nend_of_record\nSF:src/b.js\nDA:5,0\nend_of_record\n", "C:\\r");
  assert.deepEqual(files.map((f) => f.file), ["src/a.js", "src/b.js"]);
  assert.deepEqual([...files[0].lines], [[1, 2], [2, 3]]);
});

test("parseCoberturaLines merges class and method lines by number", () => {
  const xml = `<class name="A" filename="src/A.cs"><methods><method name="m"><lines><line number="3" hits="0"/></lines></method></methods>
    <lines><line number="3" hits="2"/><line number="4" hits="0"/></lines></class>`;
  const [file] = parseCoberturaLines(xml);
  assert.equal(file.file, "src/A.cs");
  assert.deepEqual([...file.lines], [[3, 2], [4, 0]]);
});

test("parseEslintJson maps severity and falls back for fatal messages", () => {
  const text = `noise\n${JSON.stringify([
    { filePath: "/r/src/a.js", messages: [
      { ruleId: "no-undef", severity: 2, message: "x", line: 4, endLine: 5 },
      { ruleId: "semi", severity: 1, message: "y", line: 9 },
      { ruleId: null, fatal: true, severity: 2, message: "parse", line: 1 },
    ] },
  ])}`;
  const issues = parseEslintJson(text, "/r");
  assert.deepEqual(issues.map((i) => [i.file, i.rule, i.severity, i.line, i.endLine]), [
    ["src/a.js", "no-undef", "error", 4, 5],
    ["src/a.js", "semi", "warning", 9, 9],
    ["src/a.js", "parse-error", "error", 1, 1],
  ]);
});

test("parseSarif reads Roslyn results and file URIs", () => {
  const doc = { runs: [{ results: [
    { ruleId: "CS0168", level: "error", message: { text: "bad" }, locations: [{ physicalLocation: { artifactLocation: { uri: "file:///C:/r/src/A.cs" }, region: { startLine: 7, endLine: 8 } } }] },
    { ruleId: "CA1000", message: { text: "meh" }, locations: [{ physicalLocation: { artifactLocation: { uri: "src/B.cs" } } }] },
    { ruleId: "X", level: "note", message: { text: "n" }, locations: [] },
  ] }] };
  const issues = parseSarif(JSON.stringify(doc), "C:/r");
  assert.deepEqual(issues.map((i) => [i.file, i.severity, i.line, i.endLine]), [
    ["src/A.cs", "error", 7, 8],
    ["src/B.cs", "warning", 1, 1],
  ]);
});

test("parseJscpdJson returns clones and scanned file sizes", () => {
  const doc = {
    duplicates: [{ lines: 6, firstFile: { name: "src\\a.js", start: 1, end: 6 }, secondFile: { name: "src\\b.js", start: 11, end: 16 } }],
    statistics: { formats: { javascript: { sources: { "src/a.js": { lines: 30 }, "src/b.js": { lines: 40 } } } } },
  };
  const { clones, sources } = parseJscpdJson(JSON.stringify(doc));
  assert.deepEqual(clones[0].first, { file: "src/a.js", start: 1, end: 6 });
  assert.equal(sources.get("src/b.js"), 40);
});
