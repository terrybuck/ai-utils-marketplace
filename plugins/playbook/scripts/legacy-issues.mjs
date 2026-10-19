#!/usr/bin/env node
// Files one GitHub issue per old-code gate failure. Dedupes by a stable key: tool + file + symbol.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { parseArgs, primaryRoot, readJson, repoRoot } from "./common.mjs";
import { resultPathFor } from "./gate.mjs";

export const LABEL = "playbook-legacy";
const MARKER = /<!-- playbook-key: (.+?) -->/;

export function runGh(args, cwd) {
  const result = spawnSync("gh", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  return result.stdout;
}

export function collectLegacy(result) {
  const items = [];
  for (const [gate, g] of Object.entries(result.gates ?? {})) {
    for (const item of g.legacy ?? []) items.push({ gate, tool: g.tool, threshold: g.threshold, ...item });
  }
  return items;
}

const GATE_LABELS = { crap: "CRAP", mutation: "Mutation", coverage: "Coverage", issues: "Issues", duplication: "Duplication" };

export function issueFor(item, sliceRef) {
  const metric = {
    crap: `CRAP score ${item.value} (maximum ${item.threshold})`,
    mutation: `mutation score ${item.value}% (minimum ${item.threshold}%)`,
    coverage: `${item.value}% of lines covered (minimum ${item.threshold}%)`,
    issues: `${item.value} error(s) for rule ${item.symbol} (maximum ${item.threshold} allowed in changed code)`,
    duplication: `${item.value} duplicated line(s) (maximum ${item.threshold}% in changed code)`,
  }[item.gate] ?? `value ${item.value} (threshold ${item.threshold})`;
  const target = item.symbol === "*" ? item.file : `${item.symbol} in ${item.file}`;
  return {
    title: `${GATE_LABELS[item.gate] ?? item.gate} gate fails in old code: ${target}`,
    body: [
      `Tool: ${item.tool}`,
      `File: ${item.file}`,
      `Symbol: ${item.symbol}`,
      `Result: ${metric}`,
      ...(sliceRef ? [`Found while delivering: ${sliceRef}`] : []),
      "",
      "This code was not changed by the slice, so the failure did not block the slice.",
      `<!-- playbook-key: ${item.key} -->`,
    ].join("\n"),
  };
}

export function fileLegacyIssues({ result, sliceRef, gh, dryRun = false }) {
  const items = collectLegacy(result);
  const existing = new Set();
  if (items.length > 0 && !dryRun) {
    gh(["label", "create", LABEL, "--force", "--description", "Old-code gate failure found by playbook"]);
    const listed = JSON.parse(
      gh(["issue", "list", "--label", LABEL, "--state", "all", "--limit", "1000", "--json", "number,body"]),
    );
    for (const issue of listed) {
      const key = MARKER.exec(issue.body ?? "")?.[1];
      if (key) existing.add(key);
    }
  }
  const created = [];
  const skipped = [];
  for (const item of items) {
    if (existing.has(item.key)) {
      skipped.push(item.key);
      continue;
    }
    existing.add(item.key);
    const { title, body } = issueFor(item, sliceRef);
    if (dryRun) {
      created.push({ key: item.key, title });
      continue;
    }
    const url = gh(["issue", "create", "--title", title, "--body", body, "--label", LABEL]).trim();
    created.push({ key: item.key, url });
  }
  return { created, skipped };
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const root = repoRoot(process.cwd());
  const stateRoot = primaryRoot(process.cwd());
  const resultFile = typeof flags.result === "string" ? flags.result : resultPathFor({ root, stateRoot });
  const out = fileLegacyIssues({
    result: readJson(resultFile),
    sliceRef: typeof flags.slice === "string" ? flags.slice : undefined,
    gh: (args) => runGh(args, root),
    dryRun: flags["dry-run"] === true,
  });
  console.log(JSON.stringify(out));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
