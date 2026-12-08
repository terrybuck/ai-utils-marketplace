import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, delimiter } from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

export const DEFAULT_LOCAL_URL = "http://127.0.0.1:8787";
export const DEFAULT_REMOTE_URL = "https://kg.cognitions.net";

export function isLocalUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

export function isAllowedProtocol(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "https:") return true;
    if (u.protocol === "http:" && isLocalUrl(url)) return true;
    return false;
  } catch {
    return false;
  }
}

function normalizeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Check whether a URL is trusted to receive credentials and auto-bootstrap `kg`.
 * Only local URLs, explicitly configured env URLs, or opted-in config URLs are trusted.
 */
export function isTrustedUrl(url, env = process.env) {
  if (!isAllowedProtocol(url)) return false;
  if (isLocalUrl(url)) return true;
  if (env.KG_ALLOW_CONFIG_URL === "1") return true;

  const targetOrigin = normalizeOrigin(url);
  if (!targetOrigin) return false;

  const trustedOrigins = [
    env.KG_URL ? normalizeOrigin(env.KG_URL) : null,
    normalizeOrigin(env.KG_REMOTE_URL || DEFAULT_REMOTE_URL),
  ].filter(Boolean);

  return trustedOrigins.includes(targetOrigin);
}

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
 * Rejects redirects and non-JSON responses (such as Cloudflare Access HTML login pages).
 */
export async function probeServer(url, env = process.env, timeoutMs = 2000, { sendAuth = true } = {}) {
  if (!isAllowedProtocol(url)) return { ok: false, error: "disallowed-protocol" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/health`, {
      method: "GET",
      headers: sendAuth ? buildAuthHeaders(env) : {},
      redirect: "manual",
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, status: res.status };
    const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
    if (ct && !ct.includes("json")) {
      return { ok: false, status: res.status, error: "non-json-content-type" };
    }
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return { ok: false, status: res.status, error: "invalid-json" };
    }
    return { ok: true, status: res.status, body };
  } catch (err) {
    return { ok: false, error: err?.name === "AbortError" ? "timeout" : String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function probeRemoteFallback(env, probe) {
  const remoteUrl = (env.KG_REMOTE_URL || DEFAULT_REMOTE_URL).replace(/\/+$/, "");
  const remoteCheck = await probe(remoteUrl, env, 2500, { sendAuth: true });
  return {
    url: remoteUrl,
    mode: "remote",
    reachable: remoteCheck.ok,
    trusted: isAllowedProtocol(remoteUrl),
    health: remoteCheck.body || null,
  };
}

async function resolveConfigUrl(configUrl, env, probe) {
  const clean = configUrl.trim().replace(/\/+$/, "");
  const trusted = isTrustedUrl(clean, env);
  if (isAllowedProtocol(clean)) {
    const check = await probe(clean, env, 2000, { sendAuth: trusted });
    if (check.ok) {
      return {
        url: clean,
        mode: isLocalUrl(clean) ? "local" : "remote",
        reachable: true,
        trusted,
        health: check.body || null,
      };
    }
  }
  if (isLocalUrl(clean) && env.KG_TOKEN) {
    return probeRemoteFallback(env, probe);
  }
  return { url: clean, mode: isLocalUrl(clean) ? "local" : "remote", reachable: false, trusted, health: null };
}

/**
 * Resolve KG connection target for local or remote sessions.
 * Priority:
 * 1. Explicit KG_URL env var
 * 2. .kg/config.json url field (only sends auth / allows bootstrap if trusted)
 * 3. Local http://127.0.0.1:8787 if reachable
 * 4. Remote KG_REMOTE_URL (or https://kg.cognitions.net) if KG_TOKEN is set
 * 5. Local fallback (offline)
 */
export async function resolveConnection({ configUrl = null, env = process.env, probe = probeServer } = {}) {
  const explicitUrl = env.KG_URL?.trim();
  if (explicitUrl) {
    const clean = explicitUrl.replace(/\/+$/, "");
    const allowed = isAllowedProtocol(clean);
    const check = allowed ? await probe(clean, env, 2000, { sendAuth: true }) : { ok: false };
    return {
      url: clean,
      mode: isLocalUrl(clean) ? "local" : "remote",
      reachable: check.ok,
      trusted: allowed,
      health: check.body || null,
    };
  }

  if (configUrl?.trim()) {
    return resolveConfigUrl(configUrl, env, probe);
  }

  const localCheck = await probe(DEFAULT_LOCAL_URL, env, 1200, { sendAuth: true });
  if (localCheck.ok) {
    return { url: DEFAULT_LOCAL_URL, mode: "local", reachable: true, trusted: true, health: localCheck.body || null };
  }

  if (env.KG_TOKEN) {
    return probeRemoteFallback(env, probe);
  }

  return { url: DEFAULT_LOCAL_URL, mode: "local", reachable: false, trusted: true, health: null };
}

function isFile(p) {
  try {
    return existsSync(p) && statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate an existing `kg` binary on PATH or standard install locations.
 */
export function findKgBinary(env = process.env, platform = process.platform) {
  const candidates = [];
  const pathDirs = (env.PATH || "").split(delimiter).filter(Boolean);
  const home = env.HOME || env.USERPROFILE || homedir();
  const pluginData = env.CLAUDE_PLUGIN_DATA || env.COPILOT_PLUGIN_DATA || env.PLUGIN_DATA;
  const searchDirs = [...pathDirs, join(home, ".local", "bin")];
  if (pluginData) searchDirs.push(join(pluginData, "bin"));

  const names = platform === "win32" ? ["kg.mjs", "kg.cmd", "kg"] : ["kg", "kg.mjs"];
  for (const dir of searchDirs) {
    for (const name of names) {
      candidates.push(join(dir, name));
    }
  }

  for (const c of candidates) {
    if (isFile(c)) return c;
  }
  return null;
}

/**
 * Download the self-updating `kg` CLI from `${url}/cli/kg.mjs` using native fetch
 * so auth tokens never appear in process arguments. Validates response is JS (not HTML)
 * and writes atomically.
 */
export async function bootstrapKgBinary({
  url,
  env = process.env,
  targetPath = null,
  timeoutMs = 4000,
  platform = process.platform,
} = {}) {
  if (env.KG_AUTO_BOOTSTRAP === "0") return null;
  if (!isTrustedUrl(url, env)) return null;

  const home = env.HOME || env.USERPROFILE || homedir();
  const pluginData = env.CLAUDE_PLUGIN_DATA || env.COPILOT_PLUGIN_DATA || env.PLUGIN_DATA;
  const baseBinDir = pluginData ? join(pluginData, "bin") : join(home, ".local", "bin");
  const defaultDest = join(baseBinDir, platform === "win32" ? "kg.mjs" : "kg");
  const dest = targetPath || defaultDest;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/cli/kg.mjs`, {
      method: "GET",
      headers: buildAuthHeaders(env),
      redirect: "manual",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const ct = (res.headers?.get?.("content-type") || "").toLowerCase();
    if (ct.includes("text/html")) return null;

    const script = await res.text();
    if (!script || script.length < 50) return null;
    const trimmed = script.trimStart();
    if (trimmed.startsWith("<")) return null;
    if (!trimmed.startsWith("#!/usr/bin/env node") && !/\b(import|export|const|function)\b/.test(trimmed.slice(0, 200))) {
      return null;
    }

    mkdirSync(dirname(dest), { recursive: true });
    const tmpDest = `${dest}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmpDest, script, "utf8");
    if (platform !== "win32") {
      chmodSync(tmpDest, 0o755);
    }
    renameSync(tmpDest, dest);

    if (platform === "win32" && dest.endsWith(".mjs")) {
      const cmdPath = join(dirname(dest), "kg.cmd");
      const cmdTmp = `${cmdPath}.${randomBytes(6).toString("hex")}.tmp`;
      writeFileSync(cmdTmp, '@node "%~dp0kg.mjs" %*\r\n', "utf8");
      renameSync(cmdTmp, cmdPath);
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

function isNodeScript(filePath) {
  if (filePath.endsWith(".mjs") || filePath.endsWith(".js")) return true;
  try {
    const head = readFileSync(filePath, "utf8").slice(0, 128);
    return /^#!.*\bnode\b/.test(head);
  } catch {
    return false;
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

  if (/\.(cmd|bat)$/i.test(kgBin)) {
    return execHelper(kgBin, args, { ...opts, shell: true });
  }
  if (isNodeScript(kgBin)) {
    return execHelper(process.execPath, [kgBin, ...args], opts);
  }
  const primary = execHelper(kgBin, args, opts);
  if (!primary.ok && /SyntaxError|Unexpected token/.test(primary.stderr)) {
    return execHelper(process.execPath, [kgBin, ...args], opts);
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
  if (actor) lines.push(`if [ -z "\${KG_ACTOR:-}" ]; then export KG_ACTOR=${shellQuote(actor)}; fi`);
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
