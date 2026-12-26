const SHELL_SPLIT_RE = /\s*(?:&&|\|\||;|\|)\s*/;

const SKIP_FLAGS_WITH_VALUE = new Set([
  "-c",
  "--config",
  "--prefix",
  "--cwd",
  "-C",
  "--workspace",
  "-w",
  "-r",
  "--requirement",
  "--registry",
  "--index-url",
  "-i",
  "--version",
  "-v",
]);

function tokenize(segment) {
  return segment.trim().split(/\s+/).filter(Boolean);
}

function collectPositional(tokens, startIndex) {
  const packages = [];
  for (let i = startIndex; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === "--") break;
    if (SKIP_FLAGS_WITH_VALUE.has(tok)) {
      i += 1;
      continue;
    }
    if (tok.startsWith("-")) continue;
    if (tok.startsWith(".") || tok.startsWith("/")) continue;
    packages.push(tok);
  }
  return packages;
}

function targetsFromSegment(segment) {
  const tokens = tokenize(segment);
  if (tokens.length < 2) return [];
  const [bin, sub, third] = tokens;

  if (bin === "npm" && ["install", "i", "add"].includes(sub)) {
    return collectPositional(tokens, 2);
  }
  if ((bin === "pnpm" || bin === "yarn") && sub === "add") {
    return collectPositional(tokens, 2);
  }
  if (bin === "npx") {
    if (tokens.includes("--no-install")) return [];
    const targets = collectPositional(tokens, 1);
    return targets.length > 0 ? [targets[0]] : [];
  }
  if ((bin === "pip" || bin === "pip3") && sub === "install") {
    return collectPositional(tokens, 2);
  }
  if (bin === "uv" && sub === "add") {
    return collectPositional(tokens, 2);
  }
  if (bin === "uv" && sub === "pip" && third === "install") {
    return collectPositional(tokens, 3);
  }
  if (bin === "cargo" && ["add", "install"].includes(sub)) {
    return collectPositional(tokens, 2);
  }
  if (bin === "dotnet" && sub === "add") {
    const pkgIdx = tokens.indexOf("package");
    if (pkgIdx >= 2 && tokens[pkgIdx + 1] && !tokens[pkgIdx + 1].startsWith("-")) {
      return [tokens[pkgIdx + 1]];
    }
  }
  return [];
}

export function extractPackageInstallTargets(command) {
  if (!command || typeof command !== "string") return [];
  const found = [];
  const seen = new Set();
  for (const segment of command.split(SHELL_SPLIT_RE)) {
    for (const pkg of targetsFromSegment(segment)) {
      if (!seen.has(pkg)) {
        seen.add(pkg);
        found.push(pkg);
      }
    }
  }
  return found;
}

export function buildPackageSafetyNudge(packages) {
  const list = packages.join(", ");
  return [
    `[Code Quality Steering] Installing third-party package(s): ${list}.`,
    "Verify before proceeding: exact package name (watch for typosquats), maintainer/license, recent CVEs/advisories, postinstall scripts or binary downloads, and pinned version.",
  ].join(" ");
}
