#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DEFAULT_ESTIMATE_SECONDS = 300;
const FAST_BUILD_THRESHOLD_SECONDS = 600;
const MIN_TIMEOUT_SECONDS = 300;
const MAX_TIMEOUT_SECONDS = 1500;
const MIN_POLL_SECONDS = 15;
const MAX_POLL_SECONDS = 60;
const DEFAULT_REGISTER_WAIT_SECONDS = 45;

const FLAKE_CONCLUSIONS = new Set(["CANCELLED", "TIMED_OUT", "STALE", "STARTUP_FAILURE"]);
const PASS_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const PENDING_STATUSES = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"]);

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function percentile(sorted, p) {
  if (sorted.length === 0) return DEFAULT_ESTIMATE_SECONDS;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

export function computeBuildStats(runs, workflowFilter = "") {
  const durations = [];
  for (const run of runs || []) {
    if (workflowFilter && run.workflowName !== workflowFilter) continue;
    const start = Date.parse(run.createdAt);
    const end = Date.parse(run.updatedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    durations.push(Math.round((end - start) / 1000));
  }
  if (durations.length === 0) {
    return { sampleCount: 0, p50Seconds: DEFAULT_ESTIMATE_SECONDS, p75Seconds: DEFAULT_ESTIMATE_SECONDS };
  }
  durations.sort((a, b) => a - b);
  return {
    sampleCount: durations.length,
    p50Seconds: percentile(durations, 0.5),
    p75Seconds: percentile(durations, 0.75),
  };
}

export function planWatchStrategy(stats) {
  const p75 = stats.p75Seconds || DEFAULT_ESTIMATE_SECONDS;
  const mode = p75 <= FAST_BUILD_THRESHOLD_SECONDS ? "watch" : "schedule";
  const timeoutSeconds = clamp(Math.ceil(p75 * 2), MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
  const pollIntervalSeconds = clamp(Math.round(p75 / 6), MIN_POLL_SECONDS, MAX_POLL_SECONDS);
  const scheduleDelaySeconds = Math.max(DEFAULT_ESTIMATE_SECONDS, Math.ceil(p75 * 1.2));
  return {
    ...stats,
    mode,
    timeoutSeconds,
    pollIntervalSeconds,
    scheduleDelaySeconds,
  };
}

function normalizeCheck(item) {
  const name = item.name || item.context || "unnamed-check";
  const status = String(item.status || item.state || "").toUpperCase();
  const conclusion = String(item.conclusion || item.state || "").toUpperCase();
  const url = item.detailsUrl || item.targetUrl || "";
  return { name, status, conclusion, url };
}

export function classifyChecks(rollup, labels = []) {
  const checks = (rollup || []).map(normalizeCheck);
  const labelNames = (labels || []).map((l) => (typeof l === "string" ? l : l.name));
  const reviewLabels = labelNames.filter((n) => n.startsWith("review:") || n === "retry:attempted");

  if (checks.length === 0) {
    return { settled: false, status: "pending", pending: [], failing: [], flakes: [], reviewLabels };
  }

  const pending = [];
  const failing = [];
  const flakes = [];

  for (const chk of checks) {
    if (PENDING_STATUSES.has(chk.status) || (!chk.conclusion && chk.status !== "COMPLETED")) {
      pending.push(chk);
    } else if (FLAKE_CONCLUSIONS.has(chk.conclusion)) {
      flakes.push(chk);
    } else if (!PASS_CONCLUSIONS.has(chk.conclusion)) {
      failing.push(chk);
    }
  }

  if (pending.length > 0) {
    return { settled: false, status: "pending", pending, failing, flakes, reviewLabels };
  }
  if (failing.length > 0 || reviewLabels.includes("review:changes-requested")) {
    return { settled: true, status: "fail", pending, failing, flakes, reviewLabels };
  }
  if (flakes.length > 0) {
    return { settled: true, status: "infra_flake", pending, failing, flakes, reviewLabels };
  }
  return { settled: true, status: "pass", pending, failing, flakes, reviewLabels };
}

export function parseArgs(argv) {
  const opts = { estimate: false, pr: "", repo: "", workflow: "", headSha: "", maxRegisterWait: DEFAULT_REGISTER_WAIT_SECONDS };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--estimate") opts.estimate = true;
    else if (arg === "--pr") opts.pr = argv[++i] || "";
    else if (arg === "--repo") opts.repo = argv[++i] || "";
    else if (arg === "--workflow") opts.workflow = argv[++i] || "";
    else if (arg === "--head-sha") opts.headSha = argv[++i] || "";
    else if (arg === "--max-register-wait") opts.maxRegisterWait = Number(argv[++i] || DEFAULT_REGISTER_WAIT_SECONDS);
  }
  return opts;
}

export function exitCodeForStatus(status) {
  if (status === "pass") return 0;
  if (status === "infra_flake") return 2;
  if (status === "timeout") return 3;
  return 1;
}

function defaultRunGh(args) {
  const out = execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(out || "null");
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function fetchEstimate(opts, runGh = defaultRunGh) {
  const args = ["run", "list", "--limit", "20", "--status", "completed", "--json", "createdAt,updatedAt,conclusion,workflowName"];
  if (opts.repo) args.push("--repo", opts.repo);
  try {
    const runs = runGh(args);
    return planWatchStrategy(computeBuildStats(runs, opts.workflow));
  } catch {
    return planWatchStrategy(computeBuildStats([]));
  }
}

export async function watchPr(opts, plan, deps = {}) {
  const runGh = deps.runGh || defaultRunGh;
  const sleep = deps.sleep || defaultSleep;
  const now = deps.now || Date.now;

  const startedAt = now();
  const deadline = startedAt + plan.timeoutSeconds * 1000;
  const registerDeadline = startedAt + opts.maxRegisterWait * 1000;

  while (now() < deadline) {
    const prArgs = ["pr", "view", opts.pr, "--json", "labels,headRefOid"];
    if (opts.repo) prArgs.push("--repo", opts.repo);
    const pr = runGh(prArgs);
    const commitSha = pr.headRefOid || opts.headSha;
    const shaMatches = !opts.headSha || commitSha === opts.headSha;

    const runArgs = ["run", "list", "--commit", commitSha, "--json", "name,status,conclusion,url,workflowName"];
    if (opts.repo) runArgs.push("--repo", opts.repo);
    const runs = commitSha ? runGh(runArgs) || [] : [];
    const rollup = runs.map((r) => ({
      name: r.workflowName || r.name,
      status: r.status,
      conclusion: r.conclusion,
      detailsUrl: r.url,
    }));
    const summary = classifyChecks(rollup, pr.labels);

    if (shaMatches && summary.settled) {
      return { ...summary, pr: opts.pr, headRefOid: commitSha, plan };
    }
    if (shaMatches && rollup.length === 0 && now() >= registerDeadline) {
      return { ...summary, settled: true, status: "pass", note: "No checks registered before register deadline", pr: opts.pr, headRefOid: commitSha, plan };
    }

    const waitSeconds = rollup.length === 0 ? Math.min(10, plan.pollIntervalSeconds) : plan.pollIntervalSeconds;
    await sleep(waitSeconds * 1000);
  }

  return { settled: false, status: "timeout", pr: opts.pr, plan };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const plan = fetchEstimate(opts);

  if (opts.estimate || !opts.pr) {
    console.log(JSON.stringify(plan));
    process.exit(0);
  }

  const result = await watchPr(opts, plan);
  console.log(JSON.stringify(result));
  process.exit(exitCodeForStatus(result.status));
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error(JSON.stringify({ status: "error", message: err.message }));
    process.exit(1);
  });
}
