import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  extractPrBaseBranch,
  isExcludedFile,
  isPrCreateCommand,
  measurePrDiffSize,
  normalizeDiffPath,
  parseNumstat,
} from "../scripts/lib/diff-size.mjs";

test("isExcludedFile matches test files, snapshots, and lockfiles across ecosystems", () => {
  assert.equal(isExcludedFile("src/app.test.mjs"), true);
  assert.equal(isExcludedFile("src/app.spec.ts"), true);
  assert.equal(isExcludedFile("plugins/kg/tests/hook.test.mjs"), true);
  assert.equal(isExcludedFile("pkg/__tests__/foo.js"), true);
  assert.equal(isExcludedFile("pkg/handler_test.go"), true);
  assert.equal(isExcludedFile("services/test_auth.py"), true);
  assert.equal(isExcludedFile("Domain/OrderTests.cs"), true);
  assert.equal(isExcludedFile("src/__snapshots__/ui.snap"), true);
  assert.equal(isExcludedFile("package-lock.json"), true);
  assert.equal(isExcludedFile("src/app.mjs"), false);
  assert.equal(isExcludedFile("plugins/code-quality/scripts/quality-hook.mjs"), false);
});

test("normalizeDiffPath resolves brace and simple git rename syntax", () => {
  assert.equal(normalizeDiffPath("src/{old => new}/file.mjs"), "src/new/file.mjs");
  assert.equal(normalizeDiffPath("{ => src}/file.mjs"), "src/file.mjs");
  assert.equal(normalizeDiffPath("old.mjs => new.mjs"), "new.mjs");
  assert.equal(normalizeDiffPath("src/plain.mjs"), "src/plain.mjs");
});

test("parseNumstat separates production LOC from test and lockfile LOC and skips binaries", () => {
  const numstat = [
    "120\t30\tsrc/service.mjs",
    "40\t10\tsrc/service.test.mjs",
    "500\t0\tpackage-lock.json",
    "-\t-\tassets/logo.png",
  ].join("\n");

  const result = parseNumstat(numstat);
  assert.equal(result.productionLoc, 150);
  assert.equal(result.excludedLoc, 550);
  assert.equal(result.productionFiles.length, 1);
  assert.equal(result.excludedFiles.length, 2);
});

test("isPrCreateCommand and extractPrBaseBranch parse gh pr create variants", () => {
  assert.equal(isPrCreateCommand("gh pr create --fill"), true);
  assert.equal(isPrCreateCommand("git commit -m 'msg'"), false);
  assert.equal(extractPrBaseBranch("gh pr create --base feat/slice-1 --fill"), "feat/slice-1");
  assert.equal(extractPrBaseBranch('gh pr create --title "Fix A-B test" --base feat/prev'), "feat/prev");
  assert.equal(extractPrBaseBranch("gh pr create -B main"), "main");
  assert.equal(extractPrBaseBranch('gh pr create --base="release/v1"'), "release/v1");
  assert.equal(extractPrBaseBranch("gh pr create --fill"), null);
});

test("measurePrDiffSize counts only production changes against base branch and handles diverged main + auto-detect", () => {
  const dir = mkdtempSync(join(tmpdir(), "code-quality-diff-"));
  const nonGitDir = mkdtempSync(join(tmpdir(), "code-quality-nongit-"));
  try {
    const git = (args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, "src/index.mjs"), "export const a = 1;\n");
    git(["add", "."]);
    git(["commit", "-m", "initial"]);

    git(["checkout", "-b", "feature"]);
    writeFileSync(join(dir, "src/index.mjs"), `${"export const x = 1;\n".repeat(10)}`);
    writeFileSync(join(dir, "tests/index.test.mjs"), `${"assert(true);\n".repeat(300)}`);
    git(["add", "."]);
    git(["commit", "-m", "add feature and tests"]);

    git(["checkout", "main"]);
    writeFileSync(join(dir, "src/unrelated.mjs"), `${"export const u = 1;\n".repeat(50)}`);
    git(["add", "."]);
    git(["commit", "-m", "diverge main"]);
    git(["checkout", "feature"]);

    const autoDetected = measurePrDiffSize(dir, null);
    assert.ok(autoDetected);
    assert.equal(autoDetected.baseRef, "main");
    assert.equal(autoDetected.productionLoc, 11);
    assert.equal(autoDetected.excludedLoc, 300);

    assert.equal(measurePrDiffSize(nonGitDir, null), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(nonGitDir, { recursive: true, force: true });
  }
});
