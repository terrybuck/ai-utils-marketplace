import { isAllowedProtocol } from "./env.mjs";

export const JEV_DEFAULT_URL = "https://api.typesafe.ai/v1/systemone";

const QUESTIONS = {
  needs_entry: {
    type: "noul",
    instructions:
      "The session has reached a point where the project Knowledge Graph needs a new entry " +
      "(a decision record, a progress update, or a finding).",
  },
  entry_kind: {
    type: "choice",
    instructions: "Which kind of Knowledge Graph entry is most needed right now",
    criteria: {
      decision: "A design decision, direction change, or ADR must be recorded",
      progress: "Work progressed and the status of an action must be recorded",
      finding: "An empirical finding or blocker must be recorded",
      none: "No entry is needed yet",
    },
  },
};

/**
 * Ask the Jev System One model whether the KG needs an entry.
 * The state must contain metadata only (counts and labels), never prompt, code, or file text.
 * Returns null when the key is missing, the call fails, or the reply is malformed.
 */
export async function askJev({ state, env = process.env, timeoutMs = 3000, fetchImpl = fetch } = {}) {
  const key = env.TYPESAFE_API_KEY;
  if (!key || env.KG_JEV === "0") return null;
  const url = env.KG_JEV_URL || JEV_DEFAULT_URL;
  if (!isAllowedProtocol(url)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ state, model: "jev-latest", questions: QUESTIONS }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body = await res.json();
    const noul = body?.answers?.needs_entry?.noul;
    if (typeof noul !== "number" || !Number.isFinite(noul)) return null;
    const kind = body?.answers?.entry_kind?.choice;
    return { noul, kind: typeof kind === "string" ? kind : null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
