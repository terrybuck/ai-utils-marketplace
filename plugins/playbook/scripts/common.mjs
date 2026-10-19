import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const TOOLCHAIN_FILE = ".playbook/toolchain.json";
export const LOCAL_DIR = ".playbook/local";
export const VERIFICATION_FILE = `${LOCAL_DIR}/verification.json`;
export const PREPARATION_FILE = `${LOCAL_DIR}/preparation.json`;
export const REPORTS_DIR = `${LOCAL_DIR}/reports`;

export function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// Runs one shell command string. Tests replace this function with a fake.
export function runCommand(command, { cwd, input } = {}) {
  const result = spawnSync(command, {
    cwd,
    input,
    shell: true,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error ? String(result.error) : ""),
  };
}

export function runGit(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  }
  return result.stdout;
}

// Worktree root of the current checkout.
export function repoRoot(cwd) {
  return resolve(runGit(["rev-parse", "--show-toplevel"], cwd).trim());
}

// Root of the primary checkout. All worktrees share its local state.
export function primaryRoot(cwd) {
  const common = runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd).trim();
  return dirname(resolve(common));
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const SKIP_DIRS = new Set([".git", "node_modules"]);

// Minimal glob: `*` inside one segment and `**` for any depth. Returns absolute paths.
export function globFiles(root, pattern) {
  const segments = pattern.replaceAll("\\", "/").split("/").filter(Boolean);
  const results = [];
  const walk = (dir, index) => {
    if (index === segments.length) return;
    const segment = segments[index];
    const last = index === segments.length - 1;
    if (segment === "**") {
      walk(dir, index + 1);
      for (const entry of safeReaddir(dir)) {
        const full = join(dir, entry);
        if (!SKIP_DIRS.has(entry) && isDirectory(full)) walk(full, index);
      }
      return;
    }
    const matcher = new RegExp(`^${segment.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")}$`);
    for (const entry of safeReaddir(dir)) {
      if (!matcher.test(entry)) continue;
      const full = join(dir, entry);
      if (last) {
        if (!isDirectory(full)) results.push(full);
      } else if (isDirectory(full)) {
        walk(full, index + 1);
      }
    }
  };
  walk(root, 0);
  return [...new Set(results)];
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function fileExists(path) {
  return existsSync(path);
}

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[name] = true;
      else {
        flags[name] = next;
        i += 1;
      }
    } else positional.push(arg);
  }
  return { positional, flags };
}
