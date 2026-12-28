/**
 * os-vocabulary.js — Typed, verified OS action vocabulary (#209).
 *
 * Extends laptop-01..05 with a uniform read-back verification contract:
 *  - Every OS action returns `verification: "verified" | "contradicted" | "unverified"`.
 *  - Zero silent wrong-successes: if read-back disagrees or is missing, the result
 *    is NEVER reported as `verified`.
 *  - Typed dictation uses native API transport only (never shell keystroke
 *    simulation), enforces bounded length, requires per-call approval + preview,
 *    and refuses secret-shaped text.
 *  - Clipboard writes verify both byte count and SHA-256 hash on read-back and
 *    label reversibility honestly.
 *  - Window operations verify against window-list read-back and attach undo
 *    metadata where reversible (close is explicitly labeled non-reversible).
 *  - Shutdown and restart remain OUT OF SCOPE and hard-refused by design.
 */
import { createHash } from "node:crypto";

export const OS_ACTION_TYPES = Object.freeze([
  "dictate_text",
  "clipboard_write",
  "window_launch",
  "window_focus",
  "window_minimize",
  "window_close",
  "system_shutdown",
  "system_restart",
]);

export const REFUSED_OS_ACTIONS = Object.freeze(new Set(["system_shutdown", "system_restart"]));

export const MAX_DICTATION_CHARS = 500;
export const MAX_CLIPBOARD_BYTES = 64 * 1024;

const SECRET_SHAPE_PATTERNS = Object.freeze([
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/,
  /\b(?:ghp|gho|ghu|ghs|glpat)[-_][A-Za-z0-9_-]{12,}\b/,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/i,
  /\b(?:password|passwd|api[_-]?key|secret)\s*[:=]\s*\S{6,}/i,
  /\b(?:\d[ -]?){13,19}\b/,
]);

export function sha256Hex(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

export function looksLikeSecret(text) {
  const s = String(text ?? "");
  return SECRET_SHAPE_PATTERNS.some((re) => re.test(s));
}

function previewText(text, max = 80) {
  const clean = String(text ?? "").replace(/[\r\n\t]+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}... (+${clean.length - max} chars)`;
}

/** Build a structured action preview before requesting per-call approval. */
export function buildOsActionPreview(action = {}) {
  const type = String(action.type ?? "");
  if (!OS_ACTION_TYPES.includes(type)) {
    return Object.freeze({ ok: false, reason: "UNKNOWN_OS_ACTION", type, requiresApproval: true });
  }
  if (REFUSED_OS_ACTIONS.has(type)) {
    return Object.freeze({
      ok: false,
      reason: "OUT_OF_SCOPE_REFUSED",
      type,
      detail: "Shutdown and restart are intentionally out of scope for Quasnooze.",
      requiresApproval: false,
      executable: false,
    });
  }
  if (type === "dictate_text") {
    const text = String(action.text ?? "");
    if (!text) return Object.freeze({ ok: false, reason: "EMPTY_DICTATION", type });
    if (text.length > MAX_DICTATION_CHARS) {
      return Object.freeze({ ok: false, reason: "DICTATION_TOO_LONG", type, limit: MAX_DICTATION_CHARS, actual: text.length });
    }
    if (looksLikeSecret(text)) {
      return Object.freeze({ ok: false, reason: "SECRET_SHAPE_REFUSED", type });
    }
    return Object.freeze({
      ok: true,
      type,
      transport: "native-api",
      shellFallback: false,
      targetApp: String(action.targetApp ?? "focused-window"),
      length: text.length,
      preview: previewText(text),
      reversible: false,
      undoNote: "Typed dictation cannot be automatically undone once sent to another app.",
      requiresApproval: true,
    });
  }
  if (type === "clipboard_write") {
    const text = String(action.text ?? "");
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > MAX_CLIPBOARD_BYTES) {
      return Object.freeze({ ok: false, reason: "CLIPBOARD_TOO_LARGE", type, limit: MAX_CLIPBOARD_BYTES, actual: bytes });
    }
    if (looksLikeSecret(text)) {
      return Object.freeze({ ok: false, reason: "SECRET_SHAPE_REFUSED", type });
    }
    return Object.freeze({
      ok: true,
      type,
      transport: "native-api",
      shellFallback: false,
      byteLength: bytes,
      sha256: sha256Hex(text),
      preview: previewText(text),
      reversible: true,
      undoNote: "Previous clipboard text can be restored if captured before writing.",
      requiresApproval: true,
    });
  }

  const target = String(action.app ?? action.windowId ?? "").trim();
  if (!target) return Object.freeze({ ok: false, reason: "MISSING_WINDOW_TARGET", type });
  const reversible = type === "window_focus" || type === "window_minimize";
  return Object.freeze({
    ok: true,
    type,
    transport: "native-api",
    shellFallback: false,
    target,
    reversible,
    undoNote: reversible
      ? type === "window_minimize"
        ? "Undo restores the minimized window."
        : "Undo refocuses the previously active window."
      : `${type} is explicitly labeled non-reversible.`,
    requiresApproval: true,
  });
}

/**
 * Execute one typed OS action via an injected native adapter and verify via
 * read-back. Never simulates keystrokes via shell and never reports silent
 * wrong-successes.
 */
export async function executeVerifiedOsAction({
  action = {},
  approval = null,
  unattended = false,
  adapter = null,
} = {}) {
  const preview = buildOsActionPreview(action);
  if (!preview.ok) {
    return Object.freeze({
      executed: false,
      verification: "unverified",
      status: "refused",
      reason: preview.reason,
      type: preview.type,
      reversible: false,
    });
  }
  if (unattended) {
    return Object.freeze({
      executed: false,
      verification: "unverified",
      status: "blocked",
      reason: "UNATTENDED_DENIED",
      type: preview.type,
      reversible: preview.reversible,
    });
  }
  if (!approval || approval.allowed !== true) {
    return Object.freeze({
      executed: false,
      verification: "unverified",
      status: "blocked",
      reason: "APPROVAL_DENIED",
      type: preview.type,
      reversible: preview.reversible,
    });
  }
  if (!adapter || typeof adapter !== "object") {
    return Object.freeze({
      executed: false,
      verification: "unverified",
      status: "unavailable",
      reason: "NO_NATIVE_ADAPTER",
      type: preview.type,
      reversible: preview.reversible,
    });
  }

  // Never allow a shell transport masquerading as a native adapter.
  if (adapter.transport && adapter.transport !== "native-api") {
    return Object.freeze({
      executed: false,
      verification: "unverified",
      status: "refused",
      reason: "SHELL_TRANSPORT_REFUSED",
      type: preview.type,
      reversible: false,
    });
  }

  if (preview.type === "dictate_text") {
    if (typeof adapter.dictateText !== "function") {
      return Object.freeze({ executed: false, verification: "unverified", status: "unavailable", reason: "MISSING_NATIVE_DICTATE", type: preview.type, reversible: false });
    }
    const writeRes = await adapter.dictateText({ text: action.text, targetApp: preview.targetApp });
    if (typeof adapter.readFocusedText !== "function") {
      return Object.freeze({ executed: true, verification: "unverified", status: "completed-unverified", reason: "NO_READBACK", type: preview.type, reversible: false });
    }
    const readBack = await adapter.readFocusedText({ targetApp: preview.targetApp });
    const matches = typeof readBack === "string" && readBack.includes(action.text);
    const verification = readBack == null ? "unverified" : matches ? "verified" : "contradicted";
    return Object.freeze({
      executed: true,
      verification,
      status: verification === "verified" ? "verified" : "mismatch",
      reason: verification === "verified" ? null : verification === "contradicted" ? "READBACK_MISMATCH" : "NO_READBACK",
      type: preview.type,
      reversible: false,
      undo: null,
      reportedOk: Boolean(writeRes?.ok),
    });
  }

  if (preview.type === "clipboard_write") {
    if (typeof adapter.writeClipboard !== "function") {
      return Object.freeze({ executed: false, verification: "unverified", status: "unavailable", reason: "MISSING_NATIVE_CLIPBOARD", type: preview.type, reversible: false });
    }
    const previous = typeof adapter.readClipboard === "function" ? await adapter.readClipboard() : null;
    await adapter.writeClipboard(action.text);
    if (typeof adapter.readClipboard !== "function") {
      return Object.freeze({ executed: true, verification: "unverified", status: "completed-unverified", reason: "NO_READBACK", type: preview.type, reversible: false });
    }
    const after = await adapter.readClipboard();
    if (typeof after !== "string") {
      return Object.freeze({ executed: true, verification: "unverified", status: "completed-unverified", reason: "NO_READBACK", type: preview.type, reversible: false });
    }
    const afterBytes = Buffer.byteLength(after, "utf8");
    const afterHash = sha256Hex(after);
    const ok = afterBytes === preview.byteLength && afterHash === preview.sha256;
    return Object.freeze({
      executed: true,
      verification: ok ? "verified" : "contradicted",
      status: ok ? "verified" : "mismatch",
      reason: ok ? null : "CLIPBOARD_HASH_MISMATCH",
      type: preview.type,
      byteLength: afterBytes,
      sha256: afterHash,
      reversible: typeof previous === "string",
      undo: typeof previous === "string"
        ? Object.freeze({ type: "clipboard_write", text: previous })
        : null,
    });
  }

  // Window operations: launch / focus / minimize / close
  if (typeof adapter.windowOp !== "function") {
    return Object.freeze({ executed: false, verification: "unverified", status: "unavailable", reason: "MISSING_NATIVE_WINDOW_OP", type: preview.type, reversible: false });
  }
  const before = typeof adapter.listWindows === "function" ? await adapter.listWindows() : null;
  const prevFocused = Array.isArray(before) ? before.find((w) => w.focused)?.id ?? null : null;
  await adapter.windowOp({ op: preview.type, target: preview.target });
  if (typeof adapter.listWindows !== "function") {
    return Object.freeze({ executed: true, verification: "unverified", status: "completed-unverified", reason: "NO_READBACK", type: preview.type, reversible: preview.reversible });
  }
  const after = await adapter.listWindows();
  if (!Array.isArray(after)) {
    return Object.freeze({ executed: true, verification: "unverified", status: "completed-unverified", reason: "NO_READBACK", type: preview.type, reversible: preview.reversible });
  }
  const found = after.find((w) => w.id === preview.target || w.app === preview.target);
  let verified = false;
  if (preview.type === "window_launch") verified = Boolean(found);
  else if (preview.type === "window_focus") verified = Boolean(found && found.focused === true);
  else if (preview.type === "window_minimize") verified = Boolean(found && found.minimized === true);
  else if (preview.type === "window_close") verified = !found;

  let undo = null;
  if (preview.type === "window_focus" && prevFocused && prevFocused !== preview.target) {
    undo = Object.freeze({ type: "window_focus", windowId: prevFocused });
  } else if (preview.type === "window_minimize") {
    undo = Object.freeze({ type: "window_focus", windowId: preview.target });
  }

  return Object.freeze({
    executed: true,
    verification: verified ? "verified" : "contradicted",
    status: verified ? "verified" : "mismatch",
    reason: verified ? null : "WINDOW_STATE_MISMATCH",
    type: preview.type,
    reversible: Boolean(undo),
    undo,
  });
}
