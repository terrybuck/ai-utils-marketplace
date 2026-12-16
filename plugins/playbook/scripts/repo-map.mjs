#!/usr/bin/env node
// Deterministic structural repo-map extractor (zero LLM cost).
// Extracts exported symbols and local imports for JS/TS/C# files so agents
// get codebase topology alongside KG governance context without grepping.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { parseArgs, repoRoot } from "./common.mjs";

const IGNORED_DIRS = new Set([
  ".git",
  ".kg",
  ".playbook",
  "node_modules",
  "dist",
  "build",
  "coverage",
  "reports",
  "bin",
  "obj",
  "StrykerOutput",
  "TestResults",
]);

const CODE_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".cs"]);

function walkCodeFiles(root, maxFiles = 500) {
  const files = [];
  const visit = (dir) => {
    if (files.length >= maxFiles) return;
    let entries = [];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      const full = join(dir, entry);
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!IGNORED_DIRS.has(entry)) visit(full);
      } else if (CODE_EXTS.has(extname(entry).toLowerCase())) {
        files.push(full);
      }
    }
  };
  visit(root);
  return files;
}

export function extractSymbols(source, ext) {
  const symbols = new Set();
  const imports = new Set();

  if (ext === ".cs") {
    for (const m of source.matchAll(/\bpublic\s+(?:sealed\s+|abstract\s+|static\s+|partial\s+)*(?:class|interface|record|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
      symbols.add(m[1]);
    }
    for (const m of source.matchAll(/^\s*using\s+([A-Za-z0-9_.]+)\s*;/gm)) {
      imports.add(m[1]);
    }
  } else {
    for (const m of source.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) {
      symbols.add(m[1]);
    }
    for (const m of source.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
      for (const part of m[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) symbols.add(name);
      }
    }
    for (const m of source.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.[^"']+)["']/g)) {
      imports.add(m[1]);
    }
  }

  return {
    exports: [...symbols].sort(),
    imports: [...imports].sort(),
  };
}

export function buildRepoMap(root, { maxFiles = 500 } = {}) {
  const files = walkCodeFiles(root, maxFiles);
  const entries = [];
  for (const full of files) {
    const rel = relative(root, full).replaceAll("\\", "/");
    const ext = extname(full).toLowerCase();
    let source = "";
    try {
      source = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const { exports: exported, imports } = extractSymbols(source, ext);
    if (exported.length === 0 && imports.length === 0) continue;
    entries.push({ file: rel, exports: exported, imports });
  }
  return { root, count: entries.length, entries };
}

export function formatRepoMap(map) {
  const lines = [`# Repo Map (${map.count} files)`];
  for (const entry of map.entries) {
    const exp = entry.exports.length > 0 ? `exports [${entry.exports.join(", ")}]` : "exports []";
    const imp = entry.imports.length > 0 ? ` -> imports [${entry.imports.join(", ")}]` : "";
    lines.push(`- ${entry.file}: ${exp}${imp}`);
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const root = typeof flags.dir === "string" ? flags.dir : repoRoot(process.cwd());
  const maxFiles = typeof flags["max-files"] === "string" ? Number(flags["max-files"]) : 500;
  const map = buildRepoMap(root, { maxFiles: Number.isFinite(maxFiles) ? maxFiles : 500 });
  if (flags.json) {
    console.log(JSON.stringify(map, null, 2));
  } else {
    process.stdout.write(formatRepoMap(map));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
