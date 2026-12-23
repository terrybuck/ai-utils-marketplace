#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const DEFAULT_MAX_PR_LOC = 200;
export const MAX_REPORTED_COMMENTS = 50;

const EXCLUDED_PATH_PATTERNS = [
  /(^|\/)(__tests__|__mocks__|tests?|specs?|fixtures?)(\/|$)/i,
  /\.(test|spec|e2e|cy)\.[^/]+$/i,
  /_test\.(go|py)$/i,
  /(^|\/)test_[^/]+\.py$/i,
  /(Test|Tests|Spec|Specs)\.(cs|java|kt)$/,
  /\.snap$/i,
  /\.min\.(js|css)$/i,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|Gemfile\.lock|poetry\.lock|composer\.lock|go\.sum|flake\.lock|packages\.lock\.json)$/,
];

const RENAME_BRACE_RE = /\{[^{}]*=>\s*([^{}]*)\}/g;
const SIMPLE_RENAME_RE = /^.+\s=>\s(.+)$/;
const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const COMMENT_LINE_RE = /^(?:\/\/|\/\*|\*(?:\s|\/|$)|#(?!\!)(?:\s|$)|<!--|--\s)/;
const DISABLE_DIRECTIVE_RE = /\b(?:eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|nolint|noqa)\b/i;
const DOC_EXTENSION_RE = /\.(md|mdx|txt|rst|adoc|json|yaml|yml|toml)$/i;

export function isExcludedFile(filePath) {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  return EXCLUDED_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function normalizeDiffPath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (trimmed.includes("{") && trimmed.includes("=>")) {
    return trimmed
      .replace(RENAME_BRACE_RE, "$1")
      .replace(/\/+/g, "/")
      .replace(/^\//, "");
  }
  const simpleMatch = SIMPLE_RENAME_RE.exec(trimmed);
  return simpleMatch ? simpleMatch[1].trim() : trimmed;
}

export function parseNumstat(rawOutput) {
  let productionLoc = 0;
  let excludedLoc = 0;
  const productionFiles = [];
  const excludedFiles = [];

  for (const line of String(rawOutput || "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;

    const added = Number(parts[0]);
    const deleted = Number(parts[1]);
    if (!Number.isFinite(added) || !Number.isFinite(deleted)) continue;

    const filePath = normalizeDiffPath(parts.slice(2).join("\t"));
    const changed = added + deleted;

    if (isExcludedFile(filePath)) {
      excludedLoc += changed;
      excludedFiles.push({ filePath, changed });
    } else {
      productionLoc += changed;
      productionFiles.push({ filePath, changed });
    }
  }

  productionFiles.sort((a, b) => b.changed - a.changed);
  return { productionLoc, excludedLoc, productionFiles, excludedFiles };
}

export function parseAddedComments(rawDiff, maxEntries = MAX_REPORTED_COMMENTS) {
  const comments = [];
  let totalAddedComments = 0;
  let currentFile = null;
  let currentLine = 0;

  for (const line of String(rawDiff || "").split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("+++ /dev/null")) {
      currentFile = null;
      continue;
    }
    const hunk = HUNK_HEADER_RE.exec(line);
    if (hunk) {
      currentLine = Number(hunk[1]);
      continue;
    }
    if (!currentFile || DOC_EXTENSION_RE.test(currentFile) || isExcludedFile(currentFile)) {
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const content = line.slice(1).trim();
      if (COMMENT_LINE_RE.test(content)) {
        totalAddedComments += 1;
        if (comments.length < maxEntries) {
          comments.push({
            file: currentFile,
            line: currentLine,
            text: content.slice(0, 120),
            isDisableDirective: DISABLE_DIRECTIVE_RE.test(content),
          });
        }
      }
      currentLine += 1;
    }
  }

  return { totalAddedComments, comments };
}

export function parseArgs(argv, env = process.env) {
  const options = {
    base: null,
    cwd: process.cwd(),
    limit: parsePositiveInt(env.CODE_QUALITY_MAX_PR_LOC, DEFAULT_MAX_PR_LOC),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base" && argv[i + 1]) {
      options.base = argv[++i];
    } else if (arg === "--cwd" && argv[i + 1]) {
      options.cwd = argv[++i];
    } else if (arg === "--limit" && argv[i + 1]) {
      options.limit = parsePositiveInt(argv[++i], options.limit);
    }
  }
  return options;
}

function parsePositiveInt(raw, fallback) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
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
  if (explicitBase) {
    if (runGit(["rev-parse", "--verify", "--quiet", explicitBase], cwd)) return explicitBase;
    const remoteRef = `origin/${explicitBase}`;
    if (runGit(["rev-parse", "--verify", "--quiet", remoteRef], cwd)) return remoteRef;
  }

  const originHead = runGit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd);
  if (originHead) return originHead;

  for (const candidate of ["origin/main", "main", "origin/master", "master"]) {
    if (runGit(["rev-parse", "--verify", "--quiet", candidate], cwd)) return candidate;
  }
  return null;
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
  const options = parseArgs(process.argv.slice(2));
  const result = checkPrQuality(options);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
