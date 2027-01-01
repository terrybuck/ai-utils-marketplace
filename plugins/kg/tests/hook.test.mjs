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

function queueAdrNudge(base, opts, path) {
  runHook("SessionStart", base, opts);
  runHook("PostToolUse", { ...base, toolCall: { name: "write_file", args: { Path: path } } }, opts);
}

test("Antigravity: nudges queue per conversationId and write_file with Path is detected", () => {
  const dir = setupNudgeRepo("kg-hook-agy-wf-");
  const env = { KG_URL: "http://127.0.0.1:1", PLUGIN_DATA: `${dir}-data` };
  const base = { conversationId: "agy-wf", workspacePaths: [dir] };
  const opts = { cwd: tmpdir(), env };
  try {
    queueAdrNudge(base, opts, "docs/adr/0002-y.md");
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
    queueAdrNudge(base, opts, "docs/adr/0003-z.md");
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

function makeChildRepo(parent, name, { graph = name, title = `${name} task`, ignored = false, events = 1, url } = {}) {
  const kgDir = join(parent, name, ".kg");
  mkdirSync(kgDir, { recursive: true });
  writeFileSync(join(kgDir, "config.json"), JSON.stringify({ graph, url }));
  const action = { id: `act:${name}`, label: "Action", props: { id: `act:${name}`, title, status: "in_progress" } };
  writeFileSync(join(kgDir, "snapshot.json"), JSON.stringify({ nodes: [action], edges: [] }));
  const lines = Array.from({ length: events }, (_, i) => JSON.stringify({ seq: i + 1, ts: "2026-06-01T00:00:00Z", op: "upsert_action" }));
  writeFileSync(join(kgDir, "events.jsonl"), `${lines.join("\n")}\n`);
  if (ignored) writeFileSync(join(parent, name, ".kgignore"), "");
}

test("SessionStart briefs every child repository when started in their parent folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-multi-"));
  try {
    makeChildRepo(dir, "beta");
    makeChildRepo(dir, "alpha");
    makeChildRepo(dir, "hidden", { ignored: true });
    mkdirSync(join(dir, "no-graph"));

    const out = runHook("SessionStart", { session_id: "multi", cwd: dir }, { cwd: dir, env: { KG_URL: "http://127.0.0.1:1" } });
    const context = out.hookSpecificOutput.additionalContext;

    assert.match(context, /Knowledge Graphs in this folder: 2\./);
    assert.match(context, /act:alpha: alpha task[\s\S]*act:beta: beta task/);
    assert.doesNotMatch(context, /hidden|no-graph/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SessionStart briefs a graph once when a renamed repository still claims it", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-multi-dup-"));
  try {
    makeChildRepo(dir, "new-name", { graph: "shared", events: 3 });
    makeChildRepo(dir, "old-name", { graph: "shared", events: 1 });

    const out = runHook("SessionStart", { session_id: "multi-dup", cwd: dir }, { cwd: dir, env: { KG_URL: "http://127.0.0.1:1" } });
    const context = out.hookSpecificOutput.additionalContext;

    assert.match(context, /new-name task/);
    assert.match(context, /Also the graph of: old-name/);
    assert.doesNotMatch(context, /old-name task/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function startKgServer({ graphs, delayMs = 0 } = {}) {
  const server = createServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", graphs }));
    }, delayMs);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function withMultiRepoSession(run) {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-multi-live-"));
  const home = mkdtempSync(join(tmpdir(), "kg-hook-multi-home-"));
  const binDir = join(home, ".local", "bin");
  const calls = join(home, "calls.log");
  const envFile = join(home, "env.sh");
  const installKg = (body) => {
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "kg"), `#!/bin/sh\necho "$1" >> "${calls}"\n${body}\n`);
    chmodSync(join(binDir, "kg"), 0o755);
  };
  installKg('echo "LIVE $(basename "$PWD") from $KG_URL"');
  const env = { HOME: home, CLAUDE_ENV_FILE: envFile, CLAUDE_PLUGIN_DATA: join(home, "data"), PATH: `${binDir}:${process.env.PATH}` };
  const send = (event, payload = {}, extraEnv = {}) =>
    runHookAsync(event, { session_id: "multi-live", cwd: dir, ...payload }, { cwd: dir, env: { ...env, ...extraEnv } });
  try {
    await run({ dir, calls, envFile, installKg, send });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

test("SessionStart pulls live child briefs without syncing or changing their .kg folders", () =>
  withMultiRepoSession(async ({ dir, calls, envFile, send }) => {
    const server = await startKgServer();
    try {
      makeChildRepo(dir, "alpha");
      makeChildRepo(dir, "beta");
      const before = readFileSync(join(dir, "alpha", ".kg", "events.jsonl"), "utf8");

      const out = await send("SessionStart", {}, { KG_URL: server.url });

      assert.match(out.hookSpecificOutput.additionalContext, /LIVE alpha[\s\S]*LIVE beta/);
      assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), ["brief", "brief"]);
      assert.equal(readFileSync(join(dir, "alpha", ".kg", "events.jsonl"), "utf8"), before);
      assert.match(readFileSync(envFile, "utf8"), new RegExp(`KG_URL='${server.url}'`));
    } finally {
      server.close();
    }
  }));

test("SessionStart briefs each child from its own server and exports no shared KG_URL", () =>
  withMultiRepoSession(async ({ dir, envFile, send }) => {
    const one = await startKgServer();
    const two = await startKgServer();
    try {
      makeChildRepo(dir, "alpha", { url: one.url });
      makeChildRepo(dir, "beta", { url: two.url });

      const context = (await send("SessionStart")).hookSpecificOutput.additionalContext;

      assert.ok(context.includes(`LIVE alpha from ${one.url}`), context);
      assert.ok(context.includes(`LIVE beta from ${two.url}`), context);
      assert.doesNotMatch(readFileSync(envFile, "utf8"), /KG_URL/);
    } finally {
      one.close();
      two.close();
    }
  }));

test("SessionStart still serves healthy children next to a malformed or untrusted config url", () =>
  withMultiRepoSession(async ({ dir, envFile, send }) => {
    const server = await startKgServer();
    try {
      makeChildRepo(dir, "alpha", { url: server.url });
      makeChildRepo(dir, "broken", { url: 123 });
      makeChildRepo(dir, "untrusted", { url: "http://untrusted.invalid" });

      const context = (await send("SessionStart")).hookSpecificOutput.additionalContext;

      assert.match(context, /LIVE alpha/);
      assert.match(context, /untrusted task/);
      const exported = readFileSync(envFile, "utf8");
      assert.match(exported, /export PATH=/);
      assert.doesNotMatch(exported, /KG_URL/);
    } finally {
      server.close();
    }
  }));

test("SessionStart uses the snapshot of a child whose server graph is missing or behind", () =>
  withMultiRepoSession(async ({ dir, send }) => {
    const server = await startKgServer({ graphs: [{ graph: "alpha", db_last_seq: 3 }, { graph: "beta", db_last_seq: 1 }] });
    try {
      makeChildRepo(dir, "alpha", { events: 3 });
      makeChildRepo(dir, "beta", { events: 3 });
      makeChildRepo(dir, "gamma");

      const context = (await send("SessionStart", {}, { KG_URL: server.url })).hookSpecificOutput.additionalContext;

      assert.match(context, /LIVE alpha/);
      assert.match(context, /is behind[^#]*beta task/);
      assert.match(context, /is behind[^#]*gamma task/);
    } finally {
      server.close();
    }
  }));

test("SessionStart prints every child within the hook limit when live briefs hang", () =>
  withMultiRepoSession(async ({ dir, installKg, send }) => {
    const server = await startKgServer();
    try {
      installKg("exec sleep 30");
      for (const name of ["a", "b", "c", "d", "e", "f"]) makeChildRepo(dir, name);

      const startedMs = Date.now();
      const out = await send("SessionStart", {}, { KG_URL: server.url });

      assert.ok(Date.now() - startedMs < 23_000, `${Date.now() - startedMs} ms`);
      assert.match(out.hookSpecificOutput.additionalContext, /a task[\s\S]*f task/);
    } finally {
      server.close();
    }
  }));

test("A session started in the parent folder gives no reminder after a child graph was updated", () =>
  withMultiRepoSession(async ({ dir, send }) => {
    const offline = { KG_URL: "http://127.0.0.1:1" };
    makeChildRepo(dir, "alpha");
    const repo = join(dir, "alpha");
    git(["init"], repo);
    git(["add", "."], repo);
    git(["commit", "-m", "init"], repo);
    await send("SessionStart", {}, offline);

    const events = join(repo, ".kg", "events.jsonl");
    writeFileSync(events, `${readFileSync(events, "utf8")}{"seq":2,"ts":"2026-06-02T00:00:00Z","op":"upsert_action"}\n`);
    writeFileSync(join(repo, "code.js"), "1;\n");

    const commit = { cwd: repo, tool_name: "Bash", tool_input: { command: "git commit -m x" } };
    assert.equal(await send("PostToolUse", commit, offline), null);
    assert.equal(await send("Stop", { cwd: repo }, offline), null);
  }));

test("SessionStart clips long child briefs so the output stays in the session context", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-hook-multi-long-"));
  try {
    const names = Array.from({ length: 60 }, (_, i) => `repo-${i}`);
    for (const name of names) makeChildRepo(dir, name, { title: "x".repeat(5000) });

    const out = runHook("SessionStart", { session_id: "multi-long", cwd: dir }, { cwd: dir, env: { KG_URL: "http://127.0.0.1:1" } });
    const context = out.hookSpecificOutput.additionalContext;

    assert.ok(context.length < 10_000, `${context.length} characters`);
    assert.match(context, /## repo-59\//);
    assert.match(context, /kg brief --summary/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
