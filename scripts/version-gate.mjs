#!/usr/bin/env node
// Fails when a plugin changes without a version bump, or when its declared versions disagree.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MARKETPLACE_PATH = ".github/plugin/marketplace.json";
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(text) {
  const m = SEMVER.exec(typeof text === "string" ? text : "");
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

function comparePrereleaseId(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Math.sign(Number(a) - Number(b));
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareVersions(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) throw new Error(`Invalid semver: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) {
    if (x.core[i] !== y.core[i]) return Math.sign(x.core[i] - y.core[i]);
  }
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (x.pre[i] === undefined) return -1;
    if (y.pre[i] === undefined) return 1;
    const c = comparePrereleaseId(x.pre[i], y.pre[i]);
    if (c) return c;
  }
  return 0;
}

// Tests and the plugin README are not shipped behaviour, so they never require a bump.
export function pluginOfChange(path) {
  const m = /^plugins\/([^/]+)\/(.+)$/.exec(path.replaceAll("\\", "/"));
  if (!m) return null;
  const [, plugin, rest] = m;
  if (rest === "README.md" || rest.startsWith("tests/")) return null;
  return plugin;
}

export function changedPlugins(files) {
  return new Set(files.map(pluginOfChange).filter(Boolean));
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * @param {object} input
 * @param {string[]} input.plugins plugin directory names present at head
 * @param {string[]} input.changedFiles repo-relative paths changed against the base
 * @param {(path: string) => string | null} input.readHead file content at head, null if absent
 * @param {(path: string) => string | null} input.readBase file content at the base, null if absent
 * @returns {string[]} violation messages (empty when the gate passes)
 */
export function evaluate({ plugins, changedFiles, readHead, readBase }) {
  const violations = [];
  const marketplace = parseJson(readHead(MARKETPLACE_PATH) ?? "");
  if (!marketplace || !Array.isArray(marketplace.plugins)) {
    return [`${MARKETPLACE_PATH} is missing or invalid`];
  }
  const changed = changedPlugins(changedFiles);

  for (const entry of marketplace.plugins) {
    const name = entry.source ?? entry.name;
    if (!plugins.includes(name)) {
      violations.push(`${name}: listed in ${MARKETPLACE_PATH} but plugins/${name}/ does not exist`);
    }
  }

  for (const name of plugins) {
    const manifestPath = `plugins/${name}/plugin.json`;
    const manifest = readHead(manifestPath);
    if (manifest === null) {
      violations.push(`${name}: plugins/${name}/ has no plugin.json, so it has no version`);
      continue;
    }
    const version = parseJson(manifest)?.version;
    if (!parseSemver(version)) {
      violations.push(`${name}: ${manifestPath} needs a valid semver "version" (found ${JSON.stringify(version)})`);
      continue;
    }

    const entry = marketplace.plugins.find((p) => (p.source ?? p.name) === name);
    if (!entry) violations.push(`${name}: no entry in ${MARKETPLACE_PATH}`);
    else if (entry.version !== version) {
      violations.push(`${name}: ${MARKETPLACE_PATH} says ${entry.version} but ${manifestPath} says ${version}`);
    }

    const claudePath = `plugins/${name}/.claude-plugin/plugin.json`;
    const claudeVersion = parseJson(readHead(claudePath) ?? "")?.version;
    if (claudeVersion !== undefined && claudeVersion !== version) {
      violations.push(`${name}: ${claudePath} says ${claudeVersion} but ${manifestPath} says ${version}`);
    }

    if (!changed.has(name)) continue;
    const baseVersion = parseJson(readBase(manifestPath) ?? "")?.version;
    if (!parseSemver(baseVersion)) continue;
    if (compareVersions(version, baseVersion) <= 0) {
      violations.push(`${name}: plugin files changed but version is still ${version} (base ${baseVersion}); raise it in plugin.json, .claude-plugin/plugin.json and ${MARKETPLACE_PATH}`);
    }
  }
  return violations;
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function resolveBase(root, requested) {
  const candidates = requested ? [requested] : ["origin/main", "main"];
  for (const ref of candidates) {
    try {
      return git(root, ["merge-base", ref, "HEAD"]).trim();
    } catch {
      // try next candidate
    }
  }
  throw new Error(`Cannot resolve base ref (${candidates.join(", ")}); fetch it or pass --base <ref>`);
}

export function run(root, baseRef) {
  const base = resolveBase(root, baseRef);
  const tracked = git(root, ["diff", "--name-only", "--no-renames", base]).split("\n");
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]).split("\n");
  const changedFiles = [...tracked, ...untracked].filter(Boolean);
  const pluginsDir = join(root, "plugins");
  const plugins = readdirSync(pluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const readHead = (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null);
  const readBase = (path) => {
    try {
      return git(root, ["show", `${base}:${path}`]);
    } catch {
      return null;
    }
  };
  return { base, plugins, violations: evaluate({ plugins, changedFiles, readHead, readBase }) };
}

export function main(argv = process.argv.slice(2)) {
  const i = argv.indexOf("--base");
  const baseRef = i >= 0 ? argv[i + 1] : undefined;
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  try {
    const { base, plugins, violations } = run(root, baseRef);
    if (violations.length) {
      console.error(`Version gate failed (base ${base.slice(0, 7)}):`);
      for (const v of violations) console.error(`  - ${v}`);
      return 1;
    }
    console.log(`Version gate passed for ${plugins.length} plugins (base ${base.slice(0, 7)}).`);
    return 0;
  } catch (err) {
    console.error(`Version gate error: ${err.message}`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
