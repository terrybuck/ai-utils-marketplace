import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, delimiter } from "node:path";
import { execFileSync } from "node:child_process";

export const DEFAULT_LOCAL_URL = "http://127.0.0.1:8787";
export const DEFAULT_REMOTE_URL = "https://kg.cognitions.net";

/**
 * Build HTTP headers for KG server requests from environment variables.
 * Never returns or logs raw secrets outside the returned header map.
 */
export function buildAuthHeaders(env = process.env) {
  const headers = {};
  if (env.KG_TOKEN) {
    headers["Authorization"] = `Bearer ${env.KG_TOKEN}`;
  }
  const cfId = env.KG_CF_ACCESS_CLIENT_ID || env.CF_ACCESS_CLIENT_ID;
  const cfSecret = env.KG_CF_ACCESS_CLIENT_SECRET || env.CF_ACCESS_CLIENT_SECRET;
  if (cfId && cfSecret) {
    headers["CF-Access-Client-Id"] = cfId;
    headers["CF-Access-Client-Secret"] = cfSecret;
  }
  return headers;
}

/**
 * Determine whether a KG server URL is reachable via GET /health.
 */
export async function probeServer(url, env = process.env, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/health`, {
      method: "GET",
      headers: buildAuthHeaders(env),
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, status: res.status };
    const body = await res.json().catch(() => ({}));
    return { ok: true, status: res.status, body };
  } catch (err) {
    return { ok: false, error: err?.name === "AbortError" ? "timeout" : String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolve KG connection target for local or remote sessions.
 * Priority:
 * 1. Explicit KG_URL env var
 * 2. .kg/config.json url field
 * 3. Local http://127.0.0.1:8787 if reachable
 * 4. Remote KG_REMOTE_URL (or https://kg.cognitions.net) if KG_TOKEN is set
 * 5. Local fallback (offline)
 */
export async function resolveConnection({ configUrl = null, env = process.env, probe = probeServer } = {}) {
  const explicitUrl = env.KG_URL?.trim();
  if (explicitUrl) {
    const check = await probe(explicitUrl, env);
    return {
      url: explicitUrl.replace(/\/+$/, ""),
      mode: isLocalUrl(explicitUrl) ? "local" : "remote",
      reachable: check.ok,
      health: check.body || null,
    };
  }

  if (configUrl?.trim()) {
    const clean = configUrl.trim().replace(/\/+$/, "");
    const check = await probe(clean, env);
    if (check.ok) {
      return {
        url: clean,
        mode: isLocalUrl(clean) ? "local" : "remote",
        reachable: true,
        health: check.body || null,
      };
    }
    // If configUrl was localhost but we're in a remote session with KG_TOKEN, try remote fallback.
    if (isLocalUrl(clean) && env.KG_TOKEN) {
      const remoteUrl = (env.KG_REMOTE_URL || DEFAULT_REMOTE_URL).replace(/\/+$/, "");
      const remoteCheck = await probe(remoteUrl, env);
      if (remoteCheck.ok) {
        return { url: remoteUrl, mode: "remote", reachable: true, health: remoteCheck.body || null };
      }
    }
    return { url: clean, mode: isLocalUrl(clean) ? "local" : "remote", reachable: false, health: null };
  }

  // No explicit URL: try local first, then remote if KG_TOKEN is present.
  const localCheck = await probe(DEFAULT_LOCAL_URL, env, 1200);
  if (localCheck.ok) {
    return { url: DEFAULT_LOCAL_URL, mode: "local", reachable: true, health: localCheck.body || null };
  }

  if (env.KG_TOKEN) {
    const remoteUrl = (env.KG_REMOTE_URL || DEFAULT_REMOTE_URL).replace(/\/+$/, "");
    const remoteCheck = await probe(remoteUrl, env, 2500);
    return {
      url: remoteUrl,
      mode: "remote",
      reachable: remoteCheck.ok,
      health: remoteCheck.body || null,
    };
  }

  return { url: DEFAULT_LOCAL_URL, mode: "local", reachable: false, health: null };
}

export function isLocalUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
  } catch {
    return false;
  }
}

/**
 * Locate an existing `kg` binary on PATH or standard install locations.
 */
export function findKgBinary(env = process.env) {
  const candidates = [];
  const pathDirs = (env.PATH || "").split(delimiter).filter(Boolean);
  const home = env.HOME || env.USERPROFILE || homedir();
  const pluginData = env.CLAUDE_PLUGIN_DATA || env.COPILOT_PLUGIN_DATA || env.PLUGIN_DATA;

  for (const dir of pathDirs) {
    candidates.push(join(dir, "kg"));
    if (process.platform === "win32") candidates.push(join(dir, "kg.cmd"), join(dir, "kg.mjs"));
  }
  candidates.push(join(home, ".local", "bin", "kg"));
  if (pluginData) candidates.push(join(pluginData, "bin", "kg"));

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

/**
 * Download the self-updating `kg` CLI from `${url}/cli/kg.mjs` using native fetch
 * so auth tokens never appear in process arguments.
 */
export async function bootstrapKgBinary({ url, env = process.env, targetPath = null, timeoutMs = 4000 } = {}) {
  if (env.KG_AUTO_BOOTSTRAP === "0") return null;

  const home = env.HOME || env.USERPROFILE || homedir();
  const pluginData = env.CLAUDE_PLUGIN_DATA || env.COPILOT_PLUGIN_DATA || env.PLUGIN_DATA;
  const dest = targetPath || (pluginData ? join(pluginData, "bin", "kg") : join(home, ".local", "bin", "kg"));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/cli/kg.mjs`, {
      method: "GET",
      headers: buildAuthHeaders(env),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const script = await res.text();
    if (!script || script.length < 50) return null;
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, script, "utf8");
    if (process.platform !== "win32") {
      chmodSync(dest, 0o755);
    }
    return dest;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function execHelper(cmd, args, opts) {
  try {
    const stdout = execFileSync(cmd, args, opts);
    return { ok: true, stdout: stdout.trim(), stderr: "", code: 0 };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err?.stdout || "").trim(),
      stderr: String(err?.stderr || err?.message || "").trim(),
      code: err?.status ?? 1,
    };
  }
}

/**
 * Execute the `kg` CLI with resolved connection env vars.
 */
export function runKg(kgBin, args, { cwd, url, env = process.env, timeoutMs = 8000 } = {}) {
  const opts = {
    cwd,
    env: {
      ...env,
      KG_URL: url || env.KG_URL || DEFAULT_LOCAL_URL,
      KG_ACTOR: env.KG_ACTOR || "agent:hook",
      KG_NO_AUTO_UPDATE: env.KG_NO_AUTO_UPDATE || "1",
    },
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  };
  const primary = execHelper(process.execPath, [kgBin, ...args], opts);
  if (!primary.ok && /SyntaxError|Unexpected token/.test(primary.stderr)) {
    return execHelper(kgBin, args, opts);
  }
  return primary;
}

/**
 * Persist KG_URL, KG_ACTOR, and kg bin dir into CLAUDE_ENV_FILE if available
 * so subsequent Bash tool calls in Claude Code sessions inherit them.
 */
export function exportSessionEnv({ envFile, url, kgBin, actor = "agent:claude" }) {
  if (!envFile) return;
  const lines = [];
  if (url) lines.push(`export KG_URL=${shellQuote(url)}`);
  if (actor) lines.push(`export KG_ACTOR="\${KG_ACTOR:-${actor}}"`);
  if (kgBin) {
    const binDir = dirname(kgBin);
    lines.push(`export PATH=${shellQuote(binDir)}:"$PATH"`);
  }
  if (lines.length === 0) return;
  try {
    writeFileSync(envFile, `${lines.join("\n")}\n`, { flag: "a" });
  } catch {
    // Non-fatal: hooks should never fail on env export
  }
}

function shellQuote(val) {
  return `'${String(val).replace(/'/g, `'\\''`)}'`;
}
