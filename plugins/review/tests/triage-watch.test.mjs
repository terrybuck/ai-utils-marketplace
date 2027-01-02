import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatTriageMarkdown, parseFlags, planLabels } from "../scripts/lib/cli.mjs";
import { applyPrLabels, runCli as runTriageCli, runTriage } from "../scripts/review-triage.mjs";
import {
  claimPr,
  completePr,
  evaluatePrecision,
  extractQueuedRoles,
  recordMetrics,
  releasePr,
  runCli as runWatchCli,
  selectPendingReviews,
} from "../scripts/review-watch.mjs";

test("parseFlags, planLabels, and formatTriageMarkdown handle pass and review decisions", () => {
  assert.deepEqual(parseFlags(["pos", "--mode=route", "--pr", "12", "--apply-labels"]), {
    mode: "route",
    pr: "12",
    "apply-labels": true,
  });

  const passPlan = planLabels({ action: "pass", roles: [] });
  assert.deepEqual(passPlan.add, ["review:pass"]);
  assert.ok(passPlan.remove.includes("review:needed"));

  const revPlan = planLabels({ action: "review", roles: ["spec-reviewer", "security-reviewer"] });
  assert.deepEqual(revPlan.add, ["review:needed", "review:role-spec", "review:role-security"]);
  assert.ok(revPlan.remove.includes("review:pass"));

  const md = formatTriageMarkdown({
    mode: "route",
    action: "review",
    source: "jev-route",
    reason: "Executable code diff",
    roles: ["spec-reviewer"],
    focusManifest: { spec: ["src/a.ts"], security: [], test: [], "low-risk": [] },
  });
  assert.match(md, /Role-Based Review Triage/);
  assert.match(md, /`src\/a\.ts`/);
});

test("runTriage and runTriageCli execute git-diff path, trusted base rules, label apply, and summary output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-triage-"));
  try {
    const summaryFile = join(dir, "summary.md");
    const calls = [];
    const fakeExec = (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "git" && args[1] === "--name-only") return "src/core.ts\nREADME.md\n";
      if (cmd === "git" && args[1] === "--numstat") return "10\t2\tsrc/core.ts\n-\t-\timg.png\n";
      if (cmd === "git" && args[0] === "show") return JSON.stringify({ mode: "route", invariants: ["inv1"] });
      if (cmd === "gh" && args[0] === "pr" && args[1] === "view") {
        return JSON.stringify({ labels: [{ name: "review:pass" }] });
      }
      return "";
    };

    const res = await runTriageCli(
      [
        "--base",
        "origin/main",
        "--head",
        "HEAD",
        "--pr",
        "7",
        "--repo",
        "terrybuck/example",
        "--apply-labels",
        "--summary-file",
        summaryFile,
      ],
      { env: { PR_TITLE: "--files=README.md" }, exec: fakeExec },
    );

    assert.equal(res.mode, "route");
    assert.equal(res.action, "review");
    assert.deepEqual(res.allFiles, ["src/core.ts", "README.md"]);
    assert.deepEqual(res.invariants, ["inv1"]);
    const editCall = calls.find(([cmd, args]) => cmd === "gh" && args[0] === "pr" && args[1] === "edit");
    assert.ok(editCall);
    assert.ok(editCall[1].includes("--add-label") && editCall[1].includes("review:needed"));
    assert.ok(editCall[1].includes("--remove-label") && editCall[1].includes("review:pass"));
    assert.ok(!editCall[1].includes("review:changes-requested"));
    assert.match(readFileSync(summaryFile, "utf8"), /Role-Based Review Triage/);

    const gatePass = await runTriage({
      files: ["src/tiny.ts"],
      changedLines: 3,
      modeOverride: "gate",
      env: { TYPESAFE_API_KEY: "k" },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          answers: {
            spec_review: { noul: 0.05 },
            security_review: { noul: 0.05 },
            test_review: { noul: 0.05 },
          },
        }),
      }),
    });
    assert.equal(gatePass.action, "pass");

    calls.length = 0;
    applyPrLabels({ pr: 9, repo: "o/r", labels: { add: ["review:pass"], remove: ["review:needed"] }, exec: fakeExec });
    assert.ok(calls.some(([c, a]) => c === "gh" && a[0] === "pr" && a[1] === "edit" && a[2] === "9"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review-watch selects pending PRs, claims, completes, and tracks precision metrics", () => {
  assert.deepEqual(extractQueuedRoles(["review:needed", "review:role-security"]), ["security-reviewer"]);
  assert.equal(extractQueuedRoles(["review:needed"]).length, 3);

  const pending = selectPendingReviews([
    { number: 1, title: "Ready", url: "u1", headRefName: "b1", labels: [{ name: "review:needed" }, { name: "review:role-spec" }] },
    { number: 2, title: "Claimed", url: "u2", headRefName: "b2", labels: [{ name: "review:needed" }, { name: "review:in-progress" }] },
    { number: 3, title: "Done", url: "u3", headRefName: "b3", labels: [{ name: "review:pass" }] },
  ]);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].number, 1);
  assert.deepEqual(pending[0].roles, ["spec-reviewer"]);

  const calls = [];
  const fakeExec = (cmd, args) => {
    calls.push([cmd, args]);
    if (args[0] === "pr" && args[1] === "list") {
      return JSON.stringify([{ number: 4, title: "P4", url: "u4", headRefName: "b4", labels: [{ name: "review:needed" }] }]);
    }
    if (args[0] === "pr" && args[1] === "view") {
      return JSON.stringify({ labels: [{ name: "review:needed" }, { name: "review:in-progress" }] });
    }
    return "";
  };

  assert.equal(claimPr({ pr: 4, repo: "o/r", exec: fakeExec }).claimed, 4);
  assert.ok(calls.some(([c, a]) => c === "gh" && a[0] === "pr" && a[1] === "edit" && a.includes("review:in-progress")));

  calls.length = 0;
  assert.equal(completePr({ pr: 4, verdict: "pass", retryAttempted: true, exec: fakeExec }).label, "review:pass");
  const completeEdit = calls.find(([c, a]) => c === "gh" && a[0] === "pr" && a[1] === "edit");
  assert.ok(completeEdit);
  assert.ok(completeEdit[1].includes("review:pass") && completeEdit[1].includes("retry:attempted"));
  assert.ok(completeEdit[1].includes("--remove-label") && completeEdit[1].includes("review:needed"));
  assert.ok(!completeEdit[1].includes("review:changes-requested"));

  const claimCli = runWatchCli(["--claim", "4", "--repo", "o/r"], { exec: fakeExec });
  assert.equal(claimCli.exitCode, 0);
  const completeCli = runWatchCli(["--complete", "4", "--verdict", "changes-requested"], { exec: fakeExec });
  assert.equal(completeCli.output.label, "review:changes-requested");

  const pollFail = runWatchCli(["--fail-if-pending"], { exec: fakeExec });
  assert.equal(pollFail.exitCode, 1);
  assert.equal(pollFail.output.count, 1);

  const pollZero = runWatchCli(["--fail-if-pending"], { exec: () => "[]" });
  assert.equal(pollZero.exitCode, 0);

  const dir = mkdtempSync(join(tmpdir(), "review-metrics-"));
  try {
    const metricsFile = join(dir, ".review", "metrics.json");
    const m = recordMetrics({
      metricsPath: metricsFile,
      entry: {
        pr: 4,
        roles: {
          "spec-reviewer": { raw: 4, verified: 3, posted: 3, fixedOrOutdated: 3 },
          "security-reviewer": { raw: 5, verified: 2, posted: 2, fixedOrOutdated: 1 },
        },
      },
    });
    assert.equal(m.prCount, 1);
    assert.deepEqual(m.needsTightening, ["security-reviewer"]);
    assert.equal(evaluatePrecision([]).prCount, 0);

    const cliMetrics = runWatchCli(
      ["--metrics-file", metricsFile, "--record-metrics", JSON.stringify({ pr: 5, roles: {} })],
      { exec: fakeExec },
    );
    assert.equal(cliMetrics.exitCode, 0);
    assert.equal(cliMetrics.output.prCount, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review-watch --release drops the claim and leaves the PR queued", () => {
  const calls = [];
  const exec = (cmd, args) => calls.push([cmd, ...args].join(" "));
  const res = runWatchCli(["--release", "4", "--repo", "o/r"], { exec });
  assert.deepEqual(res, { exitCode: 0, output: { released: 4, label: "review:needed" } });
  assert.deepEqual(calls, ["gh pr edit 4 --remove-label review:in-progress --repo o/r"]);
  assert.equal(releasePr({ pr: 5, exec }).released, 5);
  assert.equal(calls[1], "gh pr edit 5 --remove-label review:in-progress");
});
