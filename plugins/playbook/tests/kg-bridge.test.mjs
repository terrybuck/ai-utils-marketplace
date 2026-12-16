import assert from "node:assert/strict";
import test from "node:test";

import { hydrateContext, runCli, syncGateResult } from "../scripts/kg-bridge.mjs";

test("hydrateContext pulls kg context and optional kg search query", () => {
  const calls = [];
  const run = (args) => {
    const cmd = args.join(" ");
    calls.push(cmd);
    if (cmd.startsWith("context")) return { status: 0, stdout: JSON.stringify({ id: "act:1", title: "Slice 1" }), stderr: "" };
    if (cmd.startsWith("search")) return { status: 0, stdout: JSON.stringify({ nodes: ["dec:1"] }), stderr: "" };
    return { status: 1, stdout: "", stderr: "unexpected" };
  };
  const res = hydrateContext({ actionId: "act:1", query: "auth flow", run });
  assert.equal(res.ok, true);
  assert.equal(res.context.id, "act:1");
  assert.deepEqual(res.relevant, { nodes: ["dec:1"] });
  assert.equal(calls.length, 2);
});

test("hydrateContext degrades cleanly when kg server is unreachable", () => {
  const res = hydrateContext({
    actionId: "act:1",
    run: () => ({ status: 3, stdout: "", stderr: "SERVER_UNREACHABLE" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.offline, true);
});

test("syncGateResult updates artifact gate on GO and records blocking finding on NO-GO", () => {
  const calls = [];
  const run = (args) => {
    calls.push(args.join(" "));
    return { status: 0, stdout: "{}", stderr: "" };
  };
  const goRes = syncGateResult({
    result: { gates: { issues: { status: "pass", tool: "eslint", threshold: 0, newErrors: 0, newWarnings: 0, blocking: [], legacy: [] } } },
    actionId: "act:slice-1",
    artifactId: "art:slice-1",
    actor: "agent:test",
    run,
  });
  assert.equal(goRes.ok, true);
  assert.equal(goRes.verdict, "GO");
  assert.equal(calls.length, 1);
  assert.match(calls[0], /set-gate -a agent:test art:slice-1 pass/);

  calls.length = 0;
  const noGoRes = syncGateResult({
    result: { gates: { issues: { status: "fail", tool: "eslint", threshold: 0, newErrors: 1, newWarnings: 0, blocking: [{ key: "k" }], legacy: [] } } },
    actionId: "act:slice-1",
    artifactId: "art:slice-1",
    actor: "agent:test",
    run,
  });
  assert.equal(noGoRes.ok, true);
  assert.equal(noGoRes.verdict, "NO-GO");
  assert.equal(calls.length, 2);
  assert.match(calls[0], /set-gate -a agent:test art:slice-1 fail/);
  assert.match(calls[1], /finding -a agent:test fnd:gate-slice-1 act:slice-1 -k risk -t Playbook gate NO-GO --summary=.* --blocking/);
});

test("syncGateResult degrades cleanly when kg is offline", () => {
  const res = syncGateResult({
    result: { gates: { issues: { status: "pass", tool: "eslint", threshold: 0, newErrors: 0, newWarnings: 0, blocking: [], legacy: [] } } },
    artifactId: "art:1",
    run: () => ({ status: 3, stdout: "", stderr: "SERVER_UNREACHABLE" }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.offline, true);
});

test("runCli dispatches hydrate, missing sync-gates file, and usage errors", () => {
  const h = runCli(["hydrate", "--action", "act:1", "--query", "q"], {
    root: "/tmp",
    stateRoot: "/tmp",
    hydrateContext: (opts) => ({ ok: true, opts }),
  });
  assert.equal(h.exitCode, 0);
  assert.equal(h.output.opts.actionId, "act:1");

  const missing = runCli(["sync-gates", "--result", "/nonexistent/gate-result.json"], {
    root: "/tmp",
    stateRoot: "/tmp",
  });
  assert.equal(missing.exitCode, 0);
  assert.equal(missing.output.synced, false);

  const bad = runCli(["unknown"], { root: "/tmp", stateRoot: "/tmp" });
  assert.equal(bad.exitCode, 2);
  assert.match(bad.error, /Usage:/);
});

test("kg-bridge rejects ids that could inject shell syntax and never calls kg", () => {
  const run = () => assert.fail("must not run");
  const h = hydrateContext({ actionId: "act:1; rm -rf /", run });
  assert.equal(h.ok, false);
  const s = syncGateResult({ result: { gates: {} }, actionId: "act:1", artifactId: "$(id)", run });
  assert.equal(s.ok, false);
});
