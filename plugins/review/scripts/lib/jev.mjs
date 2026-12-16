import { buildDeterministicFocus, matchesAny, normalizePath } from "./rules.mjs";

export const JEV_SYSTEMONE_URL = "https://api.typesafe.ai/v1/systemone";
const VALID_BUCKETS = new Set(["spec", "security", "test", "low-risk"]);

function isSafeEndpoint(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  } catch {
    return false;
  }
}

async function postJev({ payload, env = process.env, timeoutMs = 4000, fetchImpl = fetch }) {
  const key = env.TYPESAFE_API_KEY;
  if (!key || env.REVIEW_JEV === "0") return null;
  const endpoint = env.REVIEW_JEV_URL || JEV_SYSTEMONE_URL;
  if (!isSafeEndpoint(endpoint)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "manual",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildFileRoutingQuestions(files) {
  const questions = {};
  files.forEach((file, idx) => {
    questions[`file_${idx}`] = {
      type: "choice",
      instructions: `Primary review focus bucket for changed file: ${file}`,
      criteria: {
        security: "Auth, permissions, input handling, persistence, network, secrets, or tenant boundaries",
        spec: "Core product logic, API contracts, schemas, or config behavior",
        test: "Automated tests, fixtures, or test harnesses",
        "low-risk": "Docs, formatting, comments, or non-functional metadata",
      },
    };
  });
  return questions;
}

export async function routeFilesWithJev({
  files = [],
  prTitle = "",
  rules,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = 4000,
}) {
  const normalized = files.map(normalizePath).filter(Boolean);
  const fallback = buildDeterministicFocus(normalized, rules);
  if (normalized.length === 0) {
    return { source: "deterministic", focusManifest: fallback };
  }

  const body = await postJev({
    payload: {
      model: "jev-latest",
      state: { prTitle, files: normalized },
      questions: buildFileRoutingQuestions(normalized),
    },
    env,
    timeoutMs,
    fetchImpl,
  });

  if (!body || !body.answers) {
    return { source: "deterministic-fallback", focusManifest: fallback };
  }

  const manifest = { spec: [], security: [], test: [], "low-risk": [] };
  normalized.forEach((file, idx) => {
    if (rules && matchesAny(file, rules.securityPaths)) {
      manifest.security.push(file);
      return;
    }
    const rawBucket = body.answers[`file_${idx}`]?.choice;
    const bucket = VALID_BUCKETS.has(rawBucket) ? rawBucket : "spec";
    manifest[bucket].push(file);
  });

  return { source: "jev-route", focusManifest: manifest };
}

const GATE_QUESTIONS = {
  spec_review: { type: "noul", instructions: "PR requires specialist spec review" },
  security_review: { type: "noul", instructions: "PR requires specialist security review" },
  test_review: { type: "noul", instructions: "PR requires specialist test review" },
};

export async function classifyGateWithJev({
  files = [],
  changedLines = 0,
  prTitle = "",
  skipConfidenceThreshold = 0.8,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs = 4000,
}) {
  const body = await postJev({
    payload: {
      model: "jev-latest",
      state: { prTitle, changedLines, files: files.map(normalizePath) },
      questions: GATE_QUESTIONS,
    },
    env,
    timeoutMs,
    fetchImpl,
  });

  if (!body || !body.answers) {
    return {
      source: "fail-closed",
      action: "review",
      roles: ["spec-reviewer", "security-reviewer", "test-reviewer"],
      reason: "Jev unavailable or malformed response (fail-closed)",
    };
  }

  const scores = {
    spec: body.answers.spec_review?.noul,
    security: body.answers.security_review?.noul,
    test: body.answers.test_review?.noul,
  };
  const values = Object.values(scores);
  if (values.some((v) => typeof v !== "number" || !Number.isFinite(v))) {
    return {
      source: "fail-closed",
      action: "review",
      roles: ["spec-reviewer", "security-reviewer", "test-reviewer"],
      reason: "Incomplete Jev scores (fail-closed)",
    };
  }

  const maxReviewNeed = Math.max(...values);
  const skipConfidence = 1 - maxReviewNeed;
  if (skipConfidence >= skipConfidenceThreshold) {
    return {
      source: "jev-gate",
      action: "pass",
      roles: [],
      skipConfidence: Number(skipConfidence.toFixed(3)),
      reason: `Jev skip confidence ${skipConfidence.toFixed(2)} >= ${skipConfidenceThreshold.toFixed(2)}`,
    };
  }

  const roles = [];
  if (scores.spec > 1 - skipConfidenceThreshold) roles.push("spec-reviewer");
  if (scores.security > 1 - skipConfidenceThreshold) roles.push("security-reviewer");
  if (scores.test > 1 - skipConfidenceThreshold) roles.push("test-reviewer");

  return {
    source: "jev-gate",
    action: "review",
    roles: roles.length > 0 ? roles : ["spec-reviewer", "security-reviewer", "test-reviewer"],
    skipConfidence: Number(skipConfidence.toFixed(3)),
    reason: `Jev queued ${roles.length || 3} specialist role(s)`,
  };
}
