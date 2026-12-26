import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { readJson } from "./common.mjs";

const IGNORED = new Set([".git", "node_modules", "bin", "obj", "StrykerOutput", "TestResults"]);
const JSCPD_MAJOR = 4;
const JSCPD_IGNORE = "**/node_modules/**,**/coverage/**,**/reports/**,**/.playbook/**,**/.claude-plugin/**,**/bin/**,**/obj/**,**/TestResults/**";
const JSCPD_REPORT = ".playbook/local/reports/jscpd/jscpd-report.json";
const ESLINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
];

function walk(root, maxDepth, accept) {
  const found = [];
  const visit = (dir, depth) => {
    let entries = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      let isDir = false;
      try {
        isDir = statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        if (!IGNORED.has(entry) && depth < maxDepth) visit(full, depth + 1);
      } else if (accept(entry)) {
        found.push(relative(root, full).replaceAll("\\", "/"));
      }
    }
  };
  visit(root, 0);
  return found;
}

export function detectStacks(root) {
  const stacks = [];
  if (existsSync(join(root, "package.json"))) stacks.push("node");
  if (walk(root, 4, (name) => /\.(sln|csproj)$/.test(name)).length > 0) stacks.push("dotnet");
  return stacks;
}

function nodeProfile(root) {
  const pkg = readJson(join(root, "package.json"));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const pm = existsSync(join(root, "pnpm-lock.yaml"))
    ? "pnpm"
    : existsSync(join(root, "yarn.lock"))
      ? "yarn"
      : "npm";
  const add = { npm: "npm install --save-dev", pnpm: "pnpm add -D", yarn: "yarn add -D" }[pm];
  const exec = { npm: "npx --no-install", pnpm: "pnpm exec", yarn: "yarn" }[pm];
  const restore = { npm: "npm ci", pnpm: "pnpm install --frozen-lockfile", yarn: "yarn install --frozen-lockfile" }[pm];
  const runner = deps.vitest ? "vitest" : deps.jest ? "jest" : "node";
  const testCommand = pkg.scripts?.test ? "npm test" : "node --test";
  const majorOf = (version) => {
    const match = /^\D*(\d+)/.exec(version ?? "");
    return match ? Number(match[1]) : undefined;
  };
  const npmTool = (name, gate, { installSpec = name, major } = {}) => ({
    name,
    gate,
    ecosystem: "npm",
    check: { type: "npm-package", name, major },
    install: [`${add} ${installSpec}`],
  });
  const strykerMajor = majorOf(deps["@stryker-mutator/core"]);
  const tools = [
    npmTool("crap4js", "crap"),
    npmTool("@stryker-mutator/core", "mutation"),
    npmTool("eslint", "issues"),
    {
      name: "eslint-config",
      gate: "issues",
      ecosystem: "config",
      check: { type: "eslint-config" },
      install: [],
    },
    npmTool("jscpd", "duplication", { installSpec: `jscpd@${JSCPD_MAJOR}`, major: JSCPD_MAJOR }),
    npmTool("knip", "dead-code", { installSpec: "knip@^6.44.1" }),
  ];
  let coverageCommand;
  let mutationRunner;
  if (runner === "vitest") {
    const vitestMajor = majorOf(deps.vitest);
    const coverageName = "@vitest/coverage-v8";
    const vitestRunner = "@stryker-mutator/vitest-runner";
    tools.push(
      npmTool(coverageName, ["crap", "coverage"], {
        installSpec: vitestMajor ? `${coverageName}@${vitestMajor}` : coverageName,
        major: vitestMajor,
      }),
      npmTool(vitestRunner, "mutation", {
        installSpec: strykerMajor ? `${vitestRunner}@${strykerMajor}` : vitestRunner,
        major: strykerMajor,
      }),
    );
    coverageCommand = `${exec} vitest run --coverage --coverage.reporter=lcov`;
    mutationRunner = "--testRunner vitest";
  } else if (runner === "jest") {
    const jestRunner = "@stryker-mutator/jest-runner";
    tools.push(
      npmTool(jestRunner, "mutation", {
        installSpec: strykerMajor ? `${jestRunner}@${strykerMajor}` : jestRunner,
        major: strykerMajor,
      }),
    );
    coverageCommand = `${exec} jest --coverage --coverageReporters=lcov`;
    mutationRunner = "--testRunner jest";
  } else {
    tools.push(npmTool("c8", ["crap", "coverage"]));
    coverageCommand = `${exec} c8 --reporter=lcov ${testCommand}`;
    mutationRunner = `--testRunner command --commandRunner.command "${testCommand}" --coverageAnalysis off`;
  }
  return {
    stack: "node",
    restore: [restore],
    tools,
    gates: {
      crap: {
        tool: "crap4js",
        command: `${exec} crap4js --format json --coverage-cmd "${coverageCommand}"`,
        captureStdout: true,
        ignoreExit: true,
        report: { path: ".playbook/local/reports/crap.json", format: "crap4js-json" },
      },
      mutation: {
        tool: "@stryker-mutator/core",
        command: `${exec} stryker run --reporters json ${mutationRunner}`,
        report: { path: "reports/mutation/mutation.json", format: "stryker-json" },
      },
      coverage: {
        tool: runner === "jest" ? "jest" : runner === "vitest" ? "@vitest/coverage-v8" : "c8",
        command: coverageCommand,
        report: { path: "coverage/lcov.info", format: "lcov" },
      },
      issues: {
        tool: "eslint",
        command: `${exec} eslint . -f json`,
        captureStdout: true,
        ignoreExit: true,
        report: { path: ".playbook/local/reports/issues.json", format: "eslint-json" },
      },
      duplication: {
        tool: "jscpd",
        command: `${exec} jscpd . --reporters json --output .playbook/local/reports/jscpd --silent --gitignore --ignore "${JSCPD_IGNORE}"`,
        report: { path: JSCPD_REPORT, format: "jscpd-json" },
      },
      "dead-code": {
        tool: "knip",
        command: `${exec} knip --reporter json --include files,exports,types,enumMembers,namespaceMembers,duplicates,dependencies --exclude devDependencies,binaries,unlisted,unresolved --no-config-hints`,
        captureStdout: true,
        ignoreExit: true,
        report: { path: ".playbook/local/reports/dead-code.json", format: "knip-json" },
      },
      ...(pkg.scripts?.invariants
        ? { invariants: { tool: "invariants", command: "npm run invariants" } }
        : {}),
    },
  };
}

function dotnetProfile(root) {
  const files = walk(root, 4, (name) => /\.(sln|csproj)$/.test(name));
  const solution = files.find((f) => f.endsWith(".sln"));
  const testProjects = files
    .filter((f) => f.endsWith(".csproj"))
    .filter((f) => readFileSync(join(root, f), "utf8").includes("Microsoft.NET.Test.Sdk"));
  const hasManifest = existsSync(join(root, ".config", "dotnet-tools.json"));
  const strykerInstall = [...(hasManifest ? [] : ["dotnet new tool-manifest"]), "dotnet tool install dotnet-stryker"];
  const buildTarget = solution ? `"${solution}"` : "";
  const testDir = testProjects.length === 1 ? testProjects[0].split("/").slice(0, -1).join("/") : "";
  const mutationCommand = solution
    ? `dotnet stryker --reporter json --solution "${solution}"`
    : `cd "${testDir || "."}" && dotnet stryker --reporter json`;
  const jscpdDir = ".playbook/local/tools";
  const jscpdInstall = `npm install --prefix ${jscpdDir} jscpd@${JSCPD_MAJOR}`;
  return {
    stack: "dotnet",
    restore: ["dotnet restore", "dotnet tool restore", jscpdInstall],
    tools: [
      {
        name: "coverlet.collector",
        gate: ["crap", "coverage"],
        ecosystem: "nuget",
        check: { type: "csproj-package", name: "coverlet.collector", projects: testProjects },
        install: testProjects.map((p) => `dotnet add "${p}" package coverlet.collector`),
      },
      {
        name: "dotnet-stryker",
        gate: "mutation",
        ecosystem: "dotnet-tool",
        check: { type: "dotnet-tool", name: "dotnet-stryker" },
        install: strykerInstall,
      },
      {
        name: "jscpd",
        gate: "duplication",
        ecosystem: "npm",
        check: { type: "npm-package", name: "jscpd", major: JSCPD_MAJOR, prefix: jscpdDir },
        install: [jscpdInstall],
      },
    ],
    gates: {
      crap: {
        tool: "coverlet.collector",
        command: 'dotnet test --collect:"XPlat Code Coverage"',
        report: { path: "**/TestResults/*/coverage.cobertura.xml", format: "cobertura" },
      },
      mutation: {
        tool: "dotnet-stryker",
        command: mutationCommand,
        report: { path: "**/StrykerOutput/**/reports/mutation-report.json", format: "stryker-json" },
      },
      coverage: {
        tool: "coverlet.collector",
        command: 'dotnet test --collect:"XPlat Code Coverage"',
        report: { path: "**/TestResults/*/coverage.cobertura.xml", format: "cobertura-lines" },
      },
      issues: {
        tool: "dotnet build",
        command: `dotnet build --no-incremental ${buildTarget} "-p:ErrorLog=.playbook/local/reports/issues.sarif%2Cversion=2.1"`,
        ignoreExit: true,
        report: { path: "**/.playbook/local/reports/issues.sarif", format: "sarif" },
      },
      duplication: {
        tool: "jscpd",
        command: `node ${jscpdDir}/node_modules/jscpd/bin/jscpd . --reporters json --output .playbook/local/reports/jscpd --silent --gitignore --ignore "${JSCPD_IGNORE}"`,
        report: { path: JSCPD_REPORT, format: "jscpd-json" },
      },
    },
  };
}

export function buildProfile(stack, root) {
  if (stack === "node") return nodeProfile(root);
  if (stack === "dotnet") return dotnetProfile(root);
  throw new Error(`No toolchain profile for stack "${stack}"`);
}

// Fast file-system check. Returns { installed, version }.
export function checkTool(root, check) {
  if (check.type === "npm-package") {
    const file = join(root, check.prefix ?? "", "node_modules", ...check.name.split("/"), "package.json");
    if (!existsSync(file)) return { installed: false };
    const version = readJson(file).version;
    const major = /^\D*(\d+)/.exec(version ?? "")?.[1];
    if (check.major && Number(major) !== check.major) {
      return { installed: false, reason: `requires major ${check.major}; found ${version ?? "unknown"}` };
    }
    return { installed: true, version };
  }
  if (check.type === "eslint-config") {
    const found = ESLINT_CONFIGS.some((name) => existsSync(join(root, name)));
    const inPackage = existsSync(join(root, "package.json")) && readJson(join(root, "package.json")).eslintConfig;
    return found || inPackage ? { installed: true } : { installed: false, reason: "no ESLint config found" };
  }
  if (check.type === "csproj-package") {
    if (check.projects.length === 0) return { installed: false, reason: "no test project found" };
    let version;
    for (const project of check.projects) {
      const text = readFileSync(join(root, project), "utf8");
      const tag = new RegExp(`<PackageReference[^>]*Include="${check.name}"[^>]*>`, "i").exec(text);
      if (!tag) return { installed: false };
      version ??= /Version="([^"]*)"/.exec(tag[0])?.[1];
    }
    return { installed: true, version };
  }
  if (check.type === "dotnet-tool") {
    const file = join(root, ".config", "dotnet-tools.json");
    if (!existsSync(file)) return { installed: false };
    const entry = readJson(file).tools?.[check.name];
    return entry ? { installed: true, version: entry.version } : { installed: false };
  }
  throw new Error(`Unknown check type "${check.type}"`);
}
