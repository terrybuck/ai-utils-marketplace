import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyChecks,
  computeBuildStats,
  exitCodeForStatus,
  fetchEstimate,
  parseArgs,
  planWatchStrategy,
  watchPr,
} from "../scripts/watch-pr.mjs";

test("computeBuildStats returns default estimate when no runs exist", () => {
  const stats = computeBuildStats([]);
  assert.equal(stats.sampleCount, 0);
  assert.equal(stats.p50Seconds, 300);
  assert.equal(stats.p75Seconds, 300);
});

test("computeBuildStats computes p50 and p75 ignoring outliers", () => {
  const runs = [
    { createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:01:00Z", workflowName: "CI" },
    { createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:02:00Z", workflowName: "CI" },
    { createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:03:00Z", workflowName: "CI" },
    { createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:45:00Z", workflowName: "CI" },
    { createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:10:00Z", workflowName: "Other" },
  ];
  const stats = computeBuildStats(runs, "CI");
  assert.equal(stats.sampleCount, 4);
  assert.equal(stats.p50Seconds, 120);
  assert.equal(stats.p75Seconds, 180);
});

test("planWatchStrategy selects watch mode for fast builds and schedule mode for slow builds", () => {
  const fast = planWatchStrategy({ sampleCount: 10, p50Seconds: 120, p75Seconds: 180 });
  assert.equal(fast.mode, "watch");
  assert.equal(fast.timeoutSeconds, 360);
  assert.equal(fast.pollIntervalSeconds, 30);

  const slow = planWatchStrategy({ sampleCount: 10, p50Seconds: 700, p75Seconds: 900 });
  assert.equal(slow.mode, "schedule");
  assert.equal(slow.timeoutSeconds, 1500);
  assert.equal(slow.pollIntervalSeconds, 60);
  assert.equal(slow.scheduleDelaySeconds, 1080);
});

test("classifyChecks distinguishes pass, pending, fail, review label, and infra flake", () => {
  assert.equal(classifyChecks([]).status, "pending");
  assert.equal(
    classifyChecks([{ name: "gates", status: "IN_PROGRESS", conclusion: "" }]).status,
    "pending"
  );
  assert.equal(
    classifyChecks([{ name: "gates", status: "COMPLETED", conclusion: "SUCCESS" }]).status,
    "pass"
  );
  assert.equal(
    classifyChecks([{ name: "gates", status: "COMPLETED", conclusion: "TIMED_OUT" }]).status,
    "infra_flake"
  );
  assert.equal(
    classifyChecks([{ name: "gates", status: "COMPLETED", conclusion: "FAILURE" }]).status,
    "fail"
  );
  assert.equal(
    classifyChecks(
      [{ name: "gates", status: "COMPLETED", conclusion: "SUCCESS" }],
      [{ name: "review:changes-requested" }]
    ).status,
    "fail"
  );
});

test("parseArgs parses all CLI flags and exitCodeForStatus maps statuses", () => {
  const opts = parseArgs([
    "--estimate",
    "--pr", "42",
    "--repo", "owner/repo",
    "--workflow", "Quality Gates",
    "--head-sha", "abc123",
    "--max-register-wait", "60",
  ]);
  assert.deepEqual(opts, {
    estimate: true,
    pr: "42",
    repo: "owner/repo",
    workflow: "Quality Gates",
    headSha: "abc123",
    maxRegisterWait: 60,
  });
  assert.equal(exitCodeForStatus("pass"), 0);
  assert.equal(exitCodeForStatus("fail"), 1);
  assert.equal(exitCodeForStatus("infra_flake"), 2);
  assert.equal(exitCodeForStatus("timeout"), 3);
});

test("fetchEstimate returns computed plan or falls back cleanly on error", () => {
  const ok = fetchEstimate(
    { repo: "owner/repo", workflow: "CI" },
    () => [{ createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:01:00Z", workflowName: "CI" }]
  );
  assert.equal(ok.sampleCount, 1);
  assert.equal(ok.p75Seconds, 60);

  const fallback = fetchEstimate({ repo: "", workflow: "" }, () => {
    throw new Error("gh offline");
  });
  assert.equal(fallback.sampleCount, 0);
  assert.equal(fallback.p75Seconds, 300);
});

test("watchPr polls until checks settle, handles empty register deadline, and times out", async () => {
  let clock = 0;
  let runCalls = 0;
  const plan = { timeoutSeconds: 100, pollIntervalSeconds: 20 };

  const settled = await watchPr(
    { pr: "5", repo: "owner/repo", headSha: "sha1", maxRegisterWait: 30 },
    plan,
    {
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      runGh: (args) => {
        if (args[0] === "pr") return { headRefOid: "sha1", labels: [] };
        runCalls += 1;
        return runCalls === 1
          ? [{ workflowName: "Quality Gates", status: "in_progress", conclusion: "", url: "https://example/1" }]
          : [{ workflowName: "Quality Gates", status: "completed", conclusion: "success", url: "https://example/1" }];
      },
    }
  );
  assert.equal(settled.status, "pass");
  assert.equal(runCalls, 2);

  clock = 0;
  const noChecks = await watchPr(
    { pr: "5", repo: "", headSha: "", maxRegisterWait: 10 },
    plan,
    {
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      runGh: (args) => (args[0] === "pr" ? { headRefOid: "sha1", labels: [] } : []),
    }
  );
  assert.equal(noChecks.status, "pass");
  assert.match(noChecks.note, /No checks registered/);

  clock = 0;
  const timedOut = await watchPr(
    { pr: "5", repo: "", headSha: "sha2", maxRegisterWait: 10 },
    { timeoutSeconds: 25, pollIntervalSeconds: 15 },
    {
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      runGh: (args) =>
        args[0] === "pr"
          ? { headRefOid: "sha2", labels: [] }
          : [{ workflowName: "Quality Gates", status: "in_progress", conclusion: "", url: "https://example/2" }],
    }
  );
  assert.equal(timedOut.status, "timeout");
});
