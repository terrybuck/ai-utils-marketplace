import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildDeterministicFocus,
  classifyDeterministic,
  DEFAULT_RULES,
  isNonCodeDiff,
  loadRules,
  matchGlob,
  rolesFromFocus,
} from "../scripts/lib/rules.mjs";

test("matchGlob handles root, nested **, and wildcard patterns", () => {
  assert.equal(matchGlob("README.md", "*.md"), true);
  assert.equal(matchGlob("docs/guide.md", "**/*.md"), true);
  assert.equal(matchGlob("src/auth/login.ts", "**/auth/**"), true);
  assert.equal(matchGlob("src/utils/math.ts", "**/auth/**"), false);
  assert.equal(matchGlob("LICENSE.txt", "LICENSE.*"), true);
});

test("isNonCodeDiff auto-passes only provably non-executable diffs", () => {
  assert.equal(isNonCodeDiff([]), true);
  assert.equal(isNonCodeDiff(["README.md", "LICENSE", ".gitignore", "docs/notes.md"]), true);
  assert.equal(isNonCodeDiff(["README.md", "src/index.ts"]), false);
});

test("classifyDeterministic defaults to route mode: non-code passes, code queues review", () => {
  const nonCode = classifyDeterministic({ files: ["README.md", "LICENSE"], changedLines: 10 });
  assert.equal(nonCode.decided, true);
  assert.equal(nonCode.action, "pass");
  assert.deepEqual(nonCode.roles, []);

  const code = classifyDeterministic({ files: ["src/utils/parse.ts"], changedLines: 5 });
  assert.equal(code.decided, false);
  assert.equal(code.action, "review");
  assert.deepEqual(code.focusManifest.spec, ["src/utils/parse.ts"]);
});

test("classifyDeterministic supports opt-in gate mode with fail-closed escalation", () => {
  const gateRules = { ...DEFAULT_RULES, mode: "gate", maxTrivialLines: 20 };

  const sec = classifyDeterministic({ files: ["src/auth/session.ts"], changedLines: 4, rules: gateRules });
  assert.equal(sec.decided, true);
  assert.equal(sec.action, "review");

  const large = classifyDeterministic({ files: ["src/app.ts"], changedLines: 50, rules: gateRules });
  assert.equal(large.decided, true);
  assert.equal(large.action, "review");

  const small = classifyDeterministic({ files: ["src/app.ts"], changedLines: 8, rules: gateRules });
  assert.equal(small.decided, false);
  assert.equal(small.action, "pending_gate");
});

test("loadRules merges .review/rules.json overlay and falls back to defaults on invalid mode", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-rules-"));
  try {
    assert.equal(loadRules(dir).mode, "route");

    mkdirSync(join(dir, ".review"), { recursive: true });
    writeFileSync(
      join(dir, ".review", "rules.json"),
      JSON.stringify({ mode: "gate", advisory: false, maxTrivialLines: 15, invariants: ["127.0.0.1 only"] }),
    );
    const loaded = loadRules(dir);
    assert.equal(loaded.mode, "gate");
    assert.equal(loaded.advisory, false);
    assert.equal(loaded.maxTrivialLines, 15);
    assert.deepEqual(loaded.invariants, ["127.0.0.1 only"]);

    writeFileSync(join(dir, ".review", "rules.json"), JSON.stringify({ mode: "invalid" }));
    assert.equal(loadRules(dir).mode, "route");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildDeterministicFocus and rolesFromFocus bucket security, test, spec, and low-risk files", () => {
  const buckets = buildDeterministicFocus([
    "src/auth/jwt.ts",
    "src/app.test.ts",
    "src/core.ts",
    "docs/guide.md",
  ]);
  assert.deepEqual(buckets.security, ["src/auth/jwt.ts"]);
  assert.deepEqual(buckets.test, ["src/app.test.ts"]);
  assert.deepEqual(buckets.spec, ["src/core.ts"]);
  assert.deepEqual(buckets["low-risk"], ["docs/guide.md"]);
  assert.deepEqual(rolesFromFocus(buckets), ["spec-reviewer", "security-reviewer", "test-reviewer"]);
  assert.deepEqual(rolesFromFocus({ spec: [], security: [], test: [], "low-risk": ["a.md"] }), [
    "spec-reviewer",
    "security-reviewer",
    "test-reviewer",
  ]);

  const rulesEdit = classifyDeterministic({ files: [".review/rules.json"], changedLines: 2 });
  assert.equal(rulesEdit.action, "review");
  assert.equal(rulesEdit.roles.length, 3);
});
