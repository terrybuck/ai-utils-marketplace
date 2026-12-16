import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_RULES = {
  mode: "route",
  advisory: true,
  nonCodePatterns: ["*.md", "**/*.md", "LICENSE", "LICENSE.*", ".gitignore"],
  securityPaths: [
    "**/auth/**",
    "**/security/**",
    "**/*token*",
    "**/*secret*",
    "**/*oauth*",
    "**/docker-compose*.yml",
    "**/.github/workflows/**",
  ],
  testPaths: ["**/*.test.*", "**/*.spec.*", "**/tests/**", "**/__tests__/**"],
  maxTrivialLines: 40,
  skipConfidenceThreshold: 0.8,
  invariants: [],
};

const VALID_MODES = new Set(["route", "gate"]);

export function normalizePath(filePath) {
  return String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function escapeRegex(text) {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

export function matchGlob(filePath, pattern) {
  const target = normalizePath(filePath);
  const pat = normalizePath(pattern);
  const tokens = pat.split(/(\*\*\/|\*\*|\*)/);
  const regexBody = tokens
    .map((tok) => {
      if (tok === "**/") return "(?:.*/)?";
      if (tok === "**") return ".*";
      if (tok === "*") return "[^/]*";
      return escapeRegex(tok);
    })
    .join("");
  return new RegExp(`^${regexBody}$`).test(target);
}

export function matchesAny(filePath, patterns = []) {
  return patterns.some((pat) => matchGlob(filePath, pat));
}

function mergeUnique(base, extra) {
  return [...new Set([...base, ...(Array.isArray(extra) ? extra : [])])];
}

export function parseRulesJson(rawText) {
  const parsed = JSON.parse(rawText);
  const mode = VALID_MODES.has(parsed.mode) ? parsed.mode : DEFAULT_RULES.mode;
  return {
    mode,
    advisory: typeof parsed.advisory === "boolean" ? parsed.advisory : DEFAULT_RULES.advisory,
    nonCodePatterns: Array.isArray(parsed.nonCodePatterns) ? parsed.nonCodePatterns : DEFAULT_RULES.nonCodePatterns,
    securityPaths: mergeUnique(DEFAULT_RULES.securityPaths, parsed.securityPaths),
    testPaths: Array.isArray(parsed.testPaths) ? parsed.testPaths : DEFAULT_RULES.testPaths,
    maxTrivialLines: Number.isFinite(parsed.maxTrivialLines) ? parsed.maxTrivialLines : DEFAULT_RULES.maxTrivialLines,
    skipConfidenceThreshold: Number.isFinite(parsed.skipConfidenceThreshold)
      ? parsed.skipConfidenceThreshold
      : DEFAULT_RULES.skipConfidenceThreshold,
    invariants: Array.isArray(parsed.invariants) ? parsed.invariants : DEFAULT_RULES.invariants,
  };
}

export function loadRules(repoRoot = process.cwd(), overlayPath = ".review/rules.json") {
  const fullPath = join(repoRoot, overlayPath);
  if (!existsSync(fullPath)) return { ...DEFAULT_RULES };
  return parseRulesJson(readFileSync(fullPath, "utf8"));
}

export function isNonCodeDiff(files, rules = DEFAULT_RULES) {
  if (!Array.isArray(files) || files.length === 0) return true;
  return files.every((f) => matchesAny(f, rules.nonCodePatterns));
}

export function buildDeterministicFocus(files, rules = DEFAULT_RULES) {
  const buckets = { spec: [], security: [], test: [], "low-risk": [] };
  for (const raw of files) {
    const file = normalizePath(raw);
    if (matchesAny(file, rules.nonCodePatterns)) {
      buckets["low-risk"].push(file);
    } else if (matchesAny(file, rules.testPaths)) {
      buckets.test.push(file);
    } else if (matchesAny(file, rules.securityPaths)) {
      buckets.security.push(file);
    } else {
      buckets.spec.push(file);
    }
  }
  return buckets;
}

export function rolesFromFocus(buckets) {
  const roles = [];
  if (buckets.spec.length > 0 || buckets.security.length > 0) roles.push("spec-reviewer");
  if (buckets.security.length > 0 || buckets.spec.length > 0) roles.push("security-reviewer");
  if (buckets.test.length > 0 || buckets.spec.length > 0 || buckets.security.length > 0) roles.push("test-reviewer");
  return roles.length > 0 ? roles : ["spec-reviewer", "security-reviewer", "test-reviewer"];
}

export function classifyDeterministic({ files = [], changedLines = 0, rules = DEFAULT_RULES }) {
  const normalized = files.map(normalizePath).filter(Boolean);
  if (normalized.includes(".review/rules.json")) {
    return {
      decided: rules.mode === "gate",
      action: "review",
      reason: ".review/rules.json modified (fail-closed review)",
      roles: ["spec-reviewer", "security-reviewer", "test-reviewer"],
      allFiles: normalized,
      focusManifest: buildDeterministicFocus(normalized, rules),
    };
  }

  if (isNonCodeDiff(normalized, rules)) {
    return {
      decided: true,
      action: "pass",
      reason: "Provably non-executable diff",
      roles: [],
      allFiles: normalized,
      focusManifest: { spec: [], security: [], test: [], "low-risk": normalized },
    };
  }

  if (rules.mode === "route") {
    return {
      decided: false,
      action: "review",
      reason: "Executable code diff requires specialist review (route mode)",
      roles: ["spec-reviewer", "security-reviewer", "test-reviewer"],
      allFiles: normalized,
      focusManifest: buildDeterministicFocus(normalized, rules),
    };
  }

  const hitsSecurity = normalized.some((f) => matchesAny(f, rules.securityPaths));
  if (hitsSecurity || changedLines > rules.maxTrivialLines) {
    const focus = buildDeterministicFocus(normalized, rules);
    return {
      decided: true,
      action: "review",
      reason: hitsSecurity
        ? "Security-sensitive path matched deterministic escalation rule"
        : `Diff size (${changedLines} lines) exceeds maxTrivialLines (${rules.maxTrivialLines})`,
      roles: rolesFromFocus(focus),
      allFiles: normalized,
      focusManifest: focus,
    };
  }

  return {
    decided: false,
    action: "pending_gate",
    reason: "Eligible for opt-in Jev skip gate",
    roles: ["spec-reviewer", "security-reviewer", "test-reviewer"],
    allFiles: normalized,
    focusManifest: buildDeterministicFocus(normalized, rules),
  };
}
