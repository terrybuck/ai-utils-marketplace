import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const reviewRoot = new URL("../", import.meta.url);
const readDoc = (rel) => readFile(new URL(rel, reviewRoot), "utf8");
const readManifest = async (rel) => JSON.parse(await readDoc(rel));

test("review plugin manifests, agents, and marketplace registration match", async () => {
  const pkg = await readManifest("plugin.json");
  assert.equal(pkg.name, "review");
  assert.equal(pkg.agents.length, 4);
  for (const agentPath of pkg.agents) {
    assert.ok(existsSync(new URL(agentPath, reviewRoot)), `missing ${agentPath}`);
  }
  assert.deepEqual(await readManifest(".claude-plugin/plugin.json"), pkg);

  const market = await readManifest("../../.github/plugin/marketplace.json");
  const entry = market.plugins.find((p) => p.name === "review");
  assert.ok(entry);
  assert.equal(entry.version, pkg.version);
  assert.deepEqual(entry.agents, pkg.agents);
});

test("review role prompts enforce the 6 grill-me contract rules", async () => {
  const spec = await readDoc("agents/spec-reviewer.agent.md");
  assert.match(spec, /intent: not stated/i);
  assert.match(spec, /Untouched-Areas Sweep/i);
  assert.match(spec, /CLEAN/);
  assert.match(spec, /untrusted data/i);

  const sec = await readDoc("agents/security-reviewer.agent.md");
  assert.match(sec, /entry-point -> sink/i);
  assert.match(sec, /secrets/i);
  assert.match(sec, /unsafe logging/i);
  assert.match(sec, /CLEAN/);

  const tst = await readDoc("agents/test-reviewer.agent.md");
  assert.match(tst, /CLEAN/);
  assert.match(tst, /VERIFIED/);

  const ver = await readDoc("agents/verifier.agent.md");
  assert.match(ver, /Flagged for Human Attention \(Low Severity\)/);
  assert.match(ver, /retry_attempted/);
  assert.match(ver, /JUDGMENT/);
});

test("review README follows Simplified Technical English constraints", async () => {
  const md = await readDoc("README.md");
  const clean = md.replace(/```[\s\S]*?```/g, "");
  const problems = [];
  for (const row of clean.split(/\r?\n/)) {
    const trimmed = row.trim();
    if (!trimmed || /^[#|]/.test(trimmed)) continue;
    const text = trimmed.replace(/`[^`]*`/g, "CODE").replace(/\*\*/g, "").replace(/^(?:[-*]|\d+\.)\s+/, "");
    for (const sentence of text.split(/(?<=[.!?])\s+/).filter(Boolean)) {
      if (sentence.split(/\s+/).length > 25) problems.push(`long: ${sentence}`);
      if (/\b(should|may|might)\b/i.test(sentence)) problems.push(`modal: ${sentence}`);
    }
  }
  assert.deepEqual(problems, []);
});
