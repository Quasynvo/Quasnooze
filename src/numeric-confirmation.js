/**
 * numeric-confirmation.js — read back numeric interpretations, then correct them.
 *
 * Speech recognition can turn 15 into 50 or 4417 into 4471. No router can
 * recover the original digits, so successful remind/add_task/remember calls
 * show the exact numeric arguments they stored and keep a short-lived,
 * session-scoped invitation to correct them.
 *
 * The state is owner-local session metadata, never telemetry. A correction
 * re-enters the ordinary tool pipeline with the original record id, so it
 * updates that record instead of creating a duplicate reminder, task or fact.
 */
import { loadSession, saveSession } from "./store.js";

export const NUMERIC_CONFIRMATION_TOOLS = new Set(["remind", "add_task", "remember"]);
export const NUMERIC_CONFIRMATION_TTL_MS = 10 * 60 * 1000;

const FIELDS = Object.freeze({
  remind: Object.freeze({ text: 300, when: 300 }),
  add_task: Object.freeze({ title: 200 }),
  remember: Object.freeze({ fact: 500, tag: 100 }),
});

const FIELD_LABELS = Object.freeze({
  remind: Object.freeze({ text: "reminder text", when: "reminder time" }),
  add_task: Object.freeze({ title: "task title" }),
  remember: Object.freeze({ fact: "remembered fact", tag: "memory tag" }),
});

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function oneLine(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

/** The string arguments whose digits were interpreted by the tool. */
export function numericArguments(tool, args = {}) {
  if (!NUMERIC_CONFIRMATION_TOOLS.has(tool) || !isObject(args)) return [];
  const limits = FIELDS[tool];
  return Object.entries(limits)
    .filter(([field, max]) => typeof args[field] === "string" && /\d/.test(args[field].slice(0, max)))
    .map(([field, max]) => ({ field, value: oneLine(args[field].slice(0, max)) }));
}

/** A deterministic, single-line read-back. Null means the call was non-numeric. */
export function formatNumericReadback(tool, args = {}, { interactive = true } = {}) {
  const fields = numericArguments(tool, args);
  if (!fields.length) return null;
  const values = fields.map(({ field, value }) => `${field}=${JSON.stringify(value)}`).join(", ");
  return `Read-back: ${tool} ${values}${interactive ? " — say wrong to fix" : ""}.`;
}

function boundedArgs(tool, args = {}) {
  const clean = {};
  for (const [field, max] of Object.entries(FIELDS[tool] || {})) {
    if (typeof args[field] === "string") clean[field] = args[field].slice(0, max);
  }
  return clean;
}

function validState(state, now) {
  if (!isObject(state) || state.version !== 1 || !NUMERIC_CONFIRMATION_TOOLS.has(state.tool)) return false;
  if (typeof state.recordId !== "string" || !state.recordId || state.recordId.length > 200) return false;
  if (!Number.isFinite(Date.parse(state.expiresAt)) || Date.parse(state.expiresAt) <= now) return false;
  if (!Array.isArray(state.numericFields) || !state.numericFields.length) return false;
  const args = boundedArgs(state.tool, state.args);
  const fields = numericArguments(state.tool, args);
  return fields.length > 0 && fields.length === state.numericFields.length && fields.every(({ field }) => state.numericFields.includes(field));
}

function saveState(sessionId, mutate) {
  const session = loadSession(sessionId);
  mutate(session);
  saveSession(sessionId, session);
}

/**
 * Record a successful numeric call for this session. Returns the line to show.
 * A failure to persist the optional correction state must not turn a completed
 * tool call into a failure; the read-back is still useful without the shortcut.
 */
export function recordNumericConfirmation({ sessionId, tool, args, result, now = Date.now() }) {
  if (!sessionId || typeof sessionId !== "string" || !result?.ok || typeof result.recordId !== "string" || !result.recordId) return null;
  const fields = numericArguments(tool, args);
  if (!fields.length) return null;
  const state = {
    version: 1,
    tool,
    args: boundedArgs(tool, args),
    recordId: result.recordId.slice(0, 200),
    numericFields: fields.map(({ field }) => field),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + NUMERIC_CONFIRMATION_TTL_MS).toISOString(),
  };
  try {
    saveState(sessionId, (session) => {
      session.numericConfirmation = state;
      delete session.numericCorrection;
    });
    return formatNumericReadback(tool, args);
  } catch {
    return formatNumericReadback(tool, args, { interactive: false });
  }
}

function correctionPrompt(state) {
  const labels = state.numericFields.map((field) => FIELD_LABELS[state.tool]?.[field] || field);
  if (labels.length === 1) {
    return `What should the ${labels[0]} be? Reply with the corrected value, or "cancel". The original stays as previously read back until the correction succeeds.`;
  }
  return `Which numeric value should change? Reply with ${labels.map((label) => `"${label}: value"`).join(" or ")}, or "cancel". The original stays as previously read back until the correction succeeds.`;
}

function correctWhen(original, replacement) {
  const value = replacement.trim();
  if (/^(?:in|at|by|on|tomorrow|tonight|today)\b/i.test(value) || /^\d{4}-\d{2}-\d{2}/.test(value)) return value;
  if (/^\d+(?:\.\d+)?\s*[a-z]+$/i.test(value)) return `in ${value}`;
  if (/^\d{1,2}(?::\d{2})?\s*(?:am|pm)?$/i.test(value)) {
    const token = /\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?|\d+(?:\.\d+)?/i.exec(original);
    if (token) return original.replace(token[0], value);
  }
  return value;
}

function correctedValue(tool, field, original, replacement) {
  if (field === "when") return correctWhen(original, replacement);
  // A bare number edits the digit string in place: "call 4471" + "4417"
  // becomes "call 4417". A full phrase replaces the whole argument.
  if (/^[\d\s:.,+\-/]+$/.test(replacement) && /\d/.test(original)) {
    return original.replace(/\d[\d:.,]*/, replacement);
  }
  return replacement;
}

function parseCorrection(state, text) {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 1000 || /[\r\n]/.test(raw)) return { error: "Give the corrected value on one line, or reply \"cancel\"." };
  let field = state.numericFields[0];
  let replacement = raw;
  if (state.numericFields.length > 1) {
    const match = /^(text|when|title|fact|tag)\s*:\s*(.+)$/i.exec(raw) || /^(text|when|title|fact|tag)\s+(.+)$/i.exec(raw);
    if (!match || !state.numericFields.includes(match[1].toLowerCase())) {
      return { error: `Name the value to change: ${state.numericFields.map((name) => `${name}: value`).join(" or ")}, or reply "cancel".` };
    }
    field = match[1].toLowerCase();
    replacement = match[2].trim();
  }
  const max = FIELDS[state.tool]?.[field];
  if (!max || !replacement || replacement.length > max) return { error: `That ${field} value is empty or too long, or reply "cancel".` };
  const args = { ...boundedArgs(state.tool, state.args), [field]: correctedValue(state.tool, field, state.args[field] || "", replacement) };
  return { field, args };
}

/**
 * Resolve a pending "wrong" turn or an edit-mode reply before normal routing.
 * Returns { handled, reply } for deterministic prompts, { correction } for a
 * forced same-tool update, or {} when this is an ordinary turn.
 */
export function prepareNumericTurn({ sessionId, text, attachments = [], unattended = false, signal, now = Date.now() } = {}) {
  if (!sessionId || typeof sessionId !== "string" || unattended || attachments.length || signal?.aborted) return {};
  let session;
  try {
    session = loadSession(sessionId);
  } catch {
    return {};
  }
  let changed = false;
  if (session.numericConfirmation && !validState(session.numericConfirmation, now)) {
    delete session.numericConfirmation;
    changed = true;
  }
  if (session.numericCorrection && !validState(session.numericCorrection, now)) {
    delete session.numericCorrection;
    changed = true;
  }
  if (changed) {
    try { saveSession(sessionId, session); } catch { return {}; }
  }

  if (session.numericCorrection) {
    const state = session.numericCorrection;
    if (/^cancel$/i.test(String(text).trim())) {
      try {
        saveState(sessionId, (current) => { delete current.numericCorrection; });
        return { handled: true, reply: "Correction cancelled. The original remains as previously read back." };
      } catch {
        return { handled: true, reply: "Could not clear correction state locally. The original remains unchanged; inspect the session file before retrying." };
      }
    }
    const parsed = parseCorrection(state, text);
    if (parsed.error) return { handled: true, reply: parsed.error };
    return {
      correction: {
        name: state.tool,
        args: parsed.args,
        why: "numeric-correction",
        numericCorrection: { tool: state.tool, recordId: state.recordId, field: parsed.field },
      },
    };
  }

  if (session.numericConfirmation && /^wrong$/i.test(String(text).trim())) {
    const state = session.numericConfirmation;
    try {
      saveState(sessionId, (current) => {
        current.numericCorrection = state;
        delete current.numericConfirmation;
      });
      return { handled: true, reply: correctionPrompt(state) };
    } catch {
      return { handled: true, reply: "Could not open correction state locally. The original remains unchanged; inspect the session file before retrying." };
    }
  }
  return {};
}
