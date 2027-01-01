import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { applyEvent, initPlan, loadState, nextActions, saveState } from "../scripts/coach-orchestrator.mjs";

test("nextActions schedules independent slices in parallel and stacks dependents on predecessor refereeBranch", () => {
  let state = initPlan({
    adr: "#10",
    baseBranch: "main",
    pluginPath: "/plugins/playbook",
    slices: [
      { id: "#11", dependsOn: [], kgActionId: "act:s1" },
      { id: "#12", dependsOn: [], kgActionId: "act:s2" },
      { id: "#13", dependsOn: ["#11"], kgActionId: "act:s3" },
    ],
  });

  const initial = nextActions(state);
  assert.deepEqual(initial.map((a) => `${a.role}:${a.slice}`), ["player:#11", "player:#12"]);
  assert.match(initial[0].kickoff, /kg_action_id: act:s1/);

  state = applyEvent(state, { type: "PLAYER_STARTED", slice: "#11" });
  state = applyEvent(state, {
    type: "PLAYER_DONE",
    slice: "#11",
    branch: "slice/11-player",
    gateResult: "/tmp/gate-result.json",
  });

  const afterPlayer = nextActions(state);
  const refAction = afterPlayer.find((a) => a.slice === "#11");
  assert.equal(refAction.role, "referee");
  assert.match(refAction.kickoff, /player_branch: slice\/11-player/);
  assert.match(refAction.kickoff, /adr: #10/);

  state = applyEvent(state, { type: "REFEREE_STARTED", slice: "#11" });
  state = applyEvent(state, {
    type: "REFEREE_DONE",
    slice: "#11",
    branch: "slice/11-pr",
    pr: "https://github.com/org/repo/pull/20",
  });

  const unlocked = nextActions(state).find((a) => a.slice === "#13");
  assert.equal(unlocked.role, "player");
  assert.equal(unlocked.base, "slice/11-pr");
});

test("RECOVER_CRASHED resets in-flight sessions without losing completed slices and persists to disk", () => {
  let state = initPlan({
    adr: "#10",
    baseBranch: "main",
    pluginPath: "/plugins/playbook",
    slices: [
      { id: "#11", dependsOn: [] },
      { id: "#12", dependsOn: [] },
    ],
  });
  state = applyEvent(state, { type: "PLAYER_STARTED", slice: "#11" });
  state = applyEvent(state, { type: "PLAYER_DONE", slice: "#11", branch: "b11" });
  state = applyEvent(state, { type: "REFEREE_STARTED", slice: "#11" });
  state = applyEvent(state, { type: "PLAYER_STARTED", slice: "#12" });

  const file = join(mkdtempSync(join(tmpdir(), "playbook-orch-")), "state.json");
  saveState(file, state);
  const recovered = applyEvent(loadState(file), { type: "RECOVER_CRASHED" });

  assert.equal(recovered.slices[0].status, "awaiting_referee");
  assert.equal(recovered.slices[1].status, "pending");
  assert.deepEqual(
    nextActions(recovered).map((a) => `${a.role}:${a.slice}`),
    ["referee:#11", "player:#12"],
  );
});

test("ESCALATION and BLOCKED stop slice progression cleanly", () => {
  let state = initPlan({
    adr: "#10",
    baseBranch: "main",
    pluginPath: "/plugins/playbook",
    slices: [{ id: "#11", dependsOn: [] }],
  });
  state = applyEvent(state, { type: "ESCALATION", slice: "#11", reason: "3 attempts failed" });
  assert.equal(state.slices[0].status, "escalated");
  assert.equal(nextActions(state).length, 0);
});

const plan = (slices) => ({ adr: "#10", baseBranch: "main", pluginPath: "/plugins/playbook", slices });

test("nextActions carries the routing facts and never names a model", () => {
  let state = initPlan(plan([{ id: "#11", modelTier: "frontier", budgetUsdCap: 4 }, { id: "#12" }]));
  const [routed, unrouted] = nextActions(state);
  assert.deepEqual([routed.modelTier, routed.budgetUsdCap, routed.attempt], ["frontier", 4, 1]);
  assert.deepEqual([unrouted.modelTier, unrouted.budgetUsdCap, unrouted.attempt], [null, null, 1]);
  assert.doesNotMatch(routed.kickoff, /model/i);

  state = applyEvent(state, { type: "PLAYER_DONE", slice: "#11", branch: "b11" });
  const referee = nextActions(state)[0];
  assert.deepEqual([referee.role, referee.modelTier, referee.playerBranch], ["referee", "frontier", "b11"]);
});

test("initPlan rejects plans that the orchestrator cannot run", () => {
  assert.throws(() => initPlan(plan([{ id: "#11", modelTier: "huge" }])), /unknown modelTier "huge"/);
  assert.throws(() => initPlan(plan([{ id: "#11", budgetUsdCap: 0 }])), /invalid budgetUsdCap/);
  assert.throws(() => initPlan(plan([{ id: "#11", dependsOn: ["#9"] }])), /unknown slice "#9"/);
  assert.throws(() => initPlan(plan([{ id: "#11" }, { id: "#11" }])), /unique/);
  assert.throws(() => initPlan(plan([])), /at least one slice/);
  assert.throws(() => initPlan({ slices: [{ id: "#11" }] }), /adr and pluginPath/);
});

test("WORKER_FAILED retries the same role once, then blocks until RESUME", () => {
  let state = initPlan(plan([{ id: "#11" }]));
  state = applyEvent(state, { type: "PLAYER_STARTED", slice: "#11" });
  state = applyEvent(state, { type: "WORKER_FAILED", slice: "#11", reason: "timed out" });
  assert.deepEqual([nextActions(state)[0].role, nextActions(state)[0].attempt], ["player", 2]);

  state = applyEvent(state, { type: "PLAYER_DONE", slice: "#11", branch: "b11" });
  state = applyEvent(state, { type: "REFEREE_STARTED", slice: "#11" });
  state = applyEvent(state, { type: "WORKER_FAILED", slice: "#11", reason: "crashed" });
  assert.equal(nextActions(state)[0].role, "referee");
  state = applyEvent(state, { type: "REFEREE_STARTED", slice: "#11" });
  state = applyEvent(state, { type: "WORKER_FAILED", slice: "#11", reason: "crashed again" });
  assert.deepEqual([state.slices[0].status, state.slices[0].reason], ["blocked", "crashed again"]);
  assert.deepEqual(nextActions(state), []);

  state = applyEvent(state, { type: "RESUME", slice: "#11" });
  assert.equal(nextActions(state)[0].role, "referee");
  assert.throws(() => applyEvent(state, { type: "RESUME", slice: "#11" }), /nothing to resume/);
});

test("the command line creates a plan, applies events, and refuses to replace a plan", () => {
  const script = fileURLToPath(new URL("../scripts/coach-orchestrator.mjs", import.meta.url));
  const state = join(mkdtempSync(join(tmpdir(), "playbook-orch-cli-")), "state.json");
  const run = (args, input) =>
    spawnSync(process.execPath, [script, ...args, "--state", state], {
      encoding: "utf8",
      input: input === undefined ? "" : JSON.stringify(input),
    });

  assert.match(run(["next"]).stderr, /state file not found/);
  const created = run(["init"], plan([{ id: "#11" }]));
  assert.equal(created.status, 0, created.stderr);
  assert.equal(JSON.parse(created.stdout).next[0].role, "player");
  assert.match(run(["init"], plan([{ id: "#12" }])).stderr, /already exists/);

  assert.equal(run(["event"], { type: "PLAYER_DONE", slice: "#11", branch: "b11" }).status, 0);
  assert.equal(JSON.parse(run(["next"]).stdout)[0].role, "referee");
  assert.equal(JSON.parse(run(["status"]).stdout)[0].status, "awaiting_referee");
  assert.equal(JSON.parse(run(["recover"]).stdout).ok, true);
  assert.match(run(["event"], { type: "NOPE", slice: "#11" }).stderr, /Unknown event type/);
  assert.equal(run(["toString"]).status, 2);
});
