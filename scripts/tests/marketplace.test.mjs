import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));

const claude = await readJson(".claude-plugin/marketplace.json");
const copilot = await readJson(".github/plugin/marketplace.json");

test("the Claude Code catalog lists the same plugins as the Copilot catalog", () => {
  assert.equal(claude.name, copilot.name);
  assert.deepEqual(claude.owner, copilot.owner);
  assert.deepEqual(
    claude.plugins.map(({ name, source, description }) => ({ name, source, description })),
    copilot.plugins.map(({ name, source, description }) => ({ name, source: `./plugins/${source}`, description })),
  );
});

test("each Claude Code catalog source holds a JSON manifest with the same name", async () => {
  for (const { name, source } of claude.plugins) {
    const path = `${source}/.claude-plugin/plugin.json`;
    assert.ok(existsSync(new URL(path, root)), path);
    assert.equal((await readJson(path)).name, name);
  }
});

// Claude Code rejects file-path hooks in a catalog entry and only partly loads the plugin.
test("Claude Code catalog entries leave hooks to each plugin manifest", () => {
  for (const entry of claude.plugins) assert.equal(entry.hooks, undefined, entry.name);
});
