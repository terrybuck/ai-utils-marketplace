#!/usr/bin/env node
// Deterministic, crash-resumable slice orchestrator for playbook.
// Replaces live-session bookkeeping with a persisted DAG state machine.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { parseArgs, primaryRoot, readJson } from "./common.mjs";

export const ORCHESTRATOR_STATE_FILE = ".playbook/local/orchestrator-state.json";

export function initPlan({ adr, baseBranch = "main", pluginPath, slices }) {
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
      status: "pending",
      attempts: 0,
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
    slice.playerBranch = event.branch ?? slice.playerBranch;
    slice.playerGateResult = event.gateResult ?? null;
    slice.playerReports = event.reports ?? [];
  } else if (event.type === "REFEREE_STARTED") {
    slice.status = "referee_running";
  } else if (event.type === "REFEREE_DONE") {
    slice.status = "done";
    slice.refereeBranch = event.branch ?? slice.refereeBranch;
    slice.pr = event.pr ?? null;
    slice.flags = event.flags ?? [];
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

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0];
  const stateFile =
    typeof flags.state === "string"
      ? flags.state
      : join(primaryRoot(process.cwd()), ORCHESTRATOR_STATE_FILE);

  if (command === "next") {
    console.log(JSON.stringify(nextActions(loadState(stateFile)), null, 2));
  } else if (command === "status") {
    const state = loadState(stateFile);
    console.log(
      JSON.stringify(
        state.slices.map((s) => ({ id: s.id, status: s.status, attempts: s.attempts, pr: s.pr })),
        null,
        2,
      ),
    );
  } else if (command === "recover") {
    const updated = applyEvent(loadState(stateFile), { type: "RECOVER_CRASHED" });
    saveState(stateFile, updated);
    console.log(JSON.stringify({ ok: true, next: nextActions(updated) }, null, 2));
  } else {
    console.error("Usage: coach-orchestrator.mjs next | status | recover [--state <path>]");
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
