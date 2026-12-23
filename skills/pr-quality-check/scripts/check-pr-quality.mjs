#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_MAX_PR_LOC = 200;
export const MAX_REPORTED_COMMENTS = 50;

const LOCKFILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
  "packages.lock.json",
]);

const NON_PROD_PATTERNS = [
  /(^|\/)(__tests__|__mocks__|tests?|specs?|fixtures?)(\/|$)/i,
  /\.(test|spec|e2e|cy)\.[^/]+$/i,
  /_test\.(go|py)$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /(Test|Tests|Spec|Specs)\.(cs|java|kt)$/,
  /\.(snap|min\.js|min\.css)$/i,
];

const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const COMMENT_LINE_RE = /^(?:\/\/|\/\*|\*(?:\s|\/|$)|#(?!\!)(?:\s|$)|<!--|--\s)/;
const DISABLE_DIRECTIVE_RE = /\b(?:eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|nolint|noqa)\b/i;
const DOC_EXTENSION_RE = /\.(md|mdx|txt|rst|adoc|json|yaml|yml|toml)$/i;

export function isExcludedFile(filePath) {
  const posixPath = String(filePath || "").replace(/\\/g, "/");
  if (LOCKFILES.has(basename(posixPath))) return true;
  return NON_PROD_PATTERNS.some((rx) => rx.test(posixPath));
}

function cleanRenamePath(raw) {
  const path = String(raw || "").trim();
  if (path.includes("{") && path.includes("=>")) {
    return path.replace(/\{[^{}]*=>\s*([^{}]*)\}/g, "$1").replace(/\/+/g, "/").replace(/^\//, "");
  }
  const arrowIdx = path.indexOf(" => ");
  return arrowIdx >= 0 ? path.slice(arrowIdx + 4).trim() : path;
}

export function parseNumstat(rawOutput) {
  const summary = { productionLoc: 0, excludedLoc: 0, productionFiles: [], excludedFiles: [] };

  for (const row of String(rawOutput || "").split(/\r?\n/)) {
    const [rawAdd, rawDel, ...rest] = row.split("\t");
    if (!rest.length) continue;
    const delta = Number(rawAdd) + Number(rawDel);
    if (!Number.isFinite(delta)) continue;

    const filePath = cleanRenamePath(rest.join("\t"));
    const bucket = isExcludedFile(filePath) ? "excluded" : "production";
    summary[`${bucket}Loc`] += delta;
    summary[`${bucket}Files`].push({ filePath, changed: delta });
  }

  summary.productionFiles.sort((a, b) => b.changed - a.changed);
  return summary;
}

export function parseAddedComments(rawDiff, maxEntries = MAX_REPORTED_COMMENTS) {
  const comments = [];
  let totalAddedComments = 0;
  let activeFile = null;
  let lineNo = 0;

  for (const line of String(rawDiff || "").split(/\r?\n/)) {
    if (line.startsWith("+++ ")) {
      activeFile = line.startsWith("+++ b/") ? line.slice(6).trim() : null;
      continue;
    }
    const hunk = HUNK_HEADER_RE.exec(line);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (!activeFile || DOC_EXTENSION_RE.test(activeFile) || isExcludedFile(activeFile)) {
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const content = line.slice(1).trim();
      if (COMMENT_LINE_RE.test(content)) {
        totalAddedComments += 1;
        if (comments.length < maxEntries) {
          comments.push({
            file: activeFile,
            line: lineNo,
            text: content.slice(0, 120),
            isDisableDirective: DISABLE_DIRECTIVE_RE.test(content),
          });
        }
      }
      lineNo += 1;
    }
  }

  return { totalAddedComments, comments };
}

function parsePositiveInt(raw, fallback) {
  const n = Number(String(raw ?? "").trim());
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    base: null,
    cwd: process.cwd(),
    limit: parsePositiveInt(env.CODE_QUALITY_MAX_PR_LOC, DEFAULT_MAX_PR_LOC),
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--base" && argv[i + 1]) opts.base = argv[++i];
    else if (argv[i] === "--cwd" && argv[i + 1]) opts.cwd = argv[++i];
    else if (argv[i] === "--limit" && argv[i + 1]) opts.limit = parsePositiveInt(argv[++i], opts.limit);
  }
  return opts;
}

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trimEnd();
  } catch {
    return null;
  }
}

export function resolveBaseRef(cwd, explicitBase = null) {
  const originHead = runGit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd);
  const candidates = [
    explicitBase,
    explicitBase ? `origin/${explicitBase}` : null,
    originHead,
    "origin/main",
    "main",
    "origin/master",
    "master",
  ].filter(Boolean);

  return candidates.find((ref) => runGit(["rev-parse", "--verify", "--quiet", ref], cwd)) || null;
}

export function checkPrQuality({ cwd = process.cwd(), base = null, limit = DEFAULT_MAX_PR_LOC } = {}) {
  const baseRef = resolveBaseRef(cwd, base);
  if (!baseRef) {
    return { error: "Could not resolve base branch; pass --base <branch>." };
  }

  const numstatRaw = runGit(["diff", "--numstat", `${baseRef}...HEAD`], cwd);
  if (numstatRaw === null) {
    return { error: `Failed to compute git diff against ${baseRef}.` };
  }

  const diffStats = parseNumstat(numstatRaw);
  const diffRaw = runGit(["diff", "-U0", `${baseRef}...HEAD`], cwd) || "";
  const commentAudit = parseAddedComments(diffRaw);
  const statusRaw = runGit(["status", "--porcelain"], cwd) || "";
  const exceedsLimit = diffStats.productionLoc > limit;

  return {
    baseRef,
    limit,
    productionLoc: diffStats.productionLoc,
    excludedLoc: diffStats.excludedLoc,
    exceedsLimit,
    hasUncommittedChanges: statusRaw.trim().length > 0,
    productionFiles: diffStats.productionFiles,
    totalAddedComments: commentAudit.totalAddedComments,
    addedComments: commentAudit.comments,
    nudge: exceedsLimit
      ? `This PR changes ${diffStats.productionLoc} production lines vs ${baseRef} (soft limit ${limit}). Consider splitting into stacked PRs along a clean seam; keep together if splitting would hurt clarity or cohesion.`
      : null,
  };
}

function main() {
  const result = checkPrQuality(parseArgs(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
