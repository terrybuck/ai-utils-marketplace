#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import {
  extractPrBaseBranch,
  isPrCreateCommand,
  measurePrDiffSize,
} from "./lib/diff-size.mjs";
import {
  buildPackageSafetyNudge,
  extractPackageInstallTargets,
} from "./lib/package-safety.mjs";

export const DEFAULT_MAX_PR_LOC = 200;

export const SESSION_STEERING = [
  "[Code Quality Steering]",
  "- Small, stackable PRs: aim for ~200 changed production lines as a soft upper limit (tests, snapshots, and lockfiles do not count). Stack PRs when a change is larger, but do not sacrifice code quality or cohesion to hit a line count.",
  "- Minimal comments: let code speak for itself through clear names and small functions. Avoid adding comments and remove redundant existing comments in files you touch; keep a comment only for a non-obvious constraint or invariant.",
  "- Package safety: before installing or importing a new third-party package, verify the exact package name (watch for typosquats), maintainer/license, recent CVEs/advisories, and install scripts or binary downloads; pin safe versions and keep CI analyzers read-only.",
].join("\n");

export function parseArgs(argv) {
  const idx = argv.indexOf("--event");
  return { event: idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null };
}

export function parseMaxPrLoc(env = process.env) {
  const raw = env.CODE_QUALITY_MAX_PR_LOC;
  if (raw == null || String(raw).trim() === "") return DEFAULT_MAX_PR_LOC;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_MAX_PR_LOC;
}

export function detectHarness(payload = {}) {
  if (payload.sessionId && !payload.session_id) return "copilot";
  if (payload.hookEventName && !payload.hook_event_name) return "copilot";
  return "claude";
}

export function normalizeEventName(raw) {
  const key = String(raw || "").trim().toLowerCase();
  if (key === "sessionstart") return "SessionStart";
  if (key === "pretooluse") return "PreToolUse";
  return String(raw || "").trim();
}

export function extractCommand(payload = {}) {
  const rawInput = payload.tool_input ?? payload.toolArgs ?? {};
  if (typeof rawInput === "string") {
    try {
      const parsed = JSON.parse(rawInput);
      return String(parsed?.command || parsed?.cmd || rawInput);
    } catch {
      return rawInput;
    }
  }
  if (rawInput && typeof rawInput === "object") {
    return String(rawInput.command || rawInput.cmd || "");
  }
  return "";
}

export function formatHookOutput({ event, context, harness = "claude" }) {
  if (!context) return null;
  if (harness === "copilot") {
    return JSON.stringify({ additionalContext: context });
  }
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: context,
    },
  });
}

export function buildPrSizeNudge({ productionLoc, excludedLoc, baseRef, limit }) {
  const excludedNote = excludedLoc > 0 ? ` (${excludedLoc} test/lockfile lines excluded)` : "";
  return [
    `[Code Quality Steering] This PR changes ${productionLoc} production lines vs ${baseRef}${excludedNote}, above the soft ~${limit} LOC target.`,
    "Consider splitting into stacked PRs if there is a clean seam; keep it together if splitting would hurt clarity or cohesion.",
  ].join(" ");
}

export function evaluateHook({ event, payload = {}, env = process.env, measure = measurePrDiffSize }) {
  const safePayload = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const normalizedEvent = normalizeEventName(event || safePayload.hook_event_name || safePayload.hookEventName);
  const harness = detectHarness(safePayload);

  if (normalizedEvent === "SessionStart") {
    return formatHookOutput({ event: "SessionStart", context: SESSION_STEERING, harness });
  }

  if (normalizedEvent === "PreToolUse") {
    const command = extractCommand(safePayload);
    const installTargets = extractPackageInstallTargets(command);
    if (installTargets.length > 0) {
      return formatHookOutput({
        event: "PreToolUse",
        context: buildPackageSafetyNudge(installTargets),
        harness,
      });
    }

    if (!isPrCreateCommand(command)) return null;

    const cwd = safePayload.cwd || process.cwd();
    const explicitBase = extractPrBaseBranch(command);
    const diff = measure(cwd, explicitBase);
    const limit = parseMaxPrLoc(env);
    if (!diff || diff.productionLoc <= limit) return null;

    const context = buildPrSizeNudge({
      productionLoc: diff.productionLoc,
      excludedLoc: diff.excludedLoc,
      baseRef: diff.baseRef,
      limit,
    });
    return formatHookOutput({ event: "PreToolUse", context, harness });
  }

  return null;
}

async function readStdinJson() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function main() {
  const { event } = parseArgs(process.argv.slice(2));
  const payload = await readStdinJson();
  const output = evaluateHook({ event, payload });
  if (output) process.stdout.write(`${output}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => process.exit(0));
}
