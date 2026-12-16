import assert from "node:assert/strict";
import test from "node:test";

import {
  artifactIdForPath,
  extractChangedFiles,
  parseCliArgs,
  runCli,
  runLibrarian,
  syncArtifactsDeterministic,
  triageDiffWithJev,
} from "../scripts/kg-librarian.mjs";

test("artifactIdForPath normalizes paths into deterministic art: IDs", () => {
  assert.match(artifactIdForPath("src\\core\\AuthService.ts"), /^art:src-core-authservice-ts-[0-9a-f]{8}$/);
  assert.match(artifactIdForPath("plugins/kg/README.md"), /^art:plugins-kg-readme-md-[0-9a-f]{8}$/);
});

test("extractChangedFiles filters out .kg/ and node_modules/", () => {
  const files = extractChangedFiles({
    run: () => ({ status: 0, stdout: "src/a.ts\n.kg/events.jsonl\nnode_modules/x/y.js\ndocs/adr.md\n", stderr: "" }),
  });
  assert.deepEqual(files, ["src/a.ts", "docs/adr.md"]);
});

test("syncArtifactsDeterministic upserts artifacts and updates gates without LLM calls", () => {
  const calls = [];
  const res = syncArtifactsDeterministic({
    files: ["src/a.ts", "src/b.ts"],
    gateStatus: "pass",
    gateSummary: "CI green",
    actor: "agent:ci",
    run: (bin, args) => {
      calls.push([bin, ...args]);
      return { status: 0, stdout: "{}", stderr: "" };
    },
  });
  assert.equal(res.synced.length, 2);
  assert.equal(res.errors.length, 0);
  assert.equal(calls.length, 4);
  assert.equal(calls[0][1], "upsert-artifact");
  assert.equal(calls[1][1], "set-gate");
});

test("triageDiffWithJev returns impacted node IDs when sidecar responds and degrades cleanly when stopped", async () => {
  const ok = await triageDiffWithJev({
    files: ["src/auth.ts"],
    graph: "ai_utils",
    jevUrl: "http://127.0.0.1:8788",
    fetchFn: async () => ({
      ok: true,
      json: async () => ({ node_ids: ["dec:auth", "con:no-plaintext"], confidence: "high" }),
    }),
  });
  assert.equal(ok.mode, "jev_sidecar");
  assert.deepEqual(ok.impacted_node_ids, ["dec:auth", "con:no-plaintext"]);

  const fallback = await triageDiffWithJev({
    files: ["src/auth.ts"],
    fetchFn: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(fallback.mode, "deterministic_fallback");
  assert.deepEqual(fallback.impacted_node_ids, []);
  assert.match(fallback.reason, /ECONNREFUSED/);
});

test("runLibrarian orchestrates deterministic sync and Jev triage end to end", async () => {
  const report = await runLibrarian({
    base: "main",
    head: "HEAD",
    gateStatus: "pass",
    run: (bin) =>
      bin === "git"
        ? { status: 0, stdout: "src/index.ts\n", stderr: "" }
        : { status: 0, stdout: "{}", stderr: "" },
    fetchFn: async () => ({ ok: true, json: async () => ({ node_ids: ["dec:1"], confidence: "high" }) }),
  });
  assert.equal(report.syncedCount, 1);
  assert.equal(report.triage.mode, "jev_sidecar");
  assert.deepEqual(report.triage.impacted_node_ids, ["dec:1"]);
});

test("parseCliArgs and runCli parse flags and invoke runLibrarian", async () => {
  assert.deepEqual(parseCliArgs(["ignored", "--base=main", "--head", "HEAD", "--dry-run"]), {
    base: "main",
    head: "HEAD",
    "dry-run": true,
  });

  let received = null;
  const out = await runCli(["--base", "origin/main", "--gate-status", "pass"], async (opts) => {
    received = opts;
    return { ok: true };
  });
  assert.deepEqual(out, { ok: true });
  assert.equal(received.base, "origin/main");
  assert.equal(received.head, "HEAD");
  assert.equal(received.gateStatus, "pass");
});

test("triageDiffWithJev rejects disallowed sidecar URLs and never fetches", async () => {
  const res = await triageDiffWithJev({
    files: ["a.ts"],
    jevUrl: "http://evil.example.com",
    fetchFn: async () => assert.fail("must not fetch"),
  });
  assert.equal(res.mode, "deterministic_fallback");
  assert.match(res.reason, /disallowed/);
});

test("artifactIdForPath stays unique for long paths sharing a prefix", () => {
  const prefix = "packages/very/long/directory/name/that/exceeds/limit/";
  assert.notEqual(artifactIdForPath(`${prefix}a.ts`), artifactIdForPath(`${prefix}b.ts`));
});
