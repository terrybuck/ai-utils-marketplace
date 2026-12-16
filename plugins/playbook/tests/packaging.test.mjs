import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");
const readJson = async (path) => JSON.parse(await read(path));

const pluginJson = await readJson("plugin.json");

test("plugin.json lists existing agents and the Claude manifest points to it", async () => {
  assert.equal(pluginJson.name, "playbook");
  assert.deepEqual(
    pluginJson.agents.map((a) => a.split("/").pop()),
    [
      "gm.agent.md",
      "coach.agent.md",
      "player.agent.md",
      "referee.agent.md",
      "code-reviewer.agent.md",
      "test-reviewer.agent.md",
      "enforcer.agent.md",
    ],
  );
  for (const agent of pluginJson.agents) assert.ok(existsSync(new URL(agent, root)), agent);
  assert.equal((await read(".claude-plugin/plugin.json")).trim(), "../plugin.json");
});

test("marketplace entry matches plugin.json", async () => {
  const marketplace = await readJson("../../.github/plugin/marketplace.json");
  const entry = marketplace.plugins.find((p) => p.name === "playbook");
  assert.ok(entry, "playbook entry missing");
  assert.equal(entry.source, "playbook");
  assert.equal(entry.version, pluginJson.version);
  assert.deepEqual(entry.agents, pluginJson.agents);
});

test("agents have frontmatter and do not pin hardcoded models", async () => {
  for (const agent of pluginJson.agents) {
    const text = await read(agent);
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    assert.ok(match, `${agent} frontmatter`);
    const name = /^name: ([\w-]+)/m.exec(match[1])?.[1];
    assert.ok(name, `${agent} name`);
    assert.match(match[1], /^description:/m);
    assert.doesNotMatch(match[1], /^model:/m, `${agent} must not pin a hardcoded model`);
  }
});

test("agents reference files that exist", async () => {
  for (const agent of pluginJson.agents) {
    const text = await read(agent);
    for (const [, ref] of text.matchAll(/`(references\/[\w.-]+)`/g)) {
      assert.ok(existsSync(new URL(ref, root)), `${agent} -> ${ref}`);
    }
  }
});

test("role limits keep gate analysis out of the player and split reviews across code and test reviewers", async () => {
  const player = await read("agents/player.agent.md");
  assert.match(player, /Never compute scores by hand/);
  assert.match(player, /at most 2 self-repair passes/);
  assert.match(player, /Never weaken a test/);
  const referee = await read("agents/referee.agent.md");
  assert.match(referee, /You have 3 attempts/);
  assert.match(referee, /Do not install or check libraries/);
  assert.match(referee, /Never auto-merge a PR that has Flags/);
  const coach = await read("agents/coach.agent.md");
  assert.match(coach, /Do not set `kickoff.model`/);
  assert.match(referee, /code-reviewer.*test-reviewer/);
  assert.doesNotMatch(referee, /Fix mistakes in code and tests yourself/);
  assert.match(referee, /You do not fix code/);
  assert.doesNotMatch(referee, /kickoff\.model: "/);
  const codeReviewer = await read("agents/code-reviewer.agent.md");
  assert.match(codeReviewer, /CODE_REVIEW_DONE/);
  assert.match(codeReviewer, /Do not edit code or tests/);
  const testReviewer = await read("agents/test-reviewer.agent.md");
  assert.match(testReviewer, /TEST_REVIEW_DONE/);
  assert.match(testReviewer, /Do not edit code or tests/);
  const coach = await read("agents/coach.agent.md");
  assert.match(coach, /Do not set `kickoff.model`/);
  const enforcer = await read("agents/enforcer.agent.md");
  assert.match(enforcer, /Never weaken a test/);
  assert.match(enforcer, /Never change a threshold/);
  assert.match(enforcer, /Do not run `gate\.mjs run`/);
  const handoff = await read("references/handoff-protocol.md");
  assert.match(handoff, /CODE_REVIEW_DONE/);
  assert.match(handoff, /TEST_REVIEW_DONE/);
  assert.match(handoff, /ENFORCER_DONE/);
  assert.match(handoff, /self_repair_passes:/);
  assert.match(handoff, /## Model routing/);
  assert.doesNotMatch(handoff, /kickoff\.model: "/);
});

async function proseSentences(file) {
  const text = await read(file);
  const sentences = [];
  let fenced = false;
  let frontmatter = 0;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "---") {
      frontmatter += 1;
      continue;
    }
    if (raw.trim().startsWith("```")) fenced = !fenced;
    if (fenced || raw.trim().startsWith("```") || raw.trim().startsWith("|") || raw.startsWith("#")) continue;
    if (frontmatter === 1 && !raw.startsWith("#")) continue;
    const line = raw.replace(/`[^`]*`/g, "X").replace(/\*\*/g, "").replace(/^\s*(?:[-*]|\d+\.)\s+/, "");
    for (const sentence of line.split(/(?<=[.!?:])\s+/)) {
      if (sentence.trim()) sentences.push(sentence.trim());
    }
  }
  return sentences;
}

test("agent and reference prose uses short sentences (STE)", async () => {
  const files = [
    ...pluginJson.agents,
    ...(await readdir(new URL("references/", root))).map((f) => `references/${f}`),
  ];
  const tooLong = [];
  for (const file of files) {
    for (const sentence of await proseSentences(file)) {
      if (sentence.split(/\s+/).length > 25) tooLong.push(`${file}: ${sentence}`);
    }
  }
  assert.deepEqual(tooLong, []);
});

test("CONTEXT.md defines the playbook terms", async () => {
  const context = await read("../../CONTEXT.md");
  for (const term of ["Slice brief", "Toolchain manifest", "Gate", "Blocking scope"]) {
    assert.match(context, new RegExp(`\\*\\*${term}\\*\\*`));
  }
});
