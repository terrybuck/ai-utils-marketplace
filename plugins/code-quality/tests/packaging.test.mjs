import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const pluginDir = new URL("../", import.meta.url);
const loadText = (rel) => readFile(new URL(rel, pluginDir), "utf8");
const loadJson = async (rel) => JSON.parse(await loadText(rel));

const manifest = await loadJson("plugin.json");

test("manifest, claude mirror, and marketplace entry stay in sync", async () => {
  assert.equal(manifest.name, "code-quality");
  assert.ok(existsSync(new URL(manifest.hooks, pluginDir)));
  assert.equal(manifest.skills.length, 1);
  assert.ok(existsSync(new URL(`${manifest.skills[0]}/SKILL.md`, pluginDir)));

  assert.deepEqual(await loadJson(".claude-plugin/plugin.json"), manifest);

  const catalog = await loadJson("../../.github/plugin/marketplace.json");
  const registered = catalog.plugins.find((item) => item.name === "code-quality");
  assert.ok(registered);
  assert.equal(registered.source, "code-quality");
  assert.equal(registered.version, manifest.version);
  assert.equal(registered.hooks, manifest.hooks);
  assert.deepEqual(registered.skills, manifest.skills);
});

test("claude and copilot hook manifests reference quality-hook.mjs", async () => {
  const claude = await loadJson("hooks/hooks.json");
  assert.deepEqual(Object.keys(claude), ["hooks"]);
  const entries = [...claude.hooks.SessionStart, ...claude.hooks.PreToolUse];
  assert.ok(entries.length >= 2);
  for (const entry of entries) {
    for (const cmd of entry.hooks) {
      assert.equal(cmd.type, "command");
      assert.match(cmd.command, /quality-hook\.mjs/);
    }
  }

  const copilot = await loadJson("hooks/copilot-hooks.json");
  assert.equal(copilot.version, 1);
  assert.ok(copilot.hooks.sessionStart.length > 0);
  assert.ok(copilot.hooks.preToolUse.length > 0);
  assert.match(copilot.hooks.sessionStart[0].powershell, /\$env:PLUGIN_ROOT/);
});

test("skill frontmatter and STE prose constraints pass", async () => {
  const skillText = await loadText(`${manifest.skills[0]}/SKILL.md`);
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillText);
  assert.ok(frontmatter);
  assert.match(frontmatter[1], /^name:\s+\S+/m);
  assert.match(frontmatter[1], /^description:\s+\S+/m);

  const files = ["README.md", `${manifest.skills[0]}/SKILL.md`];
  const issues = [];
  for (const file of files) {
    const body = (await loadText(file))
      .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
      .replace(/```[\s\S]*?```/g, "");
    const lines = body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !/^[#|]/.test(line));
    for (const line of lines) {
      const normalized = line.replace(/`[^`]*`/g, "CODE").replace(/\*\*/g, "").replace(/^(?:[-*]|\d+\.)\s+/, "");
      for (const sentence of normalized.split(/(?<=[.!?])\s+/).filter(Boolean)) {
        const count = sentence.split(/\s+/).filter(Boolean).length;
        if (count > 25) issues.push(`${file} (${count} words): ${sentence}`);
        if (/\b(should|may|might)\b/i.test(sentence)) issues.push(`${file} (modal): ${sentence}`);
      }
    }
  }
  assert.deepEqual(issues, []);
});

