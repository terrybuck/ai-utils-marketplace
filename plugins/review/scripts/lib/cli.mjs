export const REVIEW_LABELS = [
  "review:needed",
  "review:in-progress",
  "review:pass",
  "review:changes-requested",
  "review:role-spec",
  "review:role-security",
  "review:role-test",
];

const ROLE_TO_LABEL = {
  "spec-reviewer": "review:role-spec",
  "security-reviewer": "review:role-security",
  "test-reviewer": "review:role-test",
};

export function parseFlags(argv = []) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 2) {
      out[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.slice(2);
    const peek = argv[i + 1];
    out[key] = peek && !peek.startsWith("--") ? argv[++i] : true;
  }
  return out;
}

export function planLabels(decision) {
  if (decision.action === "pass") {
    return {
      add: ["review:pass"],
      remove: [
        "review:needed",
        "review:in-progress",
        "review:changes-requested",
        "review:role-spec",
        "review:role-security",
        "review:role-test",
      ],
    };
  }

  const roleLabels = (decision.roles || []).map((r) => ROLE_TO_LABEL[r]).filter(Boolean);
  const add = ["review:needed", ...roleLabels];
  const addSet = new Set(add);
  const remove = REVIEW_LABELS.filter((label) => !addSet.has(label) && label !== "review:in-progress");
  return { add, remove };
}

export function formatTriageMarkdown(result) {
  const lines = [
    `### Role-Based Review Triage (\`${result.mode}\` mode)`,
    "",
    `- **Decision:** \`${result.action}\` (${result.source})`,
    `- **Reason:** ${result.reason}`,
    `- **Queued Roles:** ${result.roles.length > 0 ? result.roles.join(", ") : "none"}`,
  ];

  const buckets = result.focusManifest || {};
  const entries = Object.entries(buckets).filter(([, list]) => Array.isArray(list) && list.length > 0);
  if (entries.length > 0) {
    lines.push("", "| Focus Bucket | Files |", "|---|---|");
    for (const [bucket, list] of entries) {
      lines.push(`| \`${bucket}\` | ${list.map((f) => `\`${f}\``).join(", ")} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function ensureLabels(labels, repoArgs, exec) {
  for (const label of labels || []) {
    try {
      exec("gh", ["label", "create", label, "--force", ...repoArgs], { stdio: "ignore" });
    } catch {
      // label may already exist or token may lack label-create scope
    }
  }
}

export function fetchPrLabelSet(pr, repoArgs, exec) {
  try {
    const raw = exec("gh", ["pr", "view", String(pr), ...repoArgs, "--json", "labels"], { encoding: "utf8" });
    const parsed = JSON.parse(raw || "{}");
    return new Set((parsed.labels || []).map((l) => (typeof l === "string" ? l : l.name)));
  } catch {
    return new Set();
  }
}
