#!/usr/bin/env node
// Coach-only. Detects the stack, installs gate libraries, and records what is installed.
// Players and referees never run this script.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { buildProfile, checkTool, detectStacks } from "./catalog.mjs";
import {
  TOOLCHAIN_FILE,
  VERIFICATION_FILE,
  parseArgs,
  primaryRoot,
  readJson,
  repoRoot,
  runCommand,
  sha256,
} from "./common.mjs";

export function detect(root) {
  const stacks = detectStacks(root);
  return { status: stacks.length === 1 ? "ok" : stacks.length === 0 ? "none" : "ambiguous", stacks };
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function readState(stateRoot) {
  const file = join(stateRoot, VERIFICATION_FILE);
  return existsSync(file) ? readJson(file) : null;
}

function gateAvailability(toolchain, tools) {
  const gates = {};
  for (const [gate, def] of Object.entries(toolchain.gates)) {
    const gateTools = toolchain.tools.filter((t) => [].concat(t.gate).includes(gate)).map((t) => t.name);
    const missing = gateTools.filter((name) => tools[name]?.status !== "installed");
    gates[gate] = missing.length === 0
      ? { available: true, tool: def.tool }
      : {
          available: false,
          tool: def.tool,
          reason: missing.map((n) => `${n}: ${tools[n]?.reason ?? tools[n]?.status ?? "unknown"}`).join("; "),
        };
  }
  return gates;
}

function saveState(stateRoot, toolchain, toolchainText, tools, installed) {
  const state = {
    version: 1,
    stack: toolchain.stack,
    toolchainHash: sha256(toolchainText),
    updatedAt: new Date().toISOString(),
    installed,
    tools,
    gates: gateAvailability(toolchain, tools),
  };
  writeFile(join(stateRoot, VERIFICATION_FILE), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

function ensureIgnored(root) {
  const file = join(root, ".gitignore");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (text.split(/\r?\n/).some((line) => line.trim() === ".playbook/local/")) return;
  writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}.playbook/local/\n`);
}

function tail(text) {
  return text.trim().split(/\r?\n/).slice(-3).join(" | ");
}

export function setup({ root, stateRoot = root, stack, run = runCommand }) {
  ensureIgnored(root);
  const found = detect(root);
  const chosen = stack ?? (found.status === "ok" ? found.stacks[0] : undefined);
  if (!chosen) return { status: found.status === "none" ? "no-stack" : "ambiguous-stack", stacks: found.stacks };

  const toolchain = buildProfile(chosen, root);
  const toolchainText = `${JSON.stringify({ version: 1, ...toolchain }, null, 2)}\n`;
  const toolchainDoc = JSON.parse(toolchainText);
  writeFile(join(root, TOOLCHAIN_FILE), toolchainText);

  const previous = readState(stateRoot);
  const installed = [...(previous?.installed ?? [])];
  const tools = {};
  for (const tool of toolchain.tools) {
    let result = checkTool(root, tool.check);
    let installedByPlaybook = false;
    if (!result.installed) {
      let failure = null;
      for (const command of tool.install) {
        const out = run(command, { cwd: root });
        if (out.status !== 0) {
          failure = `install failed: ${tail(out.stderr || out.stdout)}`;
          break;
        }
      }
      if (!failure) {
        const before = result.reason;
        result = checkTool(root, tool.check);
        installedByPlaybook = result.installed;
        failure = result.installed ? null : (result.reason ?? before ?? "not found after install");
      }
      if (failure) {
        tools[tool.name] = { status: "failed", reason: failure };
        continue;
      }
    }
    tools[tool.name] = { status: "installed", version: result.version, ecosystem: tool.ecosystem };
    const index = installed.findIndex((i) => i.name === tool.name);
    const entry = {
      name: tool.name,
      ecosystem: tool.ecosystem,
      version: result.version,
      installedBy: installedByPlaybook ? "playbook" : (installed[index]?.installedBy ?? "preexisting"),
      installedAt: installedByPlaybook ? new Date().toISOString() : (installed[index]?.installedAt ?? null),
    };
    if (index === -1) installed.push(entry);
    else installed[index] = entry;
  }

  const state = saveState(stateRoot, toolchainDoc, toolchainText, tools, installed);
  const unavailable = Object.entries(state.gates)
    .filter(([, g]) => !g.available)
    .map(([gate, g]) => ({ gate, tool: g.tool, reason: g.reason }));
  return {
    status: unavailable.length === 0 ? "ok" : "degraded",
    stack: chosen,
    toolchainFile: TOOLCHAIN_FILE,
    verificationFile: VERIFICATION_FILE,
    installedByPlaybook: installed.filter((i) => i.installedBy === "playbook").map((i) => i.name),
    unavailable,
  };
}

// Fast check using the recorded list. Does not install anything.
export function verify({ root, stateRoot = root }) {
  const toolchainFile = join(root, TOOLCHAIN_FILE);
  if (!existsSync(toolchainFile)) return { status: "missing-toolchain" };
  const state = readState(stateRoot);
  if (!state) return { status: "not-verified" };
  const toolchainText = readFileSync(toolchainFile, "utf8");
  if (state.toolchainHash !== sha256(toolchainText)) return { status: "stale" };

  const toolchain = JSON.parse(toolchainText);
  const tools = {};
  for (const tool of toolchain.tools) {
    const result = checkTool(root, tool.check);
    tools[tool.name] = result.installed
      ? { status: "installed", version: result.version, ecosystem: tool.ecosystem }
      : { status: "failed", reason: result.reason ?? "missing" };
  }
  const updated = saveState(stateRoot, toolchain, toolchainText, tools, state.installed);
  const unavailable = Object.entries(updated.gates)
    .filter(([, g]) => !g.available)
    .map(([gate, g]) => ({ gate, tool: g.tool, reason: g.reason }));
  return { status: unavailable.length === 0 ? "ok" : "degraded", unavailable };
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const root = repoRoot(process.cwd());
  const stateRoot = primaryRoot(process.cwd());
  const command = positional[0];
  let result;
  if (command === "detect") result = detect(root);
  else if (command === "setup") result = setup({ root, stateRoot, stack: flags.stack });
  else if (command === "verify") result = verify({ root, stateRoot });
  else {
    console.error("Usage: toolchain.mjs detect | setup [--stack node|dotnet] | verify");
    process.exit(2);
  }
  console.log(JSON.stringify(result));
  process.exit(["ok", "degraded"].includes(result.status) ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
