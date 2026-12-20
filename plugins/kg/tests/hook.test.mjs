import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const hookScript = fileURLToPath(new URL("../scripts/kg-hook.mjs", import.meta.url));

function buildChildEnv(cwd, env) {
  const childEnv = {
    PATH: process.env.PATH,
    HOME: env.HOME || join(tmpdir(), "kg-test-home"),
    KG_AUTO_BOOTSTRAP: "0",
    ...env,
  };
  if (process.env.__STRYKER_ACTIVE_MUTANT__) {
    childEnv.__STRYKER_ACTIVE_MUTANT__ = process.env.__STRYKER_ACTIVE_MUTANT__;
  }
  if (process.env.NODE_V8_COVERAGE) {
    childEnv.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  }
  return childEnv;
}

function runHook(event, payload, { cwd, env = {} }) {
  const args = event ? [hookScript, "--event", event] : [hookScript];
  const stdout = execFileSync(process.execPath, args, {
    cwd,
    input: JSON.stringify(payload),
    env: buildChildEnv(cwd, env),
    encoding: "utf8",
  });
  return stdout.trim() ? JSON.parse(stdout.trim()) : null;
}

function runHookAsync(event, payload, { cwd, env = {} }) {
  return new Promise((resolve, reject) => {
    const args = event ? [hookScript, "--event", event] : [hookScript];
    const child = spawn(process.execPath, args, {
      cwd,
      env: buildChildEnv(cwd, env),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`hook exited ${code}: ${err}`));
      resolve(out.trim() ? JSON.parse(out.trim()) : null);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

function git(args, cwd) {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdio: "ignore",
  });
}

test("SessionStart falls back to offline .kg/snapshot.json when server is unreachable", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-offline-"));
  try {
    mkdirSync(join(dir, ".kg"), { recursive: true });
    writeFileSync(join(dir, ".kg", "config.json"), JSON.stringify({ graph: "demo_proj" }));
    writeFileSync(join(dir, ".kg", "events.jsonl"), '{"seq":1,"ts":"2026-06-01T00:00:00Z","op":"upsert_action"}\n');
    writeFileSync(
      join(dir, ".kg", "snapshot.json"),
      JSON.stringify({
        nodes: [
          { label: "Action", props: { id: "act:auth", title: "Fix auth timeout", status: "in_progress", kind: "slice" } },
          { label: "Action", props: { id: "act:next", title: "Add retry", status: "open", kind: "slice" } },
          { label: "Finding", props: { id: "fnd:timeout", title: "Idle pool drops", blocking: true, status: "open" } },
          { label: "Decision", props: { id: "dec:jwt", title: "Use JWT", status: "proposed" } },
        ],
        edges: [],
      }),
    );

    const out = runHook(
      "SessionStart",
      { session_id: "sess-offline", cwd: dir, hook_event_name: "SessionStart" },
      { cwd: dir, env: { KG_URL: "http://127.0.0.1:1" } },
    );

    assert.ok(out?.hookSpecificOutput?.additionalContext);
    assert.match(out.hookSpecificOutput.additionalContext, /KG offline snapshot: demo_proj/);
    assert.match(out.hookSpecificOutput.additionalContext, /act:auth: Fix auth timeout/);
    assert.match(out.hookSpecificOutput.additionalContext, /fnd:timeout: Idle pool drops/);
    assert.match(out.hookSpecificOutput.additionalContext, /Pending ADRs: dec:jwt/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SessionStart pulls live brief from mock KG server and exports CLAUDE_ENV_FILE", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  const dir = mkdtempSync(join(tmpdir(), "kg-hook-live-"));
  const binDir = join(dir, "fakebin");
  const envFile = join(dir, "session.env");
  try {
    mkdirSync(binDir, { recursive: true });
    const fakeKg = join(binDir, "kg");
    writeFileSync(
      fakeKg,
      `#!/usr/bin/env node
const cmd = process.argv[2];
if (cmd === "sync") process.exit(0);
if (cmd === "brief") {
  console.log("Frontier: act:1 Build hook (open)");
  process.exit(0);
}
process.exit(0);
`,
    );
    chmodSync(fakeKg, 0o755);

    mkdirSync(join(dir, ".kg"), { recursive: true });
    writeFileSync(join(dir, ".kg", "config.json"), JSON.stringify({ graph: "live_proj" }));
    writeFileSync(join(dir, ".kg", "events.jsonl"), '{"seq":1,"ts":"2026-06-01T00:00:00Z"}\n');

    const out = await runHookAsync(
      "SessionStart",
      { session_id: "sess-live", cwd: dir, hook_event_name: "SessionStart" },
      {
        cwd: dir,
        env: {
          KG_URL: `http://127.0.0.1:${port}`,
          PATH: `${binDir}:${process.env.PATH}`,
          CLAUDE_ENV_FILE: envFile,
          CLAUDE_PLUGIN_DATA: join(dir, "data"),
        },
      },
    );

    assert.match(out.hookSpecificOutput.additionalContext, /Frontier: act:1 Build hook/);
    const exported = readFileSync(envFile, "utf8");
    assert.match(exported, new RegExp(`KG_URL='http://127\\.0\\.0\\.1:${port}'`));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SessionStart nudges kg-ingest on uninitialized project and stays silent on .kgignore", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-uninit-"));
  try {
    writeFileSync(join(dir, "package.json"), '{"name":"sample"}\n');
    const out = runHook(
      "SessionStart",
      { session_id: "sess-uninit", cwd: dir, hook_event_name: "SessionStart" },
      { cwd: dir, env: { KG_URL: "http://127.0.0.1:1" } },
    );
    assert.match(out.hookSpecificOutput.additionalContext, /kg-ingest/);

    writeFileSync(join(dir, ".kgignore"), "");
    const ignored = runHook(
      "SessionStart",
      { session_id: "sess-ignored", cwd: dir, hook_event_name: "SessionStart" },
      { cwd: dir, env: { KG_URL: "http://127.0.0.1:1" } },
    );
    assert.equal(ignored, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PostToolUse and Stop emit soft nudges without blocking and Stop only nudges once", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-push-"));
  const dataDir = join(dir, "plugin-data");
  try {
    git(["init", "-q"], dir);
    mkdirSync(join(dir, ".kg"), { recursive: true });
    writeFileSync(join(dir, ".kg", "config.json"), JSON.stringify({ graph: "push_proj" }));
    writeFileSync(join(dir, ".kg", "events.jsonl"), '{"seq":1,"ts":"2026-06-01T00:00:00Z"}\n');
    writeFileSync(join(dir, "app.js"), "console.log(1);\n");
    git(["add", "."], dir);
    git(["commit", "-q", "-m", "initial"], dir);

    const env = { KG_URL: "http://127.0.0.1:1", CLAUDE_PLUGIN_DATA: dataDir };

    // Initialize session state
    runHook("SessionStart", { session_id: "sess-push", cwd: dir }, { cwd: dir, env });

    // PostToolUse on git commit without KG update -> soft reminder
    const post = runHook(
      "PostToolUse",
      {
        session_id: "sess-push",
        cwd: dir,
        tool_name: "Bash",
        tool_input: { command: 'git commit -m "feat: add auth"' },
      },
      { cwd: dir, env },
    );
    assert.match(post.hookSpecificOutput.additionalContext, /without updating the Knowledge Graph/);

    // Modify a code file and trigger Stop -> soft systemMessage (never decision: block)
    writeFileSync(join(dir, "app.js"), "console.log(2);\n");
    const stop1 = runHook("Stop", { session_id: "sess-push", cwd: dir }, { cwd: dir, env });
    assert.equal(stop1.decision, undefined);
    assert.match(stop1.systemMessage, /app\.js/);

    // Second Stop in same session -> silent (loop-safe)
    const stop2 = runHook("Stop", { session_id: "sess-push", cwd: dir }, { cwd: dir, env });
    assert.equal(stop2, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Supports Copilot CLI camelCase payloads", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-copilot-"));
  try {
    writeFileSync(join(dir, "README.md"), "# Demo\n");
    const out = runHook(
      null,
      { sessionId: "copilot-1", cwd: dir, hookEventName: "sessionStart" },
      { cwd: dir, env: { KG_URL: "http://127.0.0.1:1" } },
    );
    assert.match(out.additionalContext, /kg-ingest/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupNudgeRepo(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  git(["init", "-q"], dir);
  mkdirSync(join(dir, ".kg"), { recursive: true });
  writeFileSync(join(dir, ".kg", "config.json"), JSON.stringify({ graph: "nudge_proj" }));
  writeFileSync(join(dir, ".kg", "events.jsonl"), '{"seq":1,"ts":"2026-06-01T00:00:00Z"}\n');
  writeFileSync(join(dir, "app.js"), "console.log(1);\n");
  git(["add", "."], dir);
  git(["commit", "-q", "-m", "initial"], dir);
  return dir;
}

test("Antigravity: SessionStart injects a step, PostToolUse queues a nudge, PreInvocation delivers it once", () => {
  const dir = setupNudgeRepo("kg-hook-agy-");
  const env = { KG_URL: "http://127.0.0.1:1", PLUGIN_DATA: `${dir}-data` };
  const base = { conversationId: "agy-1", workspacePaths: [dir] };
  try {
    const start = runHook("SessionStart", base, { cwd: tmpdir(), env });
    assert.match(start.injectSteps[0].systemMessage.systemMessage, /KG workflow/);

    const post = runHook(
      "PostToolUse",
      { ...base, toolCall: { name: "run_command", args: { CommandLine: 'git commit -m "feat: x"' } } },
      { cwd: tmpdir(), env },
    );
    assert.equal(post, null);

    const first = runHook("PreInvocation", { ...base, invocationNum: 1 }, { cwd: tmpdir(), env });
    assert.match(first.injectSteps[0].systemMessage.systemMessage, /without updating the Knowledge Graph/);
    assert.equal(runHook("PreInvocation", { ...base, invocationNum: 2 }, { cwd: tmpdir(), env }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Antigravity: ADR writes with Antigravity tool names queue a nudge", () => {
  const dir = setupNudgeRepo("kg-hook-agy-adr-");
  const env = { KG_URL: "http://127.0.0.1:1", PLUGIN_DATA: `${dir}-data` };
  const base = { conversationId: "agy-2", workspacePaths: [dir] };
  try {
    runHook("SessionStart", base, { cwd: tmpdir(), env });
    runHook(
      "PostToolUse",
      { ...base, toolCall: { name: "write_to_file", args: { TargetFile: "docs/adr/0001-x.md" } } },
      { cwd: tmpdir(), env },
    );
    const out = runHook("PreInvocation", { ...base, invocationNum: 1 }, { cwd: tmpdir(), env });
    assert.match(out.injectSteps[0].systemMessage.systemMessage, /KG update needed.*ADR/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Antigravity: Stop asks to continue once, and skips aborted or continued turns", () => {
  const dir = setupNudgeRepo("kg-hook-agy-stop-");
  const env = { KG_URL: "http://127.0.0.1:1", PLUGIN_DATA: `${dir}-data` };
  const base = { conversationId: "agy-3", workspacePaths: [dir] };
  try {
    runHook("SessionStart", base, { cwd: tmpdir(), env });
    writeFileSync(join(dir, "app.js"), "console.log(2);\n");

    const aborted = runHook("Stop", { ...base, terminationReason: "USER_CANCELLED" }, { cwd: tmpdir(), env });
    assert.equal(aborted, null);
    const continued = runHook("Stop", { ...base, continuationActive: true }, { cwd: tmpdir(), env });
    assert.equal(continued, null);

    const stop = runHook("Stop", { ...base, terminationReason: "NO_TOOL_CALL" }, { cwd: tmpdir(), env });
    assert.equal(stop.decision, "continue");
    assert.match(stop.reason, /app\.js/);
    assert.equal(runHook("Stop", base, { cwd: tmpdir(), env }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Antigravity: nudges queue per conversationId and write_file with Path is detected", () => {
  const dir = setupNudgeRepo("kg-hook-agy-wf-");
  const env = { KG_URL: "http://127.0.0.1:1", PLUGIN_DATA: `${dir}-data` };
  const base = { conversationId: "agy-wf", workspacePaths: [dir] };
  const opts = { cwd: tmpdir(), env };
  try {
    runHook("SessionStart", base, opts);
    runHook(
      "PostToolUse",
      { ...base, toolCall: { name: "write_file", args: { Path: "docs/adr/0002-y.md" } } },
      opts,
    );
    const other = { ...base, conversationId: "agy-other" };
    assert.equal(runHook("PreInvocation", { ...other, invocationNum: 1 }, opts), null);
    const out = runHook("PreInvocation", { ...base, invocationNum: 1 }, opts);
    assert.match(out.injectSteps[0].systemMessage.systemMessage, /KG update needed.*ADR/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Antigravity: only invocationNum 0 records prompt signals", () => {
  const dir = setupNudgeRepo("kg-hook-agy-pre-");
  const env = { KG_URL: "http://127.0.0.1:1", PLUGIN_DATA: `${dir}-data` };
  const base = { conversationId: "agy-4", workspacePaths: [dir] };
  const opts = { cwd: tmpdir(), env };
  const stopPayload = { ...base, terminationReason: "NO_TOOL_CALL" };
  try {
    runHook("SessionStart", base, opts);
    runHook("PreInvocation", { ...base, invocationNum: 1, lastUserInput: "/grill-me please" }, opts);
    assert.equal(runHook("Stop", stopPayload, opts), null);

    runHook("PreInvocation", { ...base, invocationNum: 0, lastUserInput: "Let's pivot and /grill-me about it" }, opts);
    const stop = runHook("Stop", stopPayload, opts);
    assert.equal(stop.decision, "continue");
    assert.match(stop.reason, /grilling/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Antigravity: .kgignore silences a queued nudge", () => {
  const dir = setupNudgeRepo("kg-hook-agy-ign-");
  const env = { KG_URL: "http://127.0.0.1:1", PLUGIN_DATA: `${dir}-data` };
  const base = { conversationId: "agy-5", workspacePaths: [dir] };
  const opts = { cwd: tmpdir(), env };
  try {
    runHook("SessionStart", base, opts);
    runHook(
      "PostToolUse",
      { ...base, toolCall: { name: "write_file", args: { Path: "docs/adr/0003-z.md" } } },
      opts,
    );
    writeFileSync(join(dir, ".kgignore"), "");
    assert.equal(runHook("PreInvocation", { ...base, invocationNum: 1 }, opts), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("Grilling skill waits for Stop, then blocks once and survives a resume", () => {
  const dir = setupNudgeRepo("kg-hook-grill-");
  const env = { KG_URL: "http://127.0.0.1:1", CLAUDE_PLUGIN_DATA: `${dir}-data` };
  try {
    runHook("SessionStart", { session_id: "sess-grill", cwd: dir }, { cwd: dir, env });
    const post = runHook(
      "PostToolUse",
      { session_id: "sess-grill", cwd: dir, tool_name: "Skill", tool_input: { skill: "grilling" } },
      { cwd: dir, env },
    );
    assert.equal(post, null);

    const stop = runHook("Stop", { session_id: "sess-grill", cwd: dir }, { cwd: dir, env });
    assert.equal(stop.decision, "block");
    assert.match(stop.reason, /KG update needed.*grilling/);

    // Resume keeps the cooldown, and the nudge cleared the signal.
    runHook("SessionStart", { session_id: "sess-grill", cwd: dir }, { cwd: dir, env });
    assert.equal(runHook("Stop", { session_id: "sess-grill", cwd: dir }, { cwd: dir, env }), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ADR file write nudges in PostToolUse", () => {
  const dir = setupNudgeRepo("kg-hook-adr-");
  const env = { KG_URL: "http://127.0.0.1:1", CLAUDE_PLUGIN_DATA: `${dir}-data` };
  try {
    runHook("SessionStart", { session_id: "sess-adr", cwd: dir }, { cwd: dir, env });
    const post = runHook(
      "PostToolUse",
      { session_id: "sess-adr", cwd: dir, tool_name: "Write", tool_input: { file_path: "docs/adr/0001-x.md" } },
      { cwd: dir, env },
    );
    assert.match(post.hookSpecificOutput.additionalContext, /KG update needed.*ADR/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Direction prompt alone does not block without Jev", () => {
  const dir = setupNudgeRepo("kg-hook-dir-");
  const env = { KG_URL: "http://127.0.0.1:1", CLAUDE_PLUGIN_DATA: `${dir}-data` };
  try {
    runHook("SessionStart", { session_id: "sess-dir", cwd: dir }, { cwd: dir, env });
    runHook(
      "UserPromptSubmit",
      { session_id: "sess-dir", cwd: dir, prompt: "Let's pivot and scrap that plan" },
      { cwd: dir, env },
    );
    const stop = runHook("Stop", { session_id: "sess-dir", cwd: dir }, { cwd: dir, env });
    assert.equal(stop?.decision, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Jev score gates weak triggers and receives metadata only", async () => {
  const dir = setupNudgeRepo("kg-hook-jev-");
  let score = 0.1;
  let received = null;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      received = { auth: req.headers.authorization, body };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ answers: { needs_entry: { noul: score }, entry_kind: { choice: "finding" } } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const env = {
    KG_URL: "http://127.0.0.1:1",
    CLAUDE_PLUGIN_DATA: `${dir}-data`,
    TYPESAFE_API_KEY: "test-key",
    KG_JEV_URL: `http://127.0.0.1:${server.address().port}/v1/systemone`,
    KG_NUDGE_FILES: "1",
  };
  try {
    await runHookAsync("SessionStart", { session_id: "sess-jev", cwd: dir }, { cwd: dir, env });
    writeFileSync(join(dir, "secret-name.js"), "x\n");
    writeFileSync(join(dir, "app.js"), "console.log(3);\n");

    const low = await runHookAsync("Stop", { session_id: "sess-jev", cwd: dir }, { cwd: dir, env });
    assert.equal(low?.decision, undefined);
    assert.equal(received.auth, "Bearer test-key");
    assert.ok(!received.body.includes("secret-name"));
    assert.ok(!received.body.includes("app.js"));

    score = 0.9;
    const high = await runHookAsync("Stop", { session_id: "sess-jev", cwd: dir }, { cwd: dir, env });
    assert.equal(high.decision, "block");
    assert.match(high.reason, /kg finding/);
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
