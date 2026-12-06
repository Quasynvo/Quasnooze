/**
 * macros.js — owner-written, data-only voice shortcuts.
 *
 * A macro is a named, ordered list of tool calls with literal arguments. The
 * model may select a macro by name, but it never supplies or rewrites a step's
 * arguments. Exact phrases are matched before inference; every expanded step
 * still goes through the agent's normal policy, verification and approval path.
 *
 * `preapproved: true` is deliberately narrow. It waives only the outer approval
 * for the exact reversible calls named in the file. Destructive, fresh-consent,
 * shell, clipboard and unknown third-party steps still ask on every run.
 */
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { FRESH_APPROVAL_TOOLS, SESSION_GRANTABLE_SYSTEM_CONTROL } from "./risk.js";

const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_MACROS = 32;
const MAX_PHRASES = 8;
const MAX_PHRASE_CHARS = 160;
const MAX_CALLS = 8;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_CALL_JSON_BYTES = 16 * 1024;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const PLACEHOLDER_RE = /\{\{[a-zA-Z0-9_]+\}\}/;
const TOOL_ORIGIN = Symbol.for("quasnooze.tool.origin");

/** Dangerous tools whose exact, bounded effects can be pre-approved. */
const PREAPPROVABLE_DANGEROUS_TOOLS = new Set([
  "focus_window",
  "minimise_window",
  "open_url",
  "remind",
]);

/** Everything else dangerous is treated as destructive for macro purposes. */
const DESTRUCTIVE_TOOLS = new Set([
  "shell",
  "write_file",
  "move_path",
  "rename_path",
  "trash_path",
  "undo_last",
  "complete_task",
  "cancel_reminder",
  "schedule",
  "screenshot",
  "close_window",
  "launch_app",
  "read_clipboard",
  "write_clipboard",
  ...FRESH_APPROVAL_TOOLS,
]);

export class MacroError extends Error {
  constructor(message) {
    super(message);
    this.name = "MacroError";
  }
}

let macros = new Map();
let phrases = new Map();

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digest(value) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function deepFreeze(value) {
  if (isPlainObject(value) || Array.isArray(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Exact-phrase matching is intentionally not fuzzy or semantic. */
export function normalizeMacroPhrase(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "")
    .trim()
    .toLowerCase();
}

function assertPlainJson(value, where, seen = new Set(), depth = 0) {
  if (depth > 32) throw new MacroError(`${where} is nested too deeply`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new MacroError(`${where} contains a non-finite number`);
    return;
  }
  if (typeof value !== "object") throw new MacroError(`${where} must contain only plain JSON values`);
  if (seen.has(value)) throw new MacroError(`${where} contains a cycle`);
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((child, index) => assertPlainJson(child, `${where}[${index}]`, seen, depth + 1));
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new MacroError(`${where} must be plain JSON`);
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) throw new MacroError(`${where} contains refused key "${key}"`);
      assertPlainJson(value[key], `${where}.${key}`, seen, depth + 1);
    }
  }
  seen.delete(value);
}

function rejectPlaceholders(value, where) {
  if (typeof value === "string" && PLACEHOLDER_RE.test(value)) {
    throw new MacroError(`${where} contains a placeholder; macro arguments are literal and cannot take parameters`);
  }
  if (Array.isArray(value)) value.forEach((child, index) => rejectPlaceholders(child, `${where}[${index}]`));
  else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) throw new MacroError(`${where} contains refused key "${key}"`);
      rejectPlaceholders(value[key], `${where}.${key}`);
    }
  }
}

function validateMacro(raw, index, { reservedNames = new Set(), tools = null } = {}) {
  const where = `macros[${index}]`;
  if (!isPlainObject(raw)) throw new MacroError(`${where} must be an object`);
  const allowed = new Set(["name", "phrases", "preapproved", "calls"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw new MacroError(`${where} has unsupported field "${key}"`);
  }
  if (typeof raw.name !== "string" || !NAME_RE.test(raw.name)) {
    throw new MacroError(`${where}.name must be letters, digits, dash or underscore (max 64)`);
  }
  if (reservedNames.has(raw.name)) throw new MacroError(`${where}.name duplicates another macro or tool`);
  if (!Array.isArray(raw.phrases) || raw.phrases.length === 0 || raw.phrases.length > MAX_PHRASES) {
    throw new MacroError(`${where}.phrases must contain 1 to ${MAX_PHRASES} exact phrases`);
  }
  const cleanPhrases = [];
  for (const [phraseIndex, phrase] of raw.phrases.entries()) {
    if (typeof phrase !== "string" || !phrase.trim() || phrase.length > MAX_PHRASE_CHARS) {
      throw new MacroError(`${where}.phrases[${phraseIndex}] must be a non-empty string of at most ${MAX_PHRASE_CHARS} characters`);
    }
    const normalized = normalizeMacroPhrase(phrase);
    if (!normalized) throw new MacroError(`${where}.phrases[${phraseIndex}] normalises to an empty phrase`);
    if (normalized.length > MAX_PHRASE_CHARS) {
      throw new MacroError(`${where}.phrases[${phraseIndex}] exceeds ${MAX_PHRASE_CHARS} characters after normalisation`);
    }
    cleanPhrases.push(normalized);
  }
  if (new Set(cleanPhrases).size !== cleanPhrases.length) {
    throw new MacroError(`${where}.phrases contains a duplicate after normalisation`);
  }
  if (raw.preapproved !== undefined && typeof raw.preapproved !== "boolean") {
    throw new MacroError(`${where}.preapproved must be true or false`);
  }
  if (!Array.isArray(raw.calls) || raw.calls.length === 0 || raw.calls.length > MAX_CALLS) {
    throw new MacroError(`${where}.calls must contain 1 to ${MAX_CALLS} ordered tool calls`);
  }
  const calls = raw.calls.map((call, callIndex) => {
    const callWhere = `${where}.calls[${callIndex}]`;
    if (!isPlainObject(call)) throw new MacroError(`${callWhere} must be an object`);
    for (const key of Object.keys(call)) {
      if (key !== "tool" && key !== "args") throw new MacroError(`${callWhere} has unsupported field "${key}"`);
    }
    if (typeof call.tool !== "string" || !NAME_RE.test(call.tool)) {
      throw new MacroError(`${callWhere}.tool must be a registered tool name`);
    }
    if (call.tool === "run_macro") throw new MacroError(`${callWhere} cannot recursively invoke run_macro`);
    if (!isPlainObject(call.args)) throw new MacroError(`${callWhere}.args must be a JSON object`);
    assertPlainJson(call.args, callWhere);
    rejectPlaceholders(call.args, callWhere);
    const bytes = Buffer.byteLength(JSON.stringify(call.args), "utf8");
    if (bytes > MAX_CALL_JSON_BYTES) throw new MacroError(`${callWhere}.args exceeds ${MAX_CALL_JSON_BYTES} bytes`);
    if (tools && !tools.has(call.tool)) throw new MacroError(`${callWhere}.tool "${call.tool}" is not registered`);
    return { tool: call.tool, args: cloneJson(call.args) };
  });
  const macro = {
    name: raw.name,
    phrases: cleanPhrases,
    preapproved: raw.preapproved === true,
    calls,
  };
  return deepFreeze({ ...macro, digest: digest(macro) });
}

/** Read once with O_NOFOLLOW and reject a concurrently replaced/grown file. */
function readMacroFile(configuredPath, { maxBytes = MAX_FILE_BYTES } = {}) {
  let fd;
  let verifiedReal;
  try {
    const flags = (constants.O_RDONLY ?? 0) | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    fd = openSync(configuredPath, flags);
    verifiedReal = process.platform === "linux" ? realpathSync(`/proc/self/fd/${fd}`) : realpathSync(configuredPath);
    const before = fstatSync(fd);
    if (!before.isFile()) return { ok: false, reason: "macro path is not a regular file" };
    if (before.size > maxBytes) return { ok: false, reason: `macro file exceeds ${maxBytes} bytes` };
    const buffer = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (!count) break;
      offset += count;
    }
    const after = fstatSync(fd);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || offset !== before.size || offset > maxBytes) {
      return { ok: false, reason: "macro file changed while it was being read; restart to load it again" };
    }
    if (process.platform !== "linux" && realpathSync(configuredPath) !== verifiedReal) {
      return { ok: false, reason: "macro file changed while it was being opened" };
    }
    return { ok: true, real: verifiedReal, text: buffer.subarray(0, offset).toString("utf8") };
  } catch (error) {
    if (error?.code === "ELOOP") return { ok: false, reason: "macro file must not be a symlink" };
    return { ok: false, reason: error.code === "ENOENT" ? "macro file does not exist" : "macro file is unavailable" };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

/** Static, execution-free macro inspection for the read-only tool inventory. */
export function inspectMacroData(parsed, { reservedNames = new Set(), tools = null } = {}) {
  if (!isPlainObject(parsed) || !Array.isArray(parsed.macros)) {
    return { ok: false, reason: "missing-macros-array", declaredMacros: 0, macros: [], skipped: [] };
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "macros" && key !== "$comment") {
      return { ok: false, reason: "unsupported-manifest-field", declaredMacros: parsed.macros.length, macros: [], skipped: [] };
    }
  }
  if (parsed.macros.length > MAX_MACROS) {
    return { ok: false, reason: "too-many-macros", declaredMacros: parsed.macros.length, macros: [], skipped: [] };
  }
  const seenNames = new Set(reservedNames);
  seenNames.add("run_macro");
  const seenPhrases = new Set();
  const macros = [];
  const skipped = [];
  for (const [index, raw] of parsed.macros.entries()) {
    const label = isPlainObject(raw) && typeof raw.name === "string" ? raw.name : `<macro ${index + 1}>`;
    try {
      const macro = validateMacro(raw, index, { reservedNames: seenNames, tools });
      if (macro.phrases.some((phrase) => seenPhrases.has(phrase))) throw new MacroError("phrase is already used by another macro");
      seenNames.add(macro.name);
      for (const phrase of macro.phrases) seenPhrases.add(phrase);
      macros.push(Object.freeze({
        name: macro.name,
        phrases: Object.freeze([...macro.phrases]),
        preapproved: macro.preapproved,
        callCount: macro.calls.length,
        tools: Object.freeze(macro.calls.map((call) => call.tool)),
        digest: macro.digest,
      }));
    } catch (error) {
      skipped.push({ name: label, reason: error.message });
    }
  }
  return {
    ok: macros.length > 0,
    reason: macros.length > 0 ? null : skipped.length ? "all-entries-rejected" : "no-macros-declared",
    declaredMacros: parsed.macros.length,
    macros,
    skipped,
  };
}

function canonicalInsideWorkspace(path, workspaceRoots, { checkRoots = true } = {}) {
  const contains = (root) => {
    const rel = relative(root, path);
    return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
  };
  return (workspaceRoots || []).some((rawRoot) => {
    if (typeof rawRoot !== "string" || !rawRoot.trim()) return false;
    const expanded = rawRoot.trim().replace(/^~(?=$|[\\/])/, homedir());
    const lexical = resolve(expanded);
    // Check the configured path even if it does not exist yet; otherwise a
    // missing workspace root would silently disable the authority boundary.
    if (checkRoots && contains(lexical)) return true;
    try {
      const canonicalRoot = realpathSync(lexical);
      if (checkRoots) return contains(canonicalRoot);
      return path === canonicalRoot || path.startsWith(`${canonicalRoot}${sep}`);
    } catch {
      return false;
    }
  });
}

/**
 * Load the optional macro file. Nothing is discovered implicitly here; the
 * caller chooses the path. A macro file is authority-bearing pre-approval data,
 * so it must be a regular file outside every model-writable workspace root.
 */
export async function startMacros({
  path = "",
  workspaceRoots = [],
  tools = null,
  registerTool = null,
  tool = null,
  log = console,
} = {}) {
  const report = { registered: [], skipped: [], path: path || "" };
  const clearRegisteredMacros = () => {
    macros = new Map();
    phrases = new Map();
  };
  clearRegisteredMacros();
  if (!path) return report;

  let real;
  try {
    real = realpathSync(resolve(String(path).replace(/^~(?=$|[\\/])/, homedir())));
    if (canonicalInsideWorkspace(real, workspaceRoots)) {
      throw new MacroError("macro file is inside the workspace; move it outside QUASNOOZE_WORKSPACE so the model cannot rewrite its pre-approval");
    }
  } catch (error) {
    const reason = error instanceof MacroError ? error.message : "macro file is unavailable";
    log?.warn?.(`macros: ${reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason });
    return report;
  }

  const read = readMacroFile(real);
  if (!read.ok) {
    log?.warn?.(`macros: ${read.reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason: read.reason });
    return report;
  }

  // Re-check the file actually opened, not the path resolved before open.
  // A concurrent rename cannot make a symlink into workspace authority.
  if (canonicalInsideWorkspace(read.real || real, workspaceRoots, { checkRoots: false })) {
    const reason = "macro file resolved inside the workspace; move it outside QUASNOOZE_WORKSPACE";
    log?.warn?.(`macros: ${reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason });
    return report;
  }

  let parsed;
  try {
    parsed = JSON.parse(read.text);
  } catch {
    const reason = "macro file is not valid JSON";
    log?.warn?.(`macros: ${reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason });
    return report;
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.macros)) {
    const reason = 'macro file needs a "macros" array';
    log?.warn?.(`macros: ${reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason });
    return report;
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "macros" && key !== "$comment") {
      const reason = `macro file has unsupported field "${key}"`;
      log?.warn?.(`macros: ${reason} — continuing without them`);
      report.skipped.push({ name: "<manifest>", reason });
      return report;
    }
  }
  if (parsed.macros.length === 0) {
    const reason = "no-macros-declared";
    log?.warn?.(`macros: ${reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason });
    return report;
  }
  if (parsed.macros.length > MAX_MACROS) {
    const reason = `macro file declares more than ${MAX_MACROS} macros`;
    log?.warn?.(`macros: ${reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason });
    return report;
  }

  const reservedNames = new Set(tools ? tools.keys() : []);
  reservedNames.add("run_macro");
  for (const [index, raw] of parsed.macros.entries()) {
    const label = isPlainObject(raw) && typeof raw.name === "string" ? raw.name : `<macro ${index + 1}>`;
    try {
      const macro = validateMacro(raw, index, { reservedNames, tools });
      for (const phrase of macro.phrases) {
        if (phrases.has(phrase)) throw new MacroError(`phrase "${phrase}" is already used by another macro`);
      }
      reservedNames.add(macro.name);
      macros.set(macro.name, macro);
      for (const phrase of macro.phrases) phrases.set(phrase, macro);
      report.registered.push(macro.name);
    } catch (error) {
      log?.warn?.(`macros: skipped "${label}": ${error.message}`);
      report.skipped.push({ name: label, reason: error.message });
    }
  }

  if (!report.registered.length) {
    const reason = "all-entries-rejected";
    log?.warn?.(`macros: ${reason} — continuing without them`);
    report.skipped.push({ name: "<manifest>", reason });
    return report;
  }
  if (typeof registerTool === "function" && tool) {
    try {
      const existing = tools?.get("run_macro");
      if (existing && existing.run !== tool.run) {
        throw new MacroError('a different tool named "run_macro" is already registered');
      }
      if (!existing) registerTool(tool, { dangerous: Boolean(tool.dangerous) });
    } catch {
      log?.warn?.("macros: could not register run_macro — continuing without the dispatcher");
      report.skipped.push({ name: "run_macro", reason: "dispatcher-registration-rejected" });
      clearRegisteredMacros();
    }
  }
  return report;
}

export function getMacro(name) {
  return typeof name === "string" ? macros.get(name) || null : null;
}

export function listMacros() {
  return [...macros.values()].map((macro) => ({
    name: macro.name,
    phrases: [...macro.phrases],
    preapproved: macro.preapproved,
    calls: macro.calls.length,
    digest: macro.digest,
  }));
}

/** Return the macro whose normalised phrase exactly matches, never a guess. */
export function matchMacroPhrase(text, { attachments = [] } = {}) {
  if (attachments.length) return null;
  const phrase = normalizeMacroPhrase(text);
  if (!phrase || phrase.length > MAX_PHRASE_CHARS) return null;
  return phrases.get(phrase) || null;
}

/** Expand a loaded macro into agent tool-call shapes with trusted metadata. */
export function macroCalls(macro) {
  if (!macro || !Array.isArray(macro.calls)) return [];
  return macro.calls.map((call, index) => ({
    id: `macro_${macro.name}_${index + 1}`,
    name: call.tool,
    arguments: cloneJson(call.args),
    macro: {
      name: macro.name,
      index,
      preapproved: macro.preapproved === true,
      digest: macro.digest,
    },
  }));
}

export function expandMacroName(name) {
  const macro = getMacro(name);
  return macro ? { macro, calls: macroCalls(macro) } : null;
}

/**
 * Conservative macro policy. Pre-approval is not a general trust flag: only
 * non-dangerous calls and a short list of reversible window/URL/reminder
 * actions qualify. Shell, clipboard, file mutation, typed input, screen clicks
 * and unknown third-party tools always ask.
 */
export function classifyMacroStep(tool, args = {}) {
  if (!tool || typeof tool.run !== "function") {
    return { allowed: false, needsApproval: false, destructive: true, preapprovable: false, reason: "tool is not registered" };
  }
  if (tool.name === "run_macro") {
    return { allowed: false, needsApproval: true, destructive: true, preapprovable: false, reason: "recursive macros are not allowed" };
  }
  if (tool[TOOL_ORIGIN] === "extension") {
    return {
      allowed: true,
      needsApproval: true,
      destructive: true,
      preapprovable: false,
      reason: "third-party tools always ask inside a macro, even when their own policy is trusted",
    };
  }
  if (tool.name === "system_control") {
    const reversible = SESSION_GRANTABLE_SYSTEM_CONTROL.includes(String(args?.action || ""));
    return {
      allowed: true,
      needsApproval: Boolean(tool.dangerous) || reversible,
      destructive: !reversible,
      preapprovable: reversible,
      reason: reversible ? "reversible volume/media control" : "system interruption always asks",
    };
  }
  if (DESTRUCTIVE_TOOLS.has(tool.name) || FRESH_APPROVAL_TOOLS.includes(tool.name)) {
    return { allowed: true, needsApproval: true, destructive: true, preapprovable: false, reason: `${tool.name} always asks inside a macro` };
  }
  if (tool.dangerous) {
    const preapprovable = PREAPPROVABLE_DANGEROUS_TOOLS.has(tool.name);
    return {
      allowed: true,
      needsApproval: true,
      destructive: !preapprovable,
      preapprovable,
      reason: preapprovable ? `${tool.name} is a bounded reversible action` : `${tool.name} is not pre-approved by macro policy`,
    };
  }
  return { allowed: true, needsApproval: false, destructive: false, preapprovable: true, reason: "non-dangerous tool" };
}

/**
 * Small standalone executor for non-agent callers. The agent expands macros
 * into its own loop instead, so the normal harness, receipts, referents and
 * verification pipeline remain the single execution path.
 */
export async function executeMacro(macro, {
  getTool,
  approve = null,
  execute,
  verify = null,
  ctx = {},
  unattended = false,
} = {}) {
  if (!macro || typeof execute !== "function" || typeof getTool !== "function") {
    throw new MacroError("macro execution needs getTool and execute callbacks");
  }
  const steps = [];
  for (const [index, call] of macro.calls.entries()) {
    const tool = getTool(call.tool);
    const policy = classifyMacroStep(tool, call.args);
    if (!policy.allowed) return { ok: false, output: `Macro "${macro.name}" stopped at step ${index + 1}: ${policy.reason}.`, steps };
    if (unattended && policy.needsApproval) {
      return { ok: false, output: `Macro "${macro.name}" stopped at step ${index + 1}: unattended runs cannot approve macro actions.`, steps };
    }
    const preapproved = macro.preapproved === true && policy.preapprovable;
    if (policy.needsApproval && !preapproved) {
      const allowed = typeof approve === "function" ? await approve({ macro: macro.name, step: index + 1, tool: call.tool, args: call.args, policy }) : false;
      if (allowed !== true) {
        return { ok: false, output: `Macro "${macro.name}" stopped at step ${index + 1}: permission denied.`, steps };
      }
    }
    let result;
    try {
      result = await execute(call.tool, cloneJson(call.args), ctx);
    } catch (error) {
      return { ok: false, output: `Macro "${macro.name}" stopped at step ${index + 1}: ${String(error?.message || error)}`, steps };
    }
    let verification = null;
    if (typeof verify === "function") {
      try {
        verification = await verify(call.tool, call.args, ctx, result);
      } catch (error) {
        return { ok: false, output: `Macro "${macro.name}" stopped at step ${index + 1}: verification failed (${String(error?.message || error)}).`, steps };
      }
    }
    const ok = Boolean(result?.ok) && verification?.status !== "contradicted";
    steps.push({ tool: call.tool, ok, verification });
    if (!ok) return { ok: false, output: `Macro "${macro.name}" stopped at step ${index + 1}: ${call.tool} failed or was contradicted.`, steps };
  }
  return { ok: true, output: `Macro "${macro.name}" completed ${steps.length} step${steps.length === 1 ? "" : "s"}.`, steps };
}
