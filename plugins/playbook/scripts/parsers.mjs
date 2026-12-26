// Deterministic parsers for CRAP, mutation, and git diff output. No agent reads raw reports.

export function crapScore(complexity, coverage) {
  return complexity * complexity * (1 - coverage) ** 3 + complexity;
}

export function normalizePath(path, root = "") {
  let p = String(path).replaceAll("\\", "/");
  const r = String(root).replaceAll("\\", "/").replace(/\/+$/, "");
  if (r && p.toLowerCase().startsWith(`${r.toLowerCase()}/`)) p = p.slice(r.length + 1);
  return p.replace(/^\.\//, "");
}

function extractJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    // The tool may print other lines before the JSON document.
  }
  const lastBrace = text.lastIndexOf("}");
  let from = text.indexOf("{");
  while (from !== -1 && from < lastBrace) {
    try {
      return JSON.parse(text.slice(from, lastBrace + 1));
    } catch {
      from = text.indexOf("\n{", from + 1);
      if (from !== -1) from += 1;
    }
  }
  throw new Error("No JSON document found in report");
}

// Stryker (JS and .NET) mutation-testing-elements JSON.
export function parseStrykerJson(text, root = "") {
  const doc = extractJson(text);
  const mutants = [];
  for (const [file, data] of Object.entries(doc.files ?? {})) {
    for (const m of data.mutants ?? []) {
      mutants.push({
        file: normalizePath(file, root),
        line: m.location.start.line,
        endLine: m.location.end.line,
        mutator: m.mutatorName,
        status: m.status,
      });
    }
  }
  return mutants;
}

const DETECTED = new Set(["Killed", "Timeout"]);
const UNDETECTED = new Set(["Survived", "NoCoverage"]);

export function isDetected(status) {
  return DETECTED.has(status);
}

export function isUndetected(status) {
  return UNDETECTED.has(status);
}

// Percent of valid mutants that tests detect. Returns null when there are no valid mutants.
export function mutationScore(mutants) {
  const detected = mutants.filter((m) => isDetected(m.status)).length;
  const undetected = mutants.filter((m) => isUndetected(m.status)).length;
  const total = detected + undetected;
  return total === 0 ? null : (detected / total) * 100;
}

function attr(tag, name) {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match ? match[1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") : undefined;
}

// Cobertura XML with per-method complexity (coverlet output). CRAP is computed here.
export function parseCobertura(text, root = "") {
  const methods = [];
  let file = "";
  let current = null;
  const finish = () => {
    if (!current) return;
    const { lines } = current;
    if (lines.length > 0) {
      const covered = lines.filter((l) => l.hits > 0).length;
      const coverage = covered / lines.length;
      const complexity = current.complexity;
      methods.push({
        file,
        symbol: current.symbol,
        startLine: Math.min(...lines.map((l) => l.number)),
        endLine: Math.max(...lines.map((l) => l.number)),
        complexity,
        coverage,
        crap: crapScore(complexity, coverage),
      });
    }
    current = null;
  };
  for (const match of text.matchAll(/<(\/?)(class|method|line)\b([^>]*?)(\/?)>/g)) {
    const [, closing, tag, body, selfClose] = match;
    if (tag === "class" && !closing) {
      finish();
      file = normalizePath(attr(body, "filename") ?? "", root);
    } else if (tag === "class") {
      finish();
    } else if (tag === "method" && !closing) {
      finish();
      current = {
        symbol: `${attr(body, "name")}${attr(body, "signature") ?? ""}`,
        complexity: Number(attr(body, "complexity") ?? 1),
        lines: [],
      };
      if (selfClose) finish();
    } else if (tag === "method") {
      finish();
    } else if (tag === "line" && current) {
      current.lines.push({ number: Number(attr(body, "number")), hits: Number(attr(body, "hits")) });
    }
  }
  finish();
  return methods;
}

// crap4js `--format json` output.
export function parseCrap4jsJson(text, root = "") {
  const doc = extractJson(text);
  return (doc.functions ?? []).map((f) => ({
    file: normalizePath(f.file, root),
    symbol: f.name,
    startLine: f.startLine,
    endLine: f.endLine,
    complexity: f.cc,
    coverage: f.coverage?.percentage ?? null,
    crap: typeof f.crap === "number" ? f.crap : null,
  }));
}

export const CRAP_PARSERS = { cobertura: parseCobertura, "crap4js-json": parseCrap4jsJson };
export const MUTATION_PARSERS = { "stryker-json": parseStrykerJson };

// Coverage parsers return [{ file, lines: Map<line, hits> }]. Only executable lines appear.
export function parseLcov(text, root = "") {
  const files = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = { file: normalizePath(line.slice(3), root), lines: new Map() };
    } else if (line.startsWith("DA:") && current) {
      const [number, hits] = line.slice(3).split(",").map(Number);
      current.lines.set(number, Math.max(hits, current.lines.get(number) ?? 0));
    } else if (line === "end_of_record" && current) {
      files.push(current);
      current = null;
    }
  }
  return files;
}

// Cobertura XML. Method and class line lists repeat lines, so lines merge by number.
export function parseCoberturaLines(text, root = "") {
  const byFile = new Map();
  let lines = null;
  for (const match of text.matchAll(/<(\/?)(class|line)\b([^>]*?)(\/?)>/g)) {
    const [, closing, tag, body] = match;
    if (tag === "class" && !closing) {
      const file = normalizePath(attr(body, "filename") ?? "", root);
      if (!byFile.has(file)) byFile.set(file, new Map());
      lines = byFile.get(file);
    } else if (tag === "line" && lines) {
      const number = Number(attr(body, "number"));
      lines.set(number, Math.max(Number(attr(body, "hits") ?? 0), lines.get(number) ?? 0));
    }
  }
  return [...byFile].map(([file, map]) => ({ file, lines: map }));
}

export const COVERAGE_PARSERS = { lcov: parseLcov, "cobertura-lines": parseCoberturaLines };

function parseJsonDocument(text, open, close) {
  try {
    return JSON.parse(text);
  } catch {
    const from = text.indexOf(open);
    const to = text.lastIndexOf(close);
    if (from === -1 || to < from) throw new Error("No JSON document found in report");
    return JSON.parse(text.slice(from, to + 1));
  }
}

// Issue parsers return [{ file, line, endLine, rule, severity, message }]. Severity is error, warning, or note.
export function parseEslintJson(text, root = "") {
  const issues = [];
  for (const entry of parseJsonDocument(text, "[", "]")) {
    for (const m of entry.messages ?? []) {
      issues.push({
        file: normalizePath(entry.filePath, root),
        line: m.line ?? 1,
        endLine: m.endLine ?? m.line ?? 1,
        rule: m.ruleId ?? (m.fatal ? "parse-error" : "eslint"),
        severity: m.severity === 2 || m.fatal ? "error" : "warning",
        message: m.message,
      });
    }
  }
  return issues;
}

function sarifPath(uri, root) {
  let path = String(uri);
  if (path.startsWith("file:")) path = decodeURIComponent(path.replace(/^file:\/{2,3}(?=[A-Za-z]:|\/)/, ""));
  return normalizePath(path, root);
}

// SARIF 2.1 from Roslyn (`ErrorLog`) or any other analyser.
export function parseSarif(text, root = "") {
  const issues = [];
  for (const run of parseJsonDocument(text, "{", "}").runs ?? []) {
    for (const r of run.results ?? []) {
      const physical = r.locations?.[0]?.physicalLocation;
      if (!physical?.artifactLocation?.uri) continue;
      const level = r.level ?? "warning";
      issues.push({
        file: sarifPath(physical.artifactLocation.uri, root),
        line: physical.region?.startLine ?? 1,
        endLine: physical.region?.endLine ?? physical.region?.startLine ?? 1,
        rule: r.ruleId ?? "unknown",
        severity: level === "error" ? "error" : level === "note" || level === "none" ? "note" : "warning",
        message: r.message?.text ?? "",
      });
    }
  }
  return issues;
}

export const ISSUES_PARSERS = { "eslint-json": parseEslintJson, sarif: parseSarif };

// jscpd JSON. Returns { clones: [{ lines, first, second }], sources: Map<file, lineCount> }.
export function parseJscpdJson(text, root = "") {
  const doc = parseJsonDocument(text, "{", "}");
  const clones = (doc.duplicates ?? []).map((d) => ({
    lines: d.lines,
    first: { file: normalizePath(d.firstFile.name, root), start: d.firstFile.start, end: d.firstFile.end },
    second: { file: normalizePath(d.secondFile.name, root), start: d.secondFile.start, end: d.secondFile.end },
  }));
  const sources = new Map();
  for (const format of Object.values(doc.statistics?.formats ?? {})) {
    for (const [file, data] of Object.entries(format.sources ?? {})) {
      sources.set(normalizePath(file, root), data.lines);
    }
  }
  return { clones, sources };
}

export const DUPLICATION_PARSERS = { "jscpd-json": parseJscpdJson };

const KNIP_LIST_KINDS = [
  ["exports", "export"],
  ["types", "type"],
  ["duplicates", "duplicate"],
  ["dependencies", "dependency"],
];

const KNIP_GROUPED_KINDS = [
  ["enumMembers", "enumMember"],
  ["namespaceMembers", "namespaceMember"],
];

function collectKnipGrouped(items, file, kind, value) {
  if (Array.isArray(value)) {
    for (const entry of value) {
      items.push({ file, line: entry.line ?? 1, kind, symbol: entry.name ?? String(entry) });
    }
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [parent, members] of Object.entries(value)) {
    for (const member of members ?? []) {
      const name = typeof member === "string" ? member : member.name;
      items.push({ file, line: member?.line ?? 1, kind, symbol: `${parent}.${name}` });
    }
  }
}

// Knip `--reporter json` output (supports both v5 and v6 report shapes).
export function parseKnipJson(text, root = "") {
  const doc = parseJsonDocument(text, "{", "}");
  const items = [];
  const seenFiles = new Set();
  for (const rawFile of doc.files ?? []) {
    const file = normalizePath(typeof rawFile === "string" ? rawFile : rawFile.name, root);
    seenFiles.add(file);
    items.push({ file, line: 1, kind: "file", symbol: file });
  }
  for (const issue of doc.issues ?? []) {
    const file = normalizePath(issue.file, root);
    for (const f of issue.files ?? []) {
      const deadFile = normalizePath(typeof f === "string" ? f : f.name ?? file, root);
      if (!seenFiles.has(deadFile)) {
        seenFiles.add(deadFile);
        items.push({ file: deadFile, line: 1, kind: "file", symbol: deadFile });
      }
    }
    for (const [field, kind] of KNIP_LIST_KINDS) {
      for (const entry of issue[field] ?? []) {
        const symbol = Array.isArray(entry) ? entry.map((e) => e.name).join(",") : entry.name ?? String(entry);
        const line = Array.isArray(entry) ? entry[0]?.line ?? 1 : entry.line ?? 1;
        items.push({ file, line, kind, symbol });
      }
    }
    for (const [field, kind] of KNIP_GROUPED_KINDS) {
      collectKnipGrouped(items, file, kind, issue[field]);
    }
  }
  return items;
}

export const DEAD_CODE_PARSERS = { "knip-json": parseKnipJson };

// Returns Map<file, Array<[start, end]>> of added or changed lines from `git diff -U0` output.
export function parseUnifiedDiff(diff, root = "") {
  const changed = new Map();
  let file = null;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      file = target === "/dev/null" ? null : normalizePath(target.replace(/^b\//, ""), root);
    } else if (file && line.startsWith("@@")) {
      const hunk = /\+(\d+)(?:,(\d+))?/.exec(line);
      if (!hunk) continue;
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count === 0) continue;
      if (!changed.has(file)) changed.set(file, []);
      changed.get(file).push([start, start + count - 1]);
    }
  }
  return changed;
}

export function overlaps(ranges, start, end) {
  return ranges.some(([s, e]) => s <= end && start <= e);
}
