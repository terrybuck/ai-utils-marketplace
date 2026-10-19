#!/usr/bin/env node
// Lists approved ADR issues that the coach has not planned yet. Uses no model, so it is safe to run on a schedule.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { parseArgs, repoRoot } from "./common.mjs";

export const APPROVED_LABEL = "adr-approved";
export const PLANNED_LABEL = "playbook-planned";

export function runGh(args, cwd) {
  const result = spawnSync("gh", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  return result.stdout;
}

export function pendingAdrs(issues) {
  return issues
    .filter((issue) => {
      const names = (issue.labels ?? []).map((l) => (typeof l === "string" ? l : l.name));
      return names.includes(APPROVED_LABEL) && !names.includes(PLANNED_LABEL);
    })
    .map((issue) => ({ number: issue.number, title: issue.title, url: issue.url }))
    .sort((a, b) => a.number - b.number);
}

export function watchAdrs({ gh }) {
  const listed = JSON.parse(
    gh(["issue", "list", "--label", APPROVED_LABEL, "--state", "open", "--limit", "200", "--json", "number,title,url,labels"]),
  );
  return { pending: pendingAdrs(listed) };
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const root = repoRoot(process.cwd());
  const out = watchAdrs({ gh: (args) => runGh(args, root) });
  console.log(JSON.stringify(out));
  if (flags["fail-if-pending"] === true && out.pending.length > 0) process.exitCode = 10;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
