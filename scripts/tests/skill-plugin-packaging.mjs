import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import test from "node:test";

const MAX_SENTENCE_WORDS = 25;
const WEAK_MODAL = /\b(?:should|may|might)\b/i;

function proseSentences(markdown) {
  return markdown
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/```[\s\S]*?```/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith("|"))
    .flatMap((line) =>
      line
        .replace(/`[^`]*`/g, "CODE")
        .replace(/\*\*/g, "")
        .replace(/^(?:[-*]|\d+\.)\s+/, "")
        .split(/(?<=[.!?])\s+/),
    )
    .filter(Boolean);
}

/**
 * Registers the packaging tests shared by plugins that ship only skills.
 * @param {object} options
 * @param {URL} options.root plugin directory URL
 * @param {string} options.name expected plugin name and marketplace source
 * @param {string[]} options.skills expected skill directories in plugin.json
 * @param {string[]} [options.docs] extra markdown files that must follow the prose limits
 */
export async function testSkillPluginPackaging({ root, name, skills: expectedSkills, docs = [] }) {
  const text = (rel) => readFile(new URL(rel, root), "utf8");
  const json = async (rel) => JSON.parse(await text(rel));
  const plugin = await json("plugin.json");

  test("plugin manifest, Claude mirror, and marketplace entry agree", async () => {
    assert.equal(plugin.name, name);
    assert.deepEqual(plugin.skills, expectedSkills);
    assert.deepEqual(await json(".claude-plugin/plugin.json"), plugin);

    const { plugins } = await json("../../.github/plugin/marketplace.json");
    const { source, version, skills } = plugins.find((item) => item.name === plugin.name) ?? {};
    assert.deepEqual({ source, version, skills }, {
      source: name,
      version: plugin.version,
      skills: plugin.skills,
    });
  });

  test("each skill declares its folder name and a description", async () => {
    for (const dir of plugin.skills) {
      const [, frontmatter = ""] = /^---\r?\n([\s\S]*?)\r?\n---/.exec(await text(`${dir}/SKILL.md`)) ?? [];
      assert.equal(/^name:\s+(\S+)\s*$/m.exec(frontmatter)?.[1], basename(dir));
      assert.match(frontmatter, /^description:\s+\S+/m);
    }
  });

  test("skills and listed docs follow Simplified Technical English limits", async () => {
    const problems = [];
    for (const file of [...docs, ...plugin.skills.map((dir) => `${dir}/SKILL.md`)]) {
      for (const sentence of proseSentences(await text(file))) {
        const words = sentence.split(/\s+/).filter(Boolean).length;
        if (words > MAX_SENTENCE_WORDS) problems.push(`${file}: ${words} words: ${sentence}`);
        if (WEAK_MODAL.test(sentence)) problems.push(`${file}: weak modal: ${sentence}`);
      }
    }
    assert.deepEqual(problems, []);
  });
}
