import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { compareVersions, evaluate, parseSemver, pluginOfChange, run } from "../version-gate.mjs";

const manifest = (version) => JSON.stringify({ name: "p", version });
const marketplace = (version) => JSON.stringify({ plugins: [{ name: "p", source: "p", version }] });

function files(map) {
  return (path) => map[path] ?? null;
}

function check({ head = "1.0.0", entry = head, claude, base = "1.0.0", changedFiles = ["plugins/p/scripts/a.mjs"] }) {
  const headFiles = {
    ".github/plugin/marketplace.json": marketplace(entry),
    "plugins/p/plugin.json": manifest(head),
  };
  if (claude !== undefined) headFiles["plugins/p/.claude-plugin/plugin.json"] = claude;
  return evaluate({
    plugins: ["p"],
    changedFiles,
    readHead: files(headFiles),
    readBase: files({ "plugins/p/plugin.json": base === null ? null : manifest(base) }),
  });
}

test("compareVersions follows semver precedence including prereleases", () => {
  assert.equal(compareVersions("0.4.0-beta", "0.3.0-beta"), 1);
  assert.equal(compareVersions("0.2.1", "0.2.0"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0-rc.1"), 1);
  assert.equal(compareVersions("1.0.0-rc.1", "1.0.0"), -1);
  assert.equal(compareVersions("1.0.0-beta.2", "1.0.0-beta.11"), -1);
  assert.equal(compareVersions("1.0.0-1", "1.0.0-a"), -1);
  assert.equal(compareVersions("1.0.0-alpha", "1.0.0-alpha.1"), -1);
  assert.equal(compareVersions("1.0.0-alpha.1", "1.0.0-alpha"), 1);
  assert.equal(compareVersions("1.0.0+build", "1.0.0"), 0);
  assert.throws(() => compareVersions("1.0", "1.0.0"), /Invalid semver/);
  assert.equal(parseSemver("v1.0.0"), null);
  assert.equal(parseSemver(undefined), null);
});

test("pluginOfChange ignores tests, plugin README and non-plugin paths", () => {
  assert.equal(pluginOfChange("plugins/kg/scripts/x.mjs"), "kg");
  assert.equal(pluginOfChange("plugins/kg/agents/a.agent.md"), "kg");
  assert.equal(pluginOfChange("plugins\\kg\\plugin.json"), "kg");
  assert.equal(pluginOfChange("plugins/kg/skills/s/README.md"), "kg");
  assert.equal(pluginOfChange("plugins/kg/README.md"), null);
  assert.equal(pluginOfChange("plugins/kg/tests/x.test.mjs"), null);
  assert.equal(pluginOfChange("plugins/kg"), null);
  assert.equal(pluginOfChange("README.md"), null);
  assert.equal(pluginOfChange("scripts/version-gate.mjs"), null);
});

test("passes when a changed plugin raises its version everywhere", () => {
  assert.deepEqual(check({ head: "1.0.1", claude: manifest("1.0.1") }), []);
});

test("fails when plugin files change without a version bump", () => {
  const [msg, ...rest] = check({});
  assert.equal(rest.length, 0);
  assert.match(msg, /p: plugin files changed but version is still 1\.0\.0/);
});

test("fails when the version goes down", () => {
  assert.equal(check({ head: "0.9.0", base: "1.0.0" }).length, 1);
});

test("passes when only tests or the plugin README changed", () => {
  assert.deepEqual(check({ changedFiles: ["plugins/p/tests/a.test.mjs", "plugins/p/README.md"] }), []);
});

test("passes for a plugin that does not exist at the base", () => {
  assert.deepEqual(check({ base: null }), []);
});

test("fails when marketplace.json and plugin.json disagree, even without file changes", () => {
  const [msg] = check({ head: "1.0.1", entry: "1.0.0", changedFiles: [] });
  assert.match(msg, /marketplace\.json says 1\.0\.0 but plugins\/p\/plugin\.json says 1\.0\.1/);
});

test("fails when the Claude manifest disagrees but ignores a non-JSON pointer file", () => {
  assert.match(check({ claude: manifest("0.9.0"), changedFiles: [] })[0], /\.claude-plugin\/plugin\.json says 0\.9\.0/);
  assert.deepEqual(check({ claude: "../plugin.json", changedFiles: [] }), []);
});

test("fails for a missing marketplace entry, invalid version and invalid marketplace", () => {
  const noEntry = evaluate({
    plugins: ["p"],
    changedFiles: [],
    readHead: files({ ".github/plugin/marketplace.json": JSON.stringify({ plugins: [] }), "plugins/p/plugin.json": manifest("1.0.0") }),
    readBase: files({}),
  });
  assert.match(noEntry[0], /no entry in/);
  const badVersion = evaluate({
    plugins: ["p"],
    changedFiles: [],
    readHead: files({ ".github/plugin/marketplace.json": marketplace("1.0.0"), "plugins/p/plugin.json": manifest("one") }),
    readBase: files({}),
  });
  assert.match(badVersion[0], /needs a valid semver/);
  const noMarketplace = evaluate({ plugins: ["p"], changedFiles: [], readHead: files({}), readBase: files({}) });
  assert.match(noMarketplace[0], /missing or invalid/);
});

test("fails for a plugin directory without plugin.json", () => {
  const out = evaluate({
    plugins: ["p", "q"],
    changedFiles: ["plugins/q/agents/a.agent.md"],
    readHead: files({ ".github/plugin/marketplace.json": marketplace("1.0.0"), "plugins/p/plugin.json": manifest("1.0.0") }),
    readBase: files({}),
  });
  assert.equal(out.length, 1);
  assert.match(out[0], /q: plugins\/q\/ has no plugin\.json/);
});

test("fails for a marketplace entry whose plugin directory does not exist", () => {
  const out = evaluate({
    plugins: [],
    changedFiles: [],
    readHead: files({ ".github/plugin/marketplace.json": marketplace("1.0.0") }),
    readBase: files({}),
  });
  assert.equal(out.length, 1);
  assert.match(out[0], /p: listed in .*marketplace\.json but plugins\/p\/ does not exist/);
});

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

test("run compares the working tree against the merge-base of the base ref", () => {
  const root = mkdtempSync(join(tmpdir(), "version-gate-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "t");
  write(root, ".github/plugin/marketplace.json", marketplace("1.0.0"));
  write(root, "plugins/p/plugin.json", manifest("1.0.0"));
  write(root, "plugins/p/scripts/a.mjs", "export {};\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");

  git(root, "checkout", "-q", "-b", "feature");
  assert.deepEqual(run(root, "main").violations, []);

  write(root, "plugins/p/scripts/b.mjs", "export {};\n");
  const failing = run(root, "main");
  assert.equal(failing.plugins.length, 1);
  assert.match(failing.violations[0], /still 1\.0\.0/);

  write(root, "plugins/p/plugin.json", manifest("1.0.1"));
  write(root, ".github/plugin/marketplace.json", marketplace("1.0.1"));
  assert.deepEqual(run(root, "main").violations, []);

  assert.throws(() => run(root, "no-such-ref"), /Cannot resolve base ref/);

  mkdirSync(join(root, "plugins/orphan"));
  const orphan = run(root, "main");
  assert.equal(orphan.plugins.length, 2);
  assert.match(orphan.violations[0], /orphan: plugins\/orphan\/ has no plugin\.json/);
});
