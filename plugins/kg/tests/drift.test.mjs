import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assessIngestionState,
  detectGitDrift,
  isHighSignalFile,
} from "../scripts/lib/drift.mjs";

function git(args, cwd, env = process.env) {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    encoding: "utf8",
  });
}

test("isHighSignalFile flags docs, ADRs, manifests, and workflows but ignores .kg/", () => {
  assert.equal(isHighSignalFile("README.md"), true);
  assert.equal(isHighSignalFile("docs/architecture.md"), true);
  assert.equal(isHighSignalFile("decisions/adr-002.md"), true);
  assert.equal(isHighSignalFile("package.json"), true);
  assert.equal(isHighSignalFile(".github/workflows/ci.yml"), true);
  assert.equal(isHighSignalFile(".kg/events.jsonl"), false);
  assert.equal(isHighSignalFile("src/utils/format.js"), false);
});

test("assessIngestionState handles ignored, non-project, uninitialized, unattached remote, empty, drifted, and synced", () => {
  assert.equal(assessIngestionState({ workspace: { ignored: true } }).status, "ignored");
  assert.equal(
    assessIngestionState({ workspace: { ignored: false, kgDir: null }, projectMarkers: [] }).status,
    "not_a_project",
  );

  const uninit = assessIngestionState({
    workspace: { ignored: false, kgDir: null },
    projectMarkers: [".git", "package.json"],
    suggestedGraph: "my_app",
    remoteGraphs: ["other_app"],
  });
  assert.equal(uninit.status, "uninitialized");
  assert.match(uninit.message, /kg-ingest/);

  const unattached = assessIngestionState({
    workspace: { ignored: false, kgDir: null },
    projectMarkers: [".git"],
    suggestedGraph: "my_app",
    remoteGraphs: ["my_app"],
  });
  assert.equal(unattached.status, "unattached_remote_graph");
  assert.match(unattached.message, /kg init my_app && kg sync/);

  const empty = assessIngestionState({
    workspace: { ignored: false, kgDir: "/repo/.kg", config: { graph: "my_app" } },
    lastEvent: null,
  });
  assert.equal(empty.status, "empty");
  assert.match(empty.message, /seq: 0/);

  const drifted = assessIngestionState({
    workspace: { ignored: false, kgDir: "/repo/.kg", config: { graph: "my_app" } },
    lastEvent: { count: 10, ts: "2026-01-01T00:00:00Z" },
    drift: { drifted: true, commitsSinceKg: 3, highSignalFiles: ["docs/adr-001.md"] },
  });
  assert.equal(drifted.status, "drifted");
  assert.match(drifted.message, /docs\/adr-001\.md/);

  const synced = assessIngestionState({
    workspace: { ignored: false, kgDir: "/repo/.kg", config: { graph: "my_app" } },
    lastEvent: { count: 10, ts: "2026-01-01T00:00:00Z" },
    drift: { drifted: false, commitsSinceKg: 0, highSignalFiles: [] },
  });
  assert.equal(synced.status, "synced");
  assert.equal(synced.message, null);
});

test("detectGitDrift detects high-signal doc commits after last KG event", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-drift-test-"));
  try {
    git(["init", "-q"], dir);
    mkdirSync(join(dir, ".kg"), { recursive: true });
    writeFileSync(join(dir, ".kg", "events.jsonl"), '{"seq":1,"ts":"2026-01-01T00:00:00Z"}\n');
    git(["add", "."], dir);
    git(["commit", "-q", "-m", "init kg", "--date", "2026-01-01T00:00:00Z"], dir);

    // No commits since last event -> not drifted
    const before = detectGitDrift({ cwd: dir, lastEventTs: "2026-01-01T00:00:01Z" });
    assert.equal(before.drifted, false);
    assert.equal(before.commitsSinceKg, 0);

    // Commit a high-signal ADR doc after the KG event
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(join(dir, "docs", "adr-001.md"), "# ADR 001\n");
    git(["add", "."], dir);
    git(["commit", "-q", "-m", "add adr", "--date", "2026-01-02T00:00:00Z"], dir);

    const after = detectGitDrift({ cwd: dir, lastEventTs: "2026-01-01T00:00:01Z" });
    assert.equal(after.drifted, true);
    assert.equal(after.commitsSinceKg, 1);
    assert.deepEqual(after.highSignalFiles, ["docs/adr-001.md"]);

    // Commit .kg/events.jsonl alongside README.md -> must not false-positive when lastEventTs is null
    writeFileSync(join(dir, "README.md"), "# Updated\n");
    writeFileSync(join(dir, ".kg", "events.jsonl"), '{"seq":2,"ts":"2026-01-03T00:00:00Z"}\n');
    git(["add", "."], dir);
    git(["commit", "-q", "-m", "sync kg with readme", "--date", "2026-01-03T00:00:00Z"], dir);

    const sameCommit = detectGitDrift({ cwd: dir, lastEventTs: null });
    assert.equal(sameCommit.drifted, false);
    assert.equal(sameCommit.commitsSinceKg, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
