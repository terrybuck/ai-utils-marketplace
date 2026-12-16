import assert from "node:assert/strict";
import test from "node:test";
import { classifyGateWithJev, routeFilesWithJev } from "../scripts/lib/jev.mjs";
import { DEFAULT_RULES } from "../scripts/lib/rules.mjs";

test("routeFilesWithJev falls back deterministically when TYPESAFE_API_KEY is missing", async () => {
  const res = await routeFilesWithJev({
    files: ["src/app.ts", "src/app.test.ts"],
    rules: DEFAULT_RULES,
    env: {},
  });
  assert.equal(res.source, "deterministic-fallback");
  assert.deepEqual(res.focusManifest.spec, ["src/app.ts"]);
  assert.deepEqual(res.focusManifest.test, ["src/app.test.ts"]);
});

test("routeFilesWithJev classifies files into focus buckets while keeping security paths pinned", async () => {
  const requests = [];
  const fakeFetch = async (url, init) => {
    requests.push({ url, init });
    return {
      ok: true,
      json: async () => ({
        answers: {
          file_0: { choice: "low-risk" },
          file_1: { choice: "spec" },
          file_2: { choice: "test" },
          file_3: { choice: "unknown-bucket" },
        },
      }),
    };
  };

  const res = await routeFilesWithJev({
    files: ["src/auth/token.ts", "src/service.ts", "tests/service.test.ts", "src/helper.ts"],
    prTitle: "Update service",
    rules: DEFAULT_RULES,
    env: { TYPESAFE_API_KEY: "test-key" },
    fetchImpl: fakeFetch,
  });

  assert.equal(res.source, "jev-route");
  assert.deepEqual(res.focusManifest.security, ["src/auth/token.ts"]);
  assert.deepEqual(res.focusManifest.spec, ["src/service.ts", "src/helper.ts"]);
  assert.deepEqual(res.focusManifest.test, ["tests/service.test.ts"]);
  assert.deepEqual(res.focusManifest["low-risk"], []);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.redirect, "manual");
  assert.equal(requests[0].init.headers.Authorization, "Bearer test-key");
});

test("classifyGateWithJev auto-passes above confidence threshold and fails closed on errors", async () => {
  const passFetch = async () => ({
    ok: true,
    json: async () => ({
      answers: {
        spec_review: { noul: 0.1 },
        security_review: { noul: 0.05 },
        test_review: { noul: 0.12 },
      },
    }),
  });

  const passRes = await classifyGateWithJev({
    files: ["src/copy.ts"],
    changedLines: 5,
    env: { TYPESAFE_API_KEY: "k" },
    fetchImpl: passFetch,
  });
  assert.equal(passRes.action, "pass");
  assert.equal(passRes.source, "jev-gate");

  const queueFetch = async () => ({
    ok: true,
    json: async () => ({
      answers: {
        spec_review: { noul: 0.6 },
        security_review: { noul: 0.1 },
        test_review: { noul: 0.5 },
      },
    }),
  });
  const queueRes = await classifyGateWithJev({
    files: ["src/copy.ts"],
    changedLines: 12,
    env: { TYPESAFE_API_KEY: "k" },
    fetchImpl: queueFetch,
  });
  assert.equal(queueRes.action, "review");
  assert.deepEqual(queueRes.roles, ["spec-reviewer", "test-reviewer"]);

  const failClosed = await classifyGateWithJev({
    files: ["src/copy.ts"],
    env: { TYPESAFE_API_KEY: "k", REVIEW_JEV_URL: "ftp://blocked.invalid" },
    fetchImpl: passFetch,
  });
  assert.equal(failClosed.source, "fail-closed");
  assert.equal(failClosed.action, "review");
  assert.equal(failClosed.roles.length, 3);

  const malformed = await classifyGateWithJev({
    files: ["src/copy.ts"],
    env: { TYPESAFE_API_KEY: "k" },
    fetchImpl: async () => ({ ok: true, json: async () => ({ answers: { spec_review: {} } }) }),
  });
  assert.equal(malformed.source, "fail-closed");
});
