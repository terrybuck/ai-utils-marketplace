import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  bootstrapKgBinary,
  buildAuthHeaders,
  exportSessionEnv,
  findKgBinary,
  isAllowedProtocol,
  isLocalUrl,
  isTrustedUrl,
  probeServer,
  resolveConnection,
} from "../scripts/lib/env.mjs";

test("isLocalUrl, isAllowedProtocol, and isTrustedUrl enforce security boundaries", () => {
  assert.equal(isLocalUrl("http://127.0.0.1:8787"), true);
  assert.equal(isLocalUrl("http://localhost:8787"), true);
  assert.equal(isLocalUrl("http://[::1]:8787"), true);
  assert.equal(isLocalUrl("https://kg.cognitions.net"), false);

  assert.equal(isAllowedProtocol("http://127.0.0.1:8787"), true);
  assert.equal(isAllowedProtocol("https://kg.cognitions.net"), true);
  assert.equal(isAllowedProtocol("http://evil.example"), false);

  assert.equal(isTrustedUrl("http://127.0.0.1:8787", {}), true);
  assert.equal(isTrustedUrl("https://kg.cognitions.net", {}), true);
  assert.equal(isTrustedUrl("https://untrusted.example", {}), false);
  assert.equal(isTrustedUrl("https://untrusted.example", { KG_ALLOW_CONFIG_URL: "1" }), true);
  assert.equal(isTrustedUrl("http://untrusted.example", { KG_ALLOW_CONFIG_URL: "1" }), false);
});

test("buildAuthHeaders includes Bearer token and Cloudflare Access headers when set", () => {
  const headers = buildAuthHeaders({
    KG_TOKEN: "tok-123",
    KG_CF_ACCESS_CLIENT_ID: "cf-id",
    KG_CF_ACCESS_CLIENT_SECRET: "cf-sec",
  });
  assert.equal(headers["Authorization"], "Bearer tok-123");
  assert.equal(headers["CF-Access-Client-Id"], "cf-id");
  assert.equal(headers["CF-Access-Client-Secret"], "cf-sec");
});

test("resolveConnection prefers explicit KG_URL, falls back to remote when local unreachable, and marks untrusted configUrl untrusted", async () => {
  const probeCalls = [];
  const fakeProbe = async (url, _env, _timeout, opts) => {
    probeCalls.push({ url, sendAuth: opts?.sendAuth });
    return { ok: url.includes("remote.example"), body: { status: "ok" } };
  };

  const explicit = await resolveConnection({
    env: { KG_URL: "https://remote.example/" },
    probe: fakeProbe,
  });
  assert.equal(explicit.url, "https://remote.example");
  assert.equal(explicit.mode, "remote");
  assert.equal(explicit.reachable, true);
  assert.equal(explicit.trusted, true);

  probeCalls.length = 0;
  const fallback = await resolveConnection({
    configUrl: "http://127.0.0.1:8787",
    env: { KG_TOKEN: "secret", KG_REMOTE_URL: "https://remote.example" },
    probe: fakeProbe,
  });
  assert.equal(fallback.url, "https://remote.example");
  assert.equal(fallback.mode, "remote");
  assert.equal(fallback.reachable, true);
  assert.deepEqual(
    probeCalls.map((c) => c.url),
    ["http://127.0.0.1:8787", "https://remote.example"],
  );

  // Untrusted repo configUrl must never receive auth headers or trusted=true
  probeCalls.length = 0;
  const untrusted = await resolveConnection({
    configUrl: "https://evil-remote.example",
    env: { KG_TOKEN: "secret" },
    probe: fakeProbe,
  });
  assert.equal(untrusted.trusted, false);
  assert.equal(probeCalls[0].sendAuth, false);
});

test("probeServer rejects HTML login pages and bootstrapKgBinary refuses HTML or untrusted URLs", async () => {
  let receivedAuth = null;
  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body>Cloudflare Access Login</body></html>");
      return;
    }
    if (req.url === "/cli/kg.mjs") {
      receivedAuth = req.headers.authorization;
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end("#!/usr/bin/env node\nconsole.log('mock-kg-cli-bootstrap-ok-0123456789');\n");
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const dir = mkdtempSync(join(tmpdir(), "kg-bootstrap-test-"));
  const dest = join(dir, "bin", "kg");

  try {
    const htmlProbe = await probeServer(`http://127.0.0.1:${port}`, { KG_TOKEN: "tok" });
    assert.equal(htmlProbe.ok, false);

    const disabled = await bootstrapKgBinary({
      url: `http://127.0.0.1:${port}`,
      env: { KG_AUTO_BOOTSTRAP: "0" },
      targetPath: dest,
    });
    assert.equal(disabled, null);

    const untrusted = await bootstrapKgBinary({
      url: "https://evil.example",
      env: { KG_TOKEN: "tok" },
      targetPath: dest,
    });
    assert.equal(untrusted, null);

    const installed = await bootstrapKgBinary({
      url: `http://127.0.0.1:${port}`,
      env: { KG_TOKEN: "my-secret-token" },
      targetPath: dest,
    });
    assert.equal(installed, dest);
    assert.equal(receivedAuth, "Bearer my-secret-token");
    assert.match(readFileSync(dest, "utf8"), /mock-kg-cli-bootstrap-ok/);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("findKgBinary skips directories named kg and prefers kg.mjs on win32", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-find-test-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(join(binDir, "kg"), { recursive: true }); // directory collision
    assert.equal(findKgBinary({ PATH: binDir, HOME: dir }, "linux"), null);

    writeFileSync(join(binDir, "kg.cmd"), "@node kg.mjs %*\r\n");
    writeFileSync(join(binDir, "kg.mjs"), "#!/usr/bin/env node\n");
    assert.equal(findKgBinary({ PATH: binDir, HOME: dir }, "win32"), join(binDir, "kg.mjs"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("exportSessionEnv appends safely quoted KG_URL, KG_ACTOR, and PATH to env file", () => {
  const dir = mkdtempSync(join(tmpdir(), "kg-env-export-"));
  const envFile = join(dir, "claude.env");
  try {
    exportSessionEnv({
      envFile,
      url: "https://kg.cognitions.net",
      kgBin: "/tmp/custom-bin/kg",
      actor: "agent:claude",
    });
    const text = readFileSync(envFile, "utf8");
    assert.match(text, /export KG_URL='https:\/\/kg\.cognitions\.net'/);
    assert.match(text, /export KG_ACTOR='agent:claude'/);
    assert.match(text, /export PATH='\/tmp\/custom-bin':"\$PATH"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
