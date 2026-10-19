import assert from "node:assert/strict";
import test from "node:test";

import { APPROVED_LABEL, PLANNED_LABEL, pendingAdrs, watchAdrs } from "../scripts/adr-watch.mjs";

const issue = (number, ...labels) => ({ number, title: `ADR ${number}`, url: `u/${number}`, labels: labels.map((name) => ({ name })) });

test("pendingAdrs keeps approved ADRs that are not planned, sorted by number", () => {
  const pending = pendingAdrs([
    issue(9, APPROVED_LABEL),
    issue(3, APPROVED_LABEL, PLANNED_LABEL),
    issue(5, "adr"),
    issue(2, APPROVED_LABEL),
  ]);
  assert.deepEqual(pending.map((p) => p.number), [2, 9]);
});

test("pendingAdrs accepts plain string labels", () => {
  assert.equal(pendingAdrs([{ number: 1, labels: [APPROVED_LABEL] }]).length, 1);
});

test("watchAdrs asks gh for open approved issues only", () => {
  let args;
  const out = watchAdrs({
    gh: (a) => {
      args = a;
      return JSON.stringify([issue(4, APPROVED_LABEL)]);
    },
  });
  assert.deepEqual(out.pending.map((p) => p.number), [4]);
  assert.ok(args.includes(APPROVED_LABEL));
  assert.ok(args.includes("open"));
});
