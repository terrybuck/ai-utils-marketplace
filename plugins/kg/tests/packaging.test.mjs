import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const readJson = async (path) => JSON.parse(await read(path));

const pluginJson = await readJson("plugin.json");

test("plugin.json lists existing hooks and skills and .claude-plugin/plugin.json matches", async () => {
  assert.equal(pluginJson.name, "kg");
  assert.ok(existsSync(new URL(pluginJson.hooks, root)), pluginJson.hooks);
  assert.ok(Array.isArray(pluginJson.skills) && pluginJson.skills.length === 2);
  for (const skillDir of pluginJson.skills) {
    assert.ok(existsSync(new URL(`${skillDir}/SKILL.md`, root)), `${skillDir}/SKILL.md`);
  }
  const claudeManifest = await readJson(".claude-plugin/plugin.json");
  const { displayName, suggestedPrompts, ...shared } = pluginJson;
  assert.ok(displayName && suggestedPrompts.length > 0, "Antigravity fields");
  assert.deepEqual(claudeManifest, shared);
});

test("marketplace entry matches plugin.json", async () => {
  const marketplace = await readJson("../../.github/plugin/marketplace.json");
  const entry = marketplace.plugins.find((p) => p.name === "kg");
  assert.ok(entry, "kg entry missing from marketplace.json");
  assert.equal(entry.source, "kg");
  assert.equal(entry.version, pluginJson.version);
  assert.equal(entry.hooks, pluginJson.hooks);
  assert.deepEqual(entry.skills, pluginJson.skills);
});

test("hooks/hooks.json follows Claude Code plugin schema without unknown keys", async () => {
  const hooksDoc = await readJson("hooks/hooks.json");
  assert.deepEqual(Object.keys(hooksDoc), ["hooks"]);
  assert.ok(Array.isArray(hooksDoc.hooks.SessionStart));
  assert.ok(Array.isArray(hooksDoc.hooks.PostToolUse));
  assert.ok(Array.isArray(hooksDoc.hooks.Stop));

  for (const [event, groups] of Object.entries(hooksDoc.hooks)) {
    for (const group of groups) {
      assert.ok(Array.isArray(group.hooks), `${event} group missing hooks array`);
      for (const h of group.hooks) {
        assert.equal(h.type, "command");
        assert.match(h.command, /"\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/kg-hook\.mjs"/);
      }
    }
  }
});

test("hooks.json follows the Antigravity native schema and maps to existing scripts", async () => {
  const doc = await readJson("hooks.json");
  assert.deepEqual(Object.keys(doc), ["kg"]);
  assert.deepEqual(Object.keys(doc.kg), ["SessionStart", "PreInvocation", "PostToolUse", "Stop"]);
  const matcher = doc.kg.PostToolUse[0].matcher.split("|");
  assert.ok(matcher.includes("run_command") && matcher.includes("write_to_file"));
  const commands = [
    doc.kg.SessionStart[0],
    doc.kg.PreInvocation[0],
    ...doc.kg.PostToolUse[0].hooks,
    doc.kg.Stop[0],
  ];
  for (const h of commands) {
    assert.match(h.command, /^node \.\/scripts\/kg-hook\.mjs --event \w+$/);
    assert.ok(existsSync(new URL("scripts/kg-hook.mjs", root)));
  }
});

test("hooks/copilot-hooks.json follows Copilot CLI v1 schema", async () => {
  const doc = await readJson("hooks/copilot-hooks.json");
  assert.equal(doc.version, 1);
  assert.ok(Array.isArray(doc.hooks.sessionStart));
  assert.ok(Array.isArray(doc.hooks.postToolUse));
  assert.match(doc.hooks.sessionStart[0].powershell, /\$env:PLUGIN_ROOT/);
});

test("bundled skills have valid YAML frontmatter", async () => {
  for (const skillDir of pluginJson.skills) {
    const text = await read(`${skillDir}/SKILL.md`);
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    assert.ok(match, `${skillDir}/SKILL.md missing frontmatter`);
    assert.match(match[1], /^name:\s+\S+/m);
    assert.match(match[1], /^description:\s+\S+/m);
  }
});

function extractSteSentences(markdown) {
  const withoutFrontmatter = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const withoutFences = withoutFrontmatter.replace(/```[\s\S]*?```/g, "");
  const result = [];
  for (const raw of withoutFences.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("|")) continue;
    const cleaned = trimmed
      .replace(/`[^`]*`/g, "CODE")
      .replace(/\*\*/g, "")
      .replace(/^(?:[-*]|\d+\.)\s+/, "");
    for (const part of cleaned.split(/(?<=[.!?])\s+/)) {
      if (part.trim()) result.push(part.trim());
    }
  }
  return result;
}

test("kg skill and README prose follows Simplified Technical English (<= 25 words, no weak modals)", async () => {
  const docs = ["README.md", ...pluginJson.skills.map((dir) => `${dir}/SKILL.md`)];
  const violations = [];
  for (const doc of docs) {
    for (const sentence of extractSteSentences(await read(doc))) {
      const words = sentence.split(/\s+/).filter(Boolean);
      if (words.length > 25) {
        violations.push(`${doc} (${words.length} words): ${sentence}`);
      }
      if (/\b(should|may|might)\b/i.test(sentence)) {
        violations.push(`${doc} (weak modal): ${sentence}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

