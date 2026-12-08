import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  bootstrapKgBinary,
  buildAuthHeaders,
  exportSessionEnv,
  resolveConnection,
} from "../scripts/lib/env.mjs";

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

test("resolveConnection prefers explicit KG_URL, falls back to remote when local unreachable and KG_TOKEN set", async () => {
  const probes = [];
  const fakeProbe = async (url) => {
    probes.push(url);
    return { ok: url.includes("remote.example"), body: { status: "ok" } };
  };

  const explicit = await resolveConnection({
    env: { KG_URL: "https://remote.example/" },
    probe: fakeProbe,
  });
  assert.equal(explicit.url, "https://remote.example");
  assert.equal(explicit.mode, "remote");
  assert.equal(explicit.reachable, true);

  probes.length = 0;
  const fallback = await resolveConnection({
    configUrl: "http://127.0.0.1:8787",
    env: { KG_TOKEN: "secret", KG_REMOTE_URL: "https://remote.example" },
    probe: fakeProbe,
  });
  assert.equal(fallback.url, "https://remote.example");
  assert.equal(fallback.mode, "remote");
  assert.equal(fallback.reachable, true);
  assert.deepEqual(probes, ["http://127.0.0.1:8787", "https://remote.example"]);
});

test("bootstrapKgBinary downloads /cli/kg.mjs with auth header and writes executable script", async () => {
  let receivedAuth = null;
  const server = createServer((req, res) => {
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

test("exportSessionEnv appends KG_URL, KG_ACTOR, and PATH to env file", () => {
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
    assert.match(text, /export KG_ACTOR=/);
    assert.match(text, /export PATH='\/tmp\/custom-bin':"\$PATH"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
