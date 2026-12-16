import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildRepoMap, extractSymbols, formatRepoMap } from "../scripts/repo-map.mjs";

test("extractSymbols parses JS/TS exports and relative imports", () => {
  const src = `
    import { a } from "./common.mjs";
    import fs from "node:fs";
    export const LIMIT = 10;
    export async function runTask() {}
    export class Worker {}
    export { helper as runHelper };
  `;
  const res = extractSymbols(src, ".mjs");
  assert.deepEqual(res.exports, ["LIMIT", "Worker", "runHelper", "runTask"]);
  assert.deepEqual(res.imports, ["./common.mjs"]);
});

test("extractSymbols parses C# public types and usings", () => {
  const src = `
    using System;
    using MyApp.Core;
    public sealed class OrderService {}
    public interface IOrderRepo {}
  `;
  const res = extractSymbols(src, ".cs");
  assert.deepEqual(res.exports, ["IOrderRepo", "OrderService"]);
  assert.deepEqual(res.imports, ["MyApp.Core", "System"]);
});

test("buildRepoMap and formatRepoMap skip ignored dirs and produce compact output", () => {
  const root = mkdtempSync(join(tmpdir(), "playbook-repomap-"));
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(root, "src", "app.ts"), 'import { x } from "./util.ts";\nexport function start() {}\n');
  writeFileSync(join(root, "node_modules", "pkg", "index.js"), "export const ignored = 1;\n");

  const map = buildRepoMap(root);
  assert.equal(map.count, 1);
  assert.equal(map.entries[0].file, "src/app.ts");
  assert.deepEqual(map.entries[0].exports, ["start"]);
  assert.deepEqual(map.entries[0].imports, ["./util.ts"]);

  const text = formatRepoMap(map);
  assert.match(text, /# Repo Map \(1 files\)/);
  assert.match(text, /- src\/app\.ts: exports \[start\] -> imports \[\.\/util\.ts\]/);
});
