import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { buildProfile, checkTool, detectStacks } from "../scripts/catalog.mjs";
import { globFiles } from "../scripts/common.mjs";
import { detect, setup, verify } from "../scripts/toolchain.mjs";

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "playbook-tc-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const nodeRepo = (extra = {}) => repo({ "package.json": JSON.stringify({ devDependencies: { vitest: "1" } }), "eslint.config.js": "", ...extra });

// Fake installer that creates the files a real install would create.
function fakeRun(root, { failOn } = {}) {
  const calls = [];
  const run = (command) => {
    calls.push(command);
    if (failOn && command.includes(failOn)) return { status: 1, stdout: "", stderr: "boom\nregistry down" };
    const match = /--save-dev (\S+)|add -D (\S+)/.exec(command);
    if (match) {
      const spec = match[1] ?? match[2];
      const versionMarker = spec.lastIndexOf("@");
      const name = versionMarker > spec.indexOf("/") ? spec.slice(0, versionMarker) : spec;
      const version = versionMarker > spec.indexOf("/") ? `${spec.slice(versionMarker + 1)}.2.3` : "1.2.3";
      const dir = join(root, "node_modules", ...name.split("/"));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  return { run, calls };
}

test("detectStacks finds node and dotnet", () => {
  assert.deepEqual(detectStacks(nodeRepo()), ["node"]);
  assert.deepEqual(detectStacks(repo({ "src/App.csproj": "<Project/>" })), ["dotnet"]);
  assert.deepEqual(detectStacks(repo({ "package.json": "{}", "App.sln": "" })), ["node", "dotnet"]);
  assert.equal(detect(repo({})).status, "none");
  assert.equal(detect(repo({ "package.json": "{}", "App.sln": "" })).status, "ambiguous");
});

test("node profile follows the repo test runner and package manager", () => {
  const vitest = buildProfile("node", nodeRepo());
  assert.ok(vitest.tools.some((t) => t.name === "@vitest/coverage-v8"));
  assert.deepEqual(
    vitest.tools.find((t) => t.name === "@vitest/coverage-v8").install,
    ["npm install --save-dev @vitest/coverage-v8@1"],
  );
  assert.match(vitest.gates.crap.command, /vitest run --coverage/);
  assert.equal(vitest.gates.crap.captureStdout, true);

  const jest = buildProfile("node", repo({ "package.json": JSON.stringify({ devDependencies: { jest: "1" } }), "pnpm-lock.yaml": "" }));
  assert.match(jest.gates.mutation.command, /^pnpm exec stryker run --reporters json --testRunner jest/);
  assert.deepEqual(jest.restore, ["pnpm install --frozen-lockfile"]);

  const plain = buildProfile("node", repo({ "package.json": "{}" }));
  assert.ok(plain.tools.some((t) => t.name === "c8"));
  assert.match(plain.gates.mutation.command, /--commandRunner.command "node --test"/);

  const npmTest = buildProfile("node", repo({ "package.json": JSON.stringify({ scripts: { test: "mocha" } }) }));
  assert.match(npmTest.gates.mutation.command, /--commandRunner.command "npm test"/);

  const oldStryker = buildProfile(
    "node",
    repo({ "package.json": JSON.stringify({ devDependencies: { vitest: "^1.2.0", "@stryker-mutator/core": "^8.0.0" } }) }),
  );
  assert.deepEqual(
    oldStryker.tools.find((t) => t.name === "@stryker-mutator/vitest-runner").install,
    ["npm install --save-dev @stryker-mutator/vitest-runner@8"],
  );
});

test("dotnet profile targets test projects and the solution", () => {
  const root = repo({
    "App.sln": "",
    "src/App.Tests/App.Tests.csproj": '<Project><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17"/></ItemGroup></Project>',
    "src/App/App.csproj": "<Project/>",
  });
  const profile = buildProfile("dotnet", root);
  assert.deepEqual(profile.tools[0].check.projects, ["src/App.Tests/App.Tests.csproj"]);
  assert.deepEqual(profile.tools[0].install, ['dotnet add "src/App.Tests/App.Tests.csproj" package coverlet.collector']);
  assert.deepEqual(profile.tools[1].install, ["dotnet new tool-manifest", "dotnet tool install dotnet-stryker"]);
  assert.match(profile.gates.mutation.command, /--solution "App.sln"/);
  assert.throws(() => buildProfile("cobol", root), /No toolchain profile/);
});

test("checkTool reads versions from the file system", () => {
  const root = repo({
    ".config/dotnet-tools.json": JSON.stringify({ tools: { "dotnet-stryker": { version: "4.0.0" } } }),
    "T.csproj": '<PackageReference Include="coverlet.collector" Version="6.0.2" />',
  });
  assert.deepEqual(checkTool(root, { type: "dotnet-tool", name: "dotnet-stryker" }), { installed: true, version: "4.0.0" });
  assert.equal(checkTool(root, { type: "dotnet-tool", name: "other" }).installed, false);
  assert.deepEqual(checkTool(root, { type: "csproj-package", name: "coverlet.collector", projects: ["T.csproj"] }), {
    installed: true,
    version: "6.0.2",
  });
  assert.equal(checkTool(root, { type: "csproj-package", name: "x", projects: [] }).installed, false);
  assert.equal(checkTool(root, { type: "npm-package", name: "@a/b" }).installed, false);
  const versionRoot = repo({ "node_modules/pkg/package.json": JSON.stringify({ version: "2.1.0" }) });
  assert.deepEqual(checkTool(versionRoot, { type: "npm-package", name: "pkg", major: 1 }), {
    installed: false,
    reason: "requires major 1; found 2.1.0",
  });
  assert.throws(() => checkTool(root, { type: "nope" }), /Unknown check type/);
});

test("setup installs missing tools, writes both files, and lists what it installed", () => {
  const root = nodeRepo();
  const stateRoot = repo({});
  const { run } = fakeRun(root);
  const result = setup({ root, stateRoot, run });
  assert.equal(result.status, "ok");
  assert.deepEqual(result.installedByPlaybook.sort(), [
    "@stryker-mutator/core",
    "@stryker-mutator/vitest-runner",
    "@vitest/coverage-v8",
    "crap4js",
    "eslint",
    "jscpd",
    "knip",
  ]);
  const toolchain = JSON.parse(readFileSync(join(root, ".playbook/toolchain.json"), "utf8"));
  assert.equal(toolchain.stack, "node");
  const state = JSON.parse(readFileSync(join(stateRoot, ".playbook/local/verification.json"), "utf8"));
  assert.equal(state.gates.crap.available, true);
  assert.equal(state.installed.find((i) => i.name === "crap4js").version, "1.2.3");
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), ".playbook/local/\n");
  setup({ root, stateRoot, run });
  assert.equal(readFileSync(join(root, ".gitignore"), "utf8"), ".playbook/local/\n");
});

test("setup skips tools that already exist and keeps the installed list", () => {
  const root = nodeRepo();
  const stateRoot = repo({});
  const first = fakeRun(root);
  setup({ root, stateRoot, run: first.run });
  const second = fakeRun(root);
  const result = setup({ root, stateRoot, run: second.run });
  assert.deepEqual(second.calls, []);
  assert.equal(result.installedByPlaybook.length, 7);
});

test("setup marks a gate unavailable when an install fails", () => {
  const root = nodeRepo();
  const stateRoot = repo({});
  const { run } = fakeRun(root, { failOn: "crap4js" });
  const result = setup({ root, stateRoot, run });
  assert.equal(result.status, "degraded");
  assert.equal(result.unavailable.length, 1);
  assert.equal(result.unavailable[0].gate, "crap");
  assert.match(result.unavailable[0].reason, /crap4js: install failed: boom \| registry down/);
});

test("setup asks for a stack when the repo is ambiguous or empty", () => {
  assert.equal(setup({ root: repo({}), run: () => assert.fail("no") }).status, "no-stack");
  const both = repo({ "package.json": "{}", "App.sln": "" });
  assert.equal(setup({ root: both, run: () => assert.fail("no") }).status, "ambiguous-stack");
});

test("verify reports missing, stale, ok, and degraded states", () => {
  const root = nodeRepo();
  const stateRoot = repo({});
  assert.equal(verify({ root, stateRoot }).status, "missing-toolchain");
  const { run } = fakeRun(root);
  setup({ root, stateRoot, run });
  assert.equal(verify({ root, stateRoot }).status, "ok");

  writeFileSync(join(root, "node_modules/crap4js/package.json"), "{}");
  assert.equal(verify({ root, stateRoot }).status, "ok");

  writeFileSync(join(root, ".playbook/toolchain.json"), "{ \"tools\": [], \"gates\": {} }\n");
  assert.equal(verify({ root, stateRoot }).status, "stale");

  assert.equal(verify({ root, stateRoot: repo({}) }).status, "not-verified");
});

test("verify detects a removed tool and marks its gate unavailable", () => {
  const root = nodeRepo();
  const stateRoot = repo({});
  setup({ root, stateRoot, run: fakeRun(root).run });
  rmSync(join(root, "node_modules/crap4js"), { recursive: true });
  const result = verify({ root, stateRoot });
  assert.equal(result.status, "degraded");
  assert.deepEqual(result.unavailable.map((u) => u.gate), ["crap"]);
});
test("globFiles supports * and ** and skips node_modules", () => {
  const root = repo({
    "a/TestResults/1/cov.xml": "",
    "b/c/TestResults/2/cov.xml": "",
    "node_modules/x/TestResults/3/cov.xml": "",
    "a/TestResults/1/other.xml": "",
  });
  const found = globFiles(root, "**/TestResults/*/cov.xml").map((f) => f.slice(root.length + 1).replaceAll("\\", "/"));
  assert.deepEqual(found.sort(), ["a/TestResults/1/cov.xml", "b/c/TestResults/2/cov.xml"]);
});
