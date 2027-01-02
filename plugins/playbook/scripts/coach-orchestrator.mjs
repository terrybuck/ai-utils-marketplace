#!/usr/bin/env node
// Deterministic, crash-resumable slice orchestrator for playbook.
// Replaces live-session bookkeeping with a persisted DAG state machine.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { parseArgs, primaryRoot, readJson } from "./common.mjs";

export const ORCHESTRATOR_STATE_FILE = ".playbook/local/orchestrator-state.json";

export const MODEL_TIERS = ["fast", "standard", "frontier"];
// A worker that dies is started again once. The second failure blocks the slice for the human.
export const MAX_WORKER_FAILURES = 2;

function assertRouting({ id, modelTier, budgetUsdCap }) {
  if (modelTier != null && !MODEL_TIERS.includes(modelTier)) {
    throw new Error(`Slice "${id}" has unknown modelTier "${modelTier}" (use ${MODEL_TIERS.join(" | ")})`);
  }
  if (budgetUsdCap != null && !(Number.isFinite(budgetUsdCap) && budgetUsdCap > 0)) {
    throw new Error(`Slice "${id}" has invalid budgetUsdCap "${budgetUsdCap}" (use a positive number)`);
  }
}

function assertPlan({ adr, pluginPath, slices }) {
  if (!adr || !pluginPath) throw new Error("A plan needs adr and pluginPath");
  if (!Array.isArray(slices) || slices.length === 0) throw new Error("A plan needs at least one slice");
  const ids = new Set(slices.map((s) => s.id));
  if (ids.size !== slices.length) throw new Error("Slice ids must be unique");
  for (const slice of slices) {
    assertRouting(slice);
    const missing = (slice.dependsOn ?? []).find((dep) => !ids.has(dep));
    if (missing) throw new Error(`Slice "${slice.id}" depends on unknown slice "${missing}"`);
  }
}

export function initPlan({ adr, baseBranch = "main", pluginPath, slices }) {
  assertPlan({ adr, pluginPath, slices });
  return {
    version: 1,
    adr,
    baseBranch,
    pluginPath,
    updatedAt: new Date().toISOString(),
    slices: slices.map((s) => ({
      id: s.id,
      dependsOn: [...(s.dependsOn ?? [])],
      kgActionId: s.kgActionId ?? null,
      modelTier: s.modelTier ?? null,
      budgetUsdCap: s.budgetUsdCap ?? null,
      status: "pending",
      attempts: 0,
      workerFailures: 0,
      playerBranch: null,
      playerGateResult: null,
      playerReports: [],
      refereeBranch: null,
      pr: null,
      flags: [],
      reason: null,
    })),
  };
}

function baseBranchFor(state, slice) {
  if (slice.dependsOn.length === 0) return state.baseBranch;
  const lastPred = state.slices.find((s) => s.id === slice.dependsOn[slice.dependsOn.length - 1]);
  return lastPred?.refereeBranch || state.baseBranch;
}

// Facts that an external router needs to pick a model. The playbook itself never names a model.
function routingFacts(slice) {
  return {
    attempt: slice.attempts + 1,
    modelTier: slice.modelTier ?? null,
    budgetUsdCap: slice.budgetUsdCap ?? null,
  };
}

export function nextActions(state) {
  const byId = new Map(state.slices.map((s) => [s.id, s]));
  const actions = [];
  for (const slice of state.slices) {
    if (slice.status === "pending") {
      const ready = slice.dependsOn.every((depId) => byId.get(depId)?.status === "done");
      if (!ready) continue;
      const base = baseBranchFor(state, slice);
      actions.push({
        role: "player",
        slice: slice.id,
        base,
        ...routingFacts(slice),
        kickoff: [
          "role: player",
          `plugin: ${state.pluginPath}`,
          `slice: ${slice.id}`,
          ...(slice.kgActionId ? [`kg_action_id: ${slice.kgActionId}`] : []),
          `base: ${base}`,
          `attempt: ${slice.attempts + 1}`,
        ].join("\n"),
      });
    } else if (slice.status === "awaiting_referee") {
      const base = baseBranchFor(state, slice);
      actions.push({
        role: "referee",
        slice: slice.id,
        base,
        playerBranch: slice.playerBranch,
        ...routingFacts(slice),
        kickoff: [
          "role: referee",
          `plugin: ${state.pluginPath}`,
          `slice: ${slice.id}`,
          ...(slice.kgActionId ? [`kg_action_id: ${slice.kgActionId}`] : []),
          `adr: ${state.adr}`,
          `base: ${base}`,
          `player_branch: ${slice.playerBranch}`,
          ...(slice.playerGateResult ? [`player_gate_result: ${slice.playerGateResult}`] : []),
          ...(slice.playerReports.length > 0 ? [`player_reports: ${slice.playerReports.join(", ")}`] : []),
          `attempt: ${slice.attempts + 1}`,
        ].join("\n"),
      });
    }
  }
  return actions;
}

function recordWorkerFailure(slice, reason) {
  slice.workerFailures = (slice.workerFailures ?? 0) + 1;
  slice.reason = reason ?? "Worker failed";
  if (slice.workerFailures >= MAX_WORKER_FAILURES) slice.status = "blocked";
  else slice.status = slice.status === "referee_running" ? "awaiting_referee" : "pending";
}

export function applyEvent(state, event) {
  const next = structuredClone(state);
  next.updatedAt = new Date().toISOString();
  if (event.type === "RECOVER_CRASHED") {
    for (const s of next.slices) {
      if (s.status === "player_running") s.status = "pending";
      if (s.status === "referee_running") s.status = "awaiting_referee";
    }
    return next;
  }
  const slice = next.slices.find((s) => s.id === event.slice);
  if (!slice) throw new Error(`Unknown slice "${event.slice}"`);

  if (event.type === "PLAYER_STARTED") {
    slice.status = "player_running";
    slice.attempts += 1;
  } else if (event.type === "PLAYER_DONE") {
    slice.status = "awaiting_referee";
    slice.workerFailures = 0;
    slice.reason = null;
    slice.playerBranch = event.branch ?? slice.playerBranch;
    slice.playerGateResult = event.gateResult ?? null;
    slice.playerReports = event.reports ?? [];
  } else if (event.type === "REFEREE_STARTED") {
    slice.status = "referee_running";
  } else if (event.type === "REFEREE_DONE") {
    slice.status = "done";
    slice.reason = null;
    slice.refereeBranch = event.branch ?? slice.refereeBranch;
    slice.pr = event.pr ?? null;
    slice.flags = event.flags ?? [];
  } else if (event.type === "WORKER_FAILED") {
    recordWorkerFailure(slice, event.reason);
  } else if (event.type === "RESUME") {
    if (!["blocked", "escalated"].includes(slice.status)) {
      throw new Error(`Slice "${slice.id}" is ${slice.status}, so there is nothing to resume`);
    }
    slice.status = slice.playerBranch ? "awaiting_referee" : "pending";
    slice.workerFailures = 0;
    slice.reason = null;
  } else if (event.type === "ESCALATION") {
    slice.status = "escalated";
    slice.reason = event.reason ?? "NO-GO after max attempts";
  } else if (event.type === "BLOCKED") {
    slice.status = "blocked";
    slice.reason = event.question ?? "Blocked";
  } else {
    throw new Error(`Unknown event type "${event.type}"`);
  }
  return next;
}

export function loadState(file) {
  if (!existsSync(file)) throw new Error(`Orchestrator state file not found: ${file}`);
  return readJson(file);
}

export function saveState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

function readInput(path) {
  return JSON.parse(readFileSync(typeof path === "string" ? path : 0, "utf8"));
}

const COMMANDS = {
  init({ stateFile, flags }) {
    if (existsSync(stateFile) && !flags.force) {
      throw new Error(`A plan already exists: ${stateFile}. Use --force to replace it.`);
    }
    const state = initPlan(readInput(flags.input));
    saveState(stateFile, state);
    return { ok: true, next: nextActions(state) };
  },
  event({ stateFile, flags }) {
    const state = applyEvent(loadState(stateFile), readInput(flags.input));
    saveState(stateFile, state);
    return { ok: true, next: nextActions(state) };
  },
  next: ({ stateFile }) => nextActions(loadState(stateFile)),
  status: ({ stateFile }) =>
    loadState(stateFile).slices.map((s) => ({
      id: s.id,
      status: s.status,
      attempts: s.attempts,
      pr: s.pr,
      reason: s.reason,
    })),
  recover({ stateFile }) {
    const state = applyEvent(loadState(stateFile), { type: "RECOVER_CRASHED" });
    saveState(stateFile, state);
    return { ok: true, next: nextActions(state) };
  },
};

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = Object.hasOwn(COMMANDS, positional[0] ?? "") ? COMMANDS[positional[0]] : null;
  if (!command) {
    console.error(
      "Usage: coach-orchestrator.mjs init | event | next | status | recover [--state <path>] [--input <json file>] [--force]\n" +
        "init and event read JSON from --input, or from standard input.",
    );
    process.exit(2);
  }
  try {
    const stateFile =
      typeof flags.state === "string" ? flags.state : join(primaryRoot(process.cwd()), ORCHESTRATOR_STATE_FILE);
    console.log(JSON.stringify(command({ stateFile, flags }), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
