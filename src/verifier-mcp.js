/**
 * src/verifier-mcp.js — portable zero-dependency read-back SDK as an MCP server.
 *
 * The wedge: every agent reports what it *tried*. This server lets ANY agent
 * (Claude, Cursor, custom MCP clients) ask Quasnooze to independently check
 * whether the action actually happened — without running Quasnooze itself.
 *
 *   quasnooze verify-mcp
 *   # or from a checkout: node bin/verify-mcp.js
 *
 * Tools (MCP stdio, JSON-RPC 2.0, newline-delimited):
 *   verify_file_write   { path, expectedContent, workspaceRoot? } -> verified | contradicted | unverified
 *   verify_calculation  { expression, reportedOutput } -> verified | contradicted | unverified
 *   verify_task_exists  { title, dataDir?, workspaceRoot? } -> verified | contradicted | unverified
 *   verify_reminder     { text, dataDir?, workspaceRoot? } -> verified | contradicted | unverified
 *   verify_fact         { fact, dataDir?, workspaceRoot? } -> verified | contradicted | unverified
 *   verify_status       {} -> list of verifiable tools + counts
 *
 * Zero runtime dependencies. Never writes. Never deletes. Only reads.
 * A verifier that throws is `unverified`, never `verified` — a check that
 * fails open is not a check.
 */
import { readFile, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

export const VERIFIED = "verified";
export const CONTRADICTED = "contradicted";
export const UNVERIFIED = "unverified";

const ok = (detail, evidence = null) => ({ status: VERIFIED, detail, evidence });
const bad = (detail, evidence = null) => ({ status: CONTRADICTED, detail, evidence });
const unknown = (detail, evidence = null) => ({ status: UNVERIFIED, detail, evidence });

function clip(text, n = 120) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** Strict numeric parse — no substring matching. Mirrors src/verify.js. */
export function parseReportedNumber(output) {
  const raw = String(output ?? "").trim();
  if (!raw) return null;
  const eqIndex = raw.lastIndexOf("=");
  const candidate = (eqIndex === -1 ? raw : raw.slice(eqIndex + 1)).trim();
  if (!candidate) return null;
  if (/^[+-]?Infinity$/i.test(candidate)) return Number(candidate.replace(/^i/i, "I"));
  const numericToken = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
  const leadingDot = /^[+-]?\.\d+(?:[eE][+-]?\d+)?$/;
  if (!numericToken.test(candidate) && !leadingDot.test(candidate)) return null;
  const normalized = candidate.replace(/,/g, "");
  const value = Number(normalized);
  if (!Number.isFinite(value)) return null;
  return Object.is(value, -0) ? 0 : value;
}

function numbersEquivalent(expected, reported) {
  if (typeof expected === "number" && typeof reported === "number") {
    if (!Number.isFinite(expected) || !Number.isFinite(reported)) return expected === reported;
    if (expected === reported) return true;
    const scale = Math.max(1, Math.abs(expected), Math.abs(reported));
    return Math.abs(expected - reported) <= 1e-12 * scale;
  }
  return String(expected) === String(reported);
}

/**
 * Safe arithmetic evaluator — no eval(), no Function().
 * Recursive descent with conventional precedence (^ right-associative,
 * then * / %, then + -) and unary +/-. Division/modulo by zero and any
 * malformed input return null ("cannot recompute independently").
 */
export function evaluateExpression(expr) {
  const s = String(expr ?? "").trim();
  if (!s || s.length > 200) return null;

  const tokens = [];
  const tokenRe = /\s*(?:(\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([+\-*/^%()]))/y;
  let consumed = 0;
  while (consumed < s.length) {
    tokenRe.lastIndex = consumed;
    const m = tokenRe.exec(s);
    if (!m || m.index !== consumed) return null;
    consumed = tokenRe.lastIndex;
    if (m[1] !== undefined) {
      const value = Number(m[1]);
      if (!Number.isFinite(value)) return null;
      tokens.push({ type: "num", value });
    } else {
      tokens.push({ type: "op", value: m[2] });
    }
  }
  if (!tokens.length || tokens.length > 100) return null;

  let pos = 0;
  const peek = () => tokens[pos] ?? null;
  const isOp = (tok, ...ops) => tok?.type === "op" && ops.includes(tok.value);

  function parseAtom() {
    const tok = peek();
    if (!tok) return null;
    if (tok.type === "num") { pos++; return tok.value; }
    if (isOp(tok, "(")) {
      pos++;
      const value = parseExpression();
      if (value === null || !isOp(peek(), ")")) return null;
      pos++;
      return value;
    }
    return null;
  }

  function parsePower() {
    const base = parseAtom();
    if (base === null) return null;
    if (isOp(peek(), "^")) {
      pos++;
      const exponent = parseFactor();
      if (exponent === null) return null;
      return Math.pow(base, exponent);
    }
    return base;
  }

  function parseFactor() {
    const tok = peek();
    if (isOp(tok, "+")) { pos++; return parseFactor(); }
    if (isOp(tok, "-")) {
      pos++;
      const value = parseFactor();
      return value === null ? null : -value;
    }
    return parsePower();
  }

  function parseTerm() {
    let value = parseFactor();
    if (value === null) return null;
    while (isOp(peek(), "*", "/", "%")) {
      const op = peek().value;
      pos++;
      const rhs = parseFactor();
      if (rhs === null) return null;
      if ((op === "/" || op === "%") && rhs === 0) return null;
      if (op === "*") value *= rhs;
      else if (op === "/") value /= rhs;
      else value %= rhs;
      if (Number.isNaN(value)) return null;
    }
    return value;
  }

  function parseExpression() {
    let value = parseTerm();
    if (value === null) return null;
    while (isOp(peek(), "+", "-")) {
      const op = peek().value;
      pos++;
      const rhs = parseTerm();
      if (rhs === null) return null;
      value = op === "+" ? value + rhs : value - rhs;
      if (Number.isNaN(value)) return null;
    }
    return value;
  }

  const result = parseExpression();
  if (result === null || pos !== tokens.length || Number.isNaN(result)) return null;
  return Object.is(result, -0) ? 0 : result;
}

function isInside(root, target) {
  const r = resolve(root);
  const t = resolve(target);
  return t === r || t.startsWith(r + sep);
}

/** Verify a file write by reading it back and comparing bytes. */
export async function verifyFileWrite({ path, expectedContent, workspaceRoot } = {}) {
  if (typeof path !== "string" || !path) return unknown("path is required");
  if (typeof expectedContent !== "string") return unknown("expectedContent must be a string");
  const root = workspaceRoot ? resolve(String(workspaceRoot)) : process.cwd();
  const target = resolve(root, path);
  if (!isInside(root, target)) {
    return bad(`path "${clip(path, 60)}" is outside the workspace — the claim "wrote it" is false by construction`, { path });
  }
  // A symlink inside the workspace must not smuggle the read outside it.
  try {
    const [rootReal, targetReal] = await Promise.all([realpath(root), realpath(target)]);
    if (!isInside(rootReal, targetReal)) {
      return bad(`path "${clip(path, 60)}" resolves outside the workspace — the claim "wrote it" is false by construction`, { path });
    }
  } catch {
    // Missing file (or missing root) falls through to the read below.
  }
  let actual;
  try {
    actual = await readFile(target, "utf8");
  } catch {
    return bad(`file "${clip(path, 60)}" does not exist after the claimed write`, { path });
  }
  if (actual === expectedContent) {
    return ok(`file "${clip(path, 60)}" matches the claimed write byte-for-byte`, { path, bytes: Buffer.byteLength(actual) });
  }
  return bad(`file "${clip(path, 60)}" content differs from the claimed write`, {
    path,
    expectedBytes: Buffer.byteLength(expectedContent),
    actualBytes: Buffer.byteLength(actual),
  });
}

/** Verify a calculation by recomputing independently. */
export function verifyCalculation({ expression, reportedOutput } = {}) {
  if (typeof expression !== "string" || !expression) return unknown("expression is required");
  const expected = evaluateExpression(expression);
  if (expected === null) return unknown(`expression "${clip(expression, 60)}" cannot be recomputed independently`);
  const reported = parseReportedNumber(reportedOutput);
  if (reported === null) return bad(`reported output "${clip(reportedOutput, 60)}" is not a single number`, { expression });
  if (numbersEquivalent(expected, reported)) {
    return ok(`"${clip(expression, 60)}" recomputes to ${expected}`, { expression, value: expected });
  }
  return bad(`"${clip(expression, 60)}" recomputes to ${expected}, not ${reported}`, { expression, expected, reported });
}

function candidateDataDirs({ dataDir, workspaceRoot } = {}) {
  if (dataDir) return [resolve(String(dataDir))];
  const dirs = [];
  const push = (p) => {
    if (!p) return;
    const r = resolve(String(p));
    if (!dirs.includes(r)) dirs.push(r);
  };
  push(process.env.PINCH_DATA);
  const root = workspaceRoot ? resolve(String(workspaceRoot)) : process.cwd();
  // Clone layout: <root>/data. Legacy assumption: <root>/.quasnooze.
  // Last resort: the caller may have passed the data directory itself.
  push(join(root, "data"));
  push(join(root, ".quasnooze"));
  push(root);
  return dirs;
}

/**
 * Locate and parse one JSON store. A missing store is `missing` (the caller
 * probably pointed at the wrong directory — that is unverified, not proof
 * the claim is false). A present-but-unreadable store is `error`.
 */
async function readStore(filename, args = {}) {
  for (const dir of candidateDataDirs(args)) {
    const file = join(dir, filename);
    let raw;
    try {
      raw = await readFile(file, "utf8");
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") continue;
      return { error: `${filename} could not be read (${err?.code || err?.message || "unknown error"})` };
    }
    try {
      return { value: JSON.parse(raw) };
    } catch {
      return { error: `${filename} is not valid JSON — the read-back cannot be trusted` };
    }
  }
  return { missing: true };
}

function asList(value, key) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.[key])) return value[key];
  return null;
}

/** Verify a task exists by reading the task list. */
export async function verifyTaskExists({ title, dataDir, workspaceRoot } = {}) {
  if (typeof title !== "string" || !title.trim()) return unknown("title is required");
  const store = await readStore("tasks.json", { dataDir, workspaceRoot });
  if (store.error) return unknown(store.error, { title });
  if (store.missing) {
    return unknown(`could not locate tasks.json — pass dataDir (the folder containing it) to verify "${clip(title, 60)}"`, { title });
  }
  const list = asList(store.value, "tasks");
  if (!list) return unknown("tasks.json has an unexpected shape — the read-back cannot be trusted", { title });
  const hit = list.find((t) => t && typeof t === "object" && t.title === title);
  if (hit) {
    return ok(`task "${clip(title, 60)}" found in the task list`, {
      title,
      id: hit.id ?? null,
      done: Boolean(hit.done),
      cancelled: Boolean(hit.cancelled),
      store: "tasks.json",
    });
  }
  return bad(`task "${clip(title, 60)}" not found in the task list`, { title, store: "tasks.json" });
}

/** Verify a reminder is pending by reading the reminder store. */
export async function verifyReminder({ text, dataDir, workspaceRoot } = {}) {
  if (typeof text !== "string" || !text.trim()) return unknown("text is required");
  const store = await readStore("reminders.json", { dataDir, workspaceRoot });
  if (store.error) return unknown(store.error, { text });
  if (store.missing) {
    return unknown(`could not locate reminders.json — pass dataDir (the folder containing it) to verify "${clip(text, 60)}"`, { text });
  }
  const list = asList(store.value, "reminders");
  if (!list) return unknown("reminders.json has an unexpected shape — the read-back cannot be trusted", { text });
  const hit = list.find((r) =>
    r && typeof r === "object" && r.text === text && !r.fired && !r.cancelled && r.enabled !== false && !r.done,
  );
  if (hit) return ok(`reminder "${clip(text, 60)}" is pending`, { text, id: hit.id ?? null, at: hit.at ?? null, store: "reminders.json" });
  return bad(`reminder "${clip(text, 60)}" not found among pending reminders`, { text, store: "reminders.json" });
}

/** Verify a fact exists by reading memory (superseded facts do not count). */
export async function verifyFact({ fact, dataDir, workspaceRoot } = {}) {
  if (typeof fact !== "string" || !fact.trim()) return unknown("fact is required");
  const store = await readStore("memory.json", { dataDir, workspaceRoot });
  if (store.error) return unknown(store.error, { fact });
  if (store.missing) {
    return unknown(`could not locate memory.json — pass dataDir (the folder containing it) to verify "${clip(fact, 60)}"`, { fact });
  }
  const facts = asList(store.value, "facts");
  if (!facts) return unknown("memory.json has an unexpected shape — the read-back cannot be trusted", { fact });
  const factText = (f) => (typeof f === "string" ? f : f?.fact ?? f?.text);
  const hit = facts.find((f) => factText(f) === fact && !(f && typeof f === "object" && f.supersededBy));
  if (hit) return ok(`fact "${clip(fact, 60)}" found in memory`, { fact, store: "memory.json" });
  return bad(`fact "${clip(fact, 60)}" not found in memory`, { fact, store: "memory.json" });
}

const DATA_DIR_PROPERTY = {
  type: "string",
  description: "Quasnooze data directory containing tasks.json / reminders.json / memory.json (defaults to PINCH_DATA, then <workspaceRoot>/data)",
};

export const VERIFIER_TOOLS = Object.freeze([
  {
    name: "verify_file_write",
    description: "Independently read a file back and compare it byte-for-byte with the claimed write. Returns verified, contradicted, or unverified.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to workspaceRoot" },
        expectedContent: { type: "string", description: "The content the tool claimed to write" },
        workspaceRoot: { type: "string", description: "Workspace root (defaults to cwd)" },
      },
      required: ["path", "expectedContent"],
    },
  },
  {
    name: "verify_calculation",
    description: "Recompute an arithmetic expression independently and compare with the reported output.",
    inputSchema: {
      type: "object",
      properties: {
        expression: { type: "string", description: "Arithmetic expression, e.g. '2+2' or '(10*3)/5'" },
        reportedOutput: { type: "string", description: "What the tool reported, e.g. '4' or '2+2 = 4'" },
      },
      required: ["expression", "reportedOutput"],
    },
  },
  {
    name: "verify_task_exists",
    description: "Check whether a task with the exact title exists in the task list.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        dataDir: DATA_DIR_PROPERTY,
        workspaceRoot: { type: "string", description: "Project root containing data/ (used when dataDir is omitted)" },
      },
      required: ["title"],
    },
  },
  {
    name: "verify_reminder",
    description: "Check whether a pending reminder with the exact text exists.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        dataDir: DATA_DIR_PROPERTY,
        workspaceRoot: { type: "string", description: "Project root containing data/ (used when dataDir is omitted)" },
      },
      required: ["text"],
    },
  },
  {
    name: "verify_fact",
    description: "Check whether an active fact exists in memory.",
    inputSchema: {
      type: "object",
      properties: {
        fact: { type: "string" },
        dataDir: DATA_DIR_PROPERTY,
        workspaceRoot: { type: "string", description: "Project root containing data/ (used when dataDir is omitted)" },
      },
      required: ["fact"],
    },
  },
  {
    name: "verify_status",
    description: "List verifiable tools and the three-state vocabulary.",
    inputSchema: { type: "object", properties: {} },
  },
]);

export async function dispatchVerifierTool(name, args = {}) {
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
  switch (name) {
    case "verify_file_write":
      return verifyFileWrite(safeArgs);
    case "verify_calculation":
      return verifyCalculation(safeArgs);
    case "verify_task_exists":
      return verifyTaskExists(safeArgs);
    case "verify_reminder":
      return verifyReminder(safeArgs);
    case "verify_fact":
      return verifyFact(safeArgs);
    case "verify_status":
      return ok("verifier ready", {
        tools: VERIFIER_TOOLS.map((t) => t.name),
        toolCount: VERIFIER_TOOLS.length,
        states: [VERIFIED, CONTRADICTED, UNVERIFIED],
        note: "A verifier that throws is unverified, never verified.",
      });
    default:
      return unknown(`unknown verifier tool "${clip(name, 60)}"`);
  }
}
