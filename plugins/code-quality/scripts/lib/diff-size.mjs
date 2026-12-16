import { execFileSync } from "node:child_process";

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

const PR_CREATE_RE = /\bgh\s+pr\s+create\b/;
const BASE_FLAG_RE = /(?:^|\s)(?:--base|-B)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/;
const RENAME_BRACE_RE = /\{[^{}]*=>\s*([^{}]*)\}/g;
const SIMPLE_RENAME_RE = /^.+\s=>\s(.+)$/;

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

  return { productionLoc, excludedLoc, productionFiles, excludedFiles };
}

export function isPrCreateCommand(command) {
  return PR_CREATE_RE.test(String(command || ""));
}

export function extractPrBaseBranch(command) {
  const match = BASE_FLAG_RE.exec(String(command || ""));
  if (!match) return null;
  return match[1] || match[2] || match[3] || null;
}

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
  } catch {
    return null;
  }
}

export function resolveBaseRef(cwd, explicitBase = null) {
  if (explicitBase) {
    const verified = runGit(["rev-parse", "--verify", "--quiet", explicitBase], cwd);
    if (verified) return explicitBase;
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

export function measurePrDiffSize(cwd, explicitBase = null) {
  const baseRef = resolveBaseRef(cwd, explicitBase);
  if (!baseRef) return null;
  const raw = runGit(["diff", "--numstat", `${baseRef}...HEAD`], cwd);
  if (raw === null) return null;
  return { baseRef, ...parseNumstat(raw) };
}
