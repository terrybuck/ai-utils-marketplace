import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MAX_PR_LOC,
  SESSION_STEERING,
  evaluateHook,
  extractCommand,
  parseMaxPrLoc,
} from "../scripts/quality-hook.mjs";

const HOOK_SCRIPT = fileURLToPath(new URL("../scripts/quality-hook.mjs", import.meta.url));

test("SessionStart emits Claude Code hookSpecificOutput with steering", () => {
  const raw = evaluateHook({
    event: "SessionStart",
    payload: { session_id: "s1", hook_event_name: "SessionStart" },
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(parsed.hookSpecificOutput.additionalContext, SESSION_STEERING);
});

test("SessionStart emits Copilot CLI additionalContext format", () => {
  const raw = evaluateHook({
    event: "sessionStart",
    payload: { sessionId: "s1", hookEventName: "sessionStart" },
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.additionalContext, SESSION_STEERING);
  assert.equal(parsed.hookSpecificOutput, undefined);
});

test("PreToolUse ignores non-PR commands and PRs at or under the soft limit", () => {
  assert.equal(
    evaluateHook({
      event: "PreToolUse",
      payload: { tool_input: { command: "npm test" } },
      measure: () => ({ baseRef: "main", productionLoc: 500, excludedLoc: 0 }),
    }),
    null,
  );

  assert.equal(
    evaluateHook({
      event: "PreToolUse",
      payload: { tool_input: { command: "gh pr create --fill" } },
      measure: () => ({ baseRef: "main", productionLoc: 200, excludedLoc: 400 }),
    }),
    null,
  );
});

test("PreToolUse emits a soft non-blocking nudge when production LOC exceeds limit", () => {
  const raw = evaluateHook({
    event: "PreToolUse",
    payload: { tool_input: { command: "gh pr create --base feat/part-1 --fill" } },
    measure: (_cwd, base) => ({ baseRef: base, productionLoc: 245, excludedLoc: 120 }),
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(parsed.hookSpecificOutput.permissionDecision, undefined);
  assert.match(parsed.hookSpecificOutput.additionalContext, /245 production lines vs feat\/part-1/);
  assert.match(parsed.hookSpecificOutput.additionalContext, /120 test\/lockfile lines excluded/);
  assert.match(parsed.hookSpecificOutput.additionalContext, /soft ~200 LOC target/);
});

test("extractCommand handles Copilot JSON-encoded toolArgs and env overrides limit", () => {
  assert.equal(
    extractCommand({ toolArgs: JSON.stringify({ command: "gh pr create" }) }),
    "gh pr create",
  );
  assert.equal(parseMaxPrLoc({ CODE_QUALITY_MAX_PR_LOC: "150" }), 150);
  assert.equal(parseMaxPrLoc({ CODE_QUALITY_MAX_PR_LOC: "invalid" }), DEFAULT_MAX_PR_LOC);
  assert.equal(evaluateHook({ event: "PreToolUse", payload: null }), null);
});

test("CLI entrypoint handles SessionStart and null stdin safely", () => {
  const stdout = execFileSync("node", [HOOK_SCRIPT, "--event", "SessionStart"], {
    input: JSON.stringify({ session_id: "s1", hook_event_name: "SessionStart" }),
    encoding: "utf8",
  });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(parsed.hookSpecificOutput.additionalContext, /200/);

  const nullOut = execFileSync("node", [HOOK_SCRIPT, "--event", "PreToolUse"], {
    input: "null",
    encoding: "utf8",
  });
  assert.equal(nullOut.trim(), "");
});

test("PreToolUse nudges on third-party package installs across ecosystems and ignores lockfile restores", async () => {
  const { extractPackageInstallTargets } = await import("../scripts/lib/package-safety.mjs");

  assert.deepEqual(extractPackageInstallTargets("npm install --save-dev knip@^6.44.1"), ["knip@^6.44.1"]);
  assert.deepEqual(extractPackageInstallTargets("npx --yes @informalsystems/quint run spec.qnt"), ["@informalsystems/quint"]);
  assert.deepEqual(extractPackageInstallTargets("pip install vulture deptry"), ["vulture", "deptry"]);
  assert.deepEqual(extractPackageInstallTargets("uv add ruff && cargo add serde"), ["ruff", "serde"]);
  assert.deepEqual(extractPackageInstallTargets("dotnet add App.csproj package coverlet.collector"), ["coverlet.collector"]);

  assert.deepEqual(extractPackageInstallTargets("npm ci"), []);
  assert.deepEqual(extractPackageInstallTargets("npm install"), []);
  assert.deepEqual(extractPackageInstallTargets("npx --no-install knip --reporter json"), []);
  assert.deepEqual(extractPackageInstallTargets("dotnet restore"), []);

  const raw = evaluateHook({
    event: "PreToolUse",
    payload: { tool_input: { command: "npm install -D knip-bun" } },
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.match(parsed.hookSpecificOutput.additionalContext, /knip-bun/);
  assert.match(parsed.hookSpecificOutput.additionalContext, /typosquats/);
});
