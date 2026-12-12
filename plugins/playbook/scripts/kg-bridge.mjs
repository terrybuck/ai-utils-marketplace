#!/usr/bin/env node
// Optional bridge between playbook slices and locally_hosted_kg (kg CLI).
// Degrades gracefully when kg is absent or offline so delivery never stalls.
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { parseArgs, primaryRoot, readJson, repoRoot, runCommand } from "./common.mjs";
import { resultPathFor, verdictFor } from "./gate.mjs";

function parseJsonSafe(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function hydrateContext({ actionId, query, cwd = process.cwd(), run = runCommand }) {
  if (!actionId && !query) return { ok: false, offline: false, reason: "actionId or query required" };
  const contextOut = actionId
    ? run(`kg context ${actionId}`, { cwd })
    : { status: 0, stdout: "", stderr: "" };
  if (actionId && contextOut.status !== 0) {
    return {
      ok: false,
      offline: contextOut.status === 3 || /not recognized|not found|ENOENT/i.test(contextOut.stderr ?? ""),
      reason: (contextOut.stderr || contextOut.stdout || `kg context exited ${contextOut.status}`).trim(),
    };
  }
  let relevant = null;
  if (query) {
    const escaped = query.replaceAll('"', '\\"');
    const relOut = run(`kg relevant "${escaped}"`, { cwd });
    if (relOut.status === 0) relevant = parseJsonSafe(relOut.stdout) ?? relOut.stdout.trim();
  }
  return {
    ok: true,
    offline: false,
    context: actionId ? (parseJsonSafe(contextOut.stdout) ?? contextOut.stdout.trim()) : null,
    relevant,
  };
}

export function syncGateResult({
  result,
  actionId,
  artifactId,
  actor = process.env.KG_ACTOR || "agent:playbook",
  cwd = process.cwd(),
  run = runCommand,
}) {
  if (!result || !result.gates) return { ok: false, synced: false, reason: "invalid gate result" };
  const verdict = verdictFor(result);
  const gateStatus = verdict.verdict === "GO" ? "pass" : "fail";
  const summaryText = `Verdict ${verdict.verdict}: ${verdict.gates.map((g) => `${g.gate}=${g.verdict}`).join(", ")}`;
  const actions = [];

  if (artifactId) {
    const out = run(
      `kg set-gate -a ${actor} ${artifactId} ${gateStatus} --summary="${summaryText.replaceAll('"', "'")}" -r "Synced from playbook gate.mjs"`,
      { cwd },
    );
    if (out.status !== 0) {
      return {
        ok: false,
        offline: out.status === 3 || /not recognized|not found|ENOENT/i.test(out.stderr ?? ""),
        synced: false,
        reason: (out.stderr || out.stdout || `kg set-gate exited ${out.status}`).trim(),
      };
    }
    actions.push({ op: "set-gate", artifactId, status: gateStatus });
  }

  if (actionId && verdict.verdict === "NO-GO") {
    const failing = Object.entries(result.gates)
      .filter(([, g]) => ["fail", "error"].includes(g.status))
      .map(([name, g]) => `${name}: ${g.reason ?? `${g.blocking?.length ?? 0} blocking`}`);
    const findingId = `fnd:gate-${actionId.replace(/^act:/, "")}`;
    const details = failing.join("; ").replaceAll('"', "'").slice(0, 240);
    const out = run(
      `kg finding -a ${actor} ${findingId} ${actionId} -k gate_failure -t "Playbook gate NO-GO" --summary="${details}" --blocking -r "Recorded by playbook kg-bridge"`,
      { cwd },
    );
    if (out.status !== 0) {
      return {
        ok: false,
        offline: out.status === 3 || /not recognized|not found|ENOENT/i.test(out.stderr ?? ""),
        synced: actions.length > 0,
        actions,
        reason: (out.stderr || out.stdout || `kg finding exited ${out.status}`).trim(),
      };
    }
    actions.push({ op: "finding", findingId, actionId });
  }

  return { ok: true, offline: false, synced: actions.length > 0, verdict: verdict.verdict, actions };
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0];
  const root = repoRoot(process.cwd());
  const stateRoot = primaryRoot(process.cwd());

  if (command === "hydrate") {
    const out = hydrateContext({
      actionId: typeof flags.action === "string" ? flags.action : undefined,
      query: typeof flags.query === "string" ? flags.query : undefined,
      cwd: root,
    });
    console.log(JSON.stringify(out));
    process.exit(0);
  }

  if (command === "sync-gates") {
    const file = typeof flags.result === "string" ? flags.result : resultPathFor({ root, stateRoot });
    if (!existsSync(file)) {
      console.log(JSON.stringify({ ok: false, synced: false, reason: "gate-result.json not found" }));
      process.exit(0);
    }
    const out = syncGateResult({
      result: readJson(file),
      actionId: typeof flags.action === "string" ? flags.action : undefined,
      artifactId: typeof flags.artifact === "string" ? flags.artifact : undefined,
      cwd: root,
    });
    console.log(JSON.stringify(out));
    process.exit(0);
  }

  console.error("Usage: kg-bridge.mjs hydrate --action <id> [--query <text>] | sync-gates [--action <id>] [--artifact <id>]");
  process.exit(2);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
