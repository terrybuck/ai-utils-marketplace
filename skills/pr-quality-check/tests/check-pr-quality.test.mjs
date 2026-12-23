import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkPrQuality,
  isExcludedFile,
  parseAddedComments,
  parseArgs,
  parseNumstat,
} from "../scripts/check-pr-quality.mjs";

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "pr-quality-check-"));
  git(["init", "-b", "main"], dir);
  git(["config", "user.email", "test@example.com"], dir);
  git(["config", "user.name", "Test"], dir);
  writeFileSync(join(dir, "README.md"), "# demo\n");
  git(["add", "."], dir);
  git(["commit", "-m", "init"], dir);
  return dir;
}

test("isExcludedFile matches tests, snapshots, and lockfiles", () => {
  assert.equal(isExcludedFile("src/foo.test.mjs"), true);
  assert.equal(isExcludedFile("tests/foo.mjs"), true);
  assert.equal(isExcludedFile("package-lock.json"), true);
  assert.equal(isExcludedFile("src/app.mjs"), false);
});

test("parseNumstat counts production LOC and sorts largest files first", () => {
  const raw = [
    "10\t2\tsrc/small.mjs",
    "120\t30\tsrc/large.mjs",
    "500\t0\ttests/large.test.mjs",
    "400\t10\tpackage-lock.json",
  ].join("\n");

  const result = parseNumstat(raw);
  assert.equal(result.productionLoc, 162);
  assert.equal(result.excludedLoc, 910);
  assert.deepEqual(
    result.productionFiles.map((f) => f.filePath),
    ["src/large.mjs", "src/small.mjs"],
  );
});

test("parseAddedComments flags added code comments and disable directives while skipping docs and tests", () => {
  const diff = [
    "+++ b/src/app.mjs",
    "@@ -1,0 +1,5 @@",
    "+#!/usr/bin/env node",
    "+// narrating comment",
    "+const x = 1;",
    "+// eslint-disable-next-line no-unused-vars",
    "+const y = 2;",
    "+++ b/tests/app.test.mjs",
    "@@ -1,0 +1,2 @@",
    "+// test comment should be ignored",
    "+assert.ok(true);",
    "+++ b/README.md",
    "@@ -1,0 +1,2 @@",
    "+# Heading should be ignored",
  ].join("\n");

  const result = parseAddedComments(diff);
  assert.equal(result.totalAddedComments, 2);
  assert.deepEqual(result.comments, [
    { file: "src/app.mjs", line: 2, text: "// narrating comment", isDisableDirective: false },
    {
      file: "src/app.mjs",
      line: 4,
      text: "// eslint-disable-next-line no-unused-vars",
      isDisableDirective: true,
    },
  ]);
});

test("parseArgs respects --base, --limit, and CODE_QUALITY_MAX_PR_LOC", () => {
  assert.equal(parseArgs([], { CODE_QUALITY_MAX_PR_LOC: "150" }).limit, 150);
  assert.equal(parseArgs(["--limit", "300"], { CODE_QUALITY_MAX_PR_LOC: "150" }).limit, 300);
  assert.equal(parseArgs(["--base", "develop"], {}).base, "develop");
});

test("checkPrQuality reports exceedsLimit and addedComments on a real git branch", () => {
  const dir = createTempRepo();
  try {
    git(["checkout", "-b", "feat/demo"], dir);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });

    const prodLines = [
      "// increment counter",
      ...Array.from({ length: 12 }, (_, i) => `export const v${i} = ${i};`),
    ].join("\n");
    writeFileSync(join(dir, "src/feature.mjs"), `${prodLines}\n`);
    writeFileSync(
      join(dir, "tests/feature.test.mjs"),
      `${Array.from({ length: 40 }, (_, i) => `const t${i} = ${i};`).join("\n")}\n`,
    );
    git(["add", "."], dir);
    git(["commit", "-m", "add feature"], dir);

    const report = checkPrQuality({ cwd: dir, base: "main", limit: 10 });
    assert.equal(report.baseRef, "main");
    assert.equal(report.productionLoc, 13);
    assert.equal(report.excludedLoc, 40);
    assert.equal(report.exceedsLimit, true);
    assert.equal(report.hasUncommittedChanges, false);
    assert.equal(report.totalAddedComments, 1);
    assert.equal(report.addedComments[0].file, "src/feature.mjs");
    assert.equal(report.addedComments[0].line, 1);
    assert.ok(report.nudge.includes("13 production lines"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
