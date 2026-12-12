import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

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
