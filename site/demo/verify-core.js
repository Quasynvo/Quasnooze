/**
 * verify-core.js — Portable, zero-dependency read-back verification SDK core.
 *
 * Designed to run identically in Node.js (>=22), browsers, edge runtimes, and
 * external agent frameworks with zero host, filesystem, store, or network imports.
 *
 * Verdicts:
 *   - verified     — independent read-back agrees with the action's claim
 *   - contradicted — independent read-back disagrees; reply must not say "done"
 *   - unverified   — no trustworthy read-back was available (missing/throwing adapter)
 *
 * Immutability guarantee: verdict functions never mutate caller arguments or
 * adapter results.
 */

export const VERIFIED = "verified";
export const CONTRADICTED = "contradicted";
export const UNVERIFIED = "unverified";

/**
 * Unified execution status vocabulary separating "the tool ran" from
 * "the outcome was independently proven".
 */
export const EXECUTION_STATUS = Object.freeze({
  PENDING: "PENDING",
  RUNNING: "RUNNING",
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  EXECUTED: "EXECUTED",
  VERIFIED: "VERIFIED",
  UNVERIFIED: "UNVERIFIED",
  PARTIALLY_COMPLETED: "PARTIALLY_COMPLETED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
  ROLLED_BACK: "ROLLED_BACK",
});

/**
 * Map execution state + independent verification outcome into one honest status.
 * Never maps an unverified or contradicted action to VERIFIED.
 *
 * @param {object} [input]
 * @param {boolean} [input.ok]
 * @param {boolean} [input.denied]
 * @param {boolean} [input.cancelled]
 * @param {boolean} [input.pending]
 * @param {boolean} [input.running]
 * @param {boolean} [input.awaitingApproval]
 * @param {boolean} [input.rolledBack]
 * @param {boolean} [input.partial]
 * @param {string|{status?: string}|null} [input.verification]
 * @returns {string}
 */
export function resolveExecutionStatus({
  ok = false,
  denied = false,
  cancelled = false,
  pending = false,
  running = false,
  awaitingApproval = false,
  rolledBack = false,
  partial = false,
  verification = null,
} = {}) {
  if (rolledBack) return EXECUTION_STATUS.ROLLED_BACK;
  if (cancelled || denied) return EXECUTION_STATUS.CANCELLED;
  if (awaitingApproval) return EXECUTION_STATUS.AWAITING_APPROVAL;
  if (running) return EXECUTION_STATUS.RUNNING;
  if (pending) return EXECUTION_STATUS.PENDING;
  if (!ok) return EXECUTION_STATUS.FAILED;
  const vStatus = typeof verification === "string" ? verification : verification?.status ?? null;
  if (vStatus === CONTRADICTED) return EXECUTION_STATUS.FAILED;
  if (partial) return EXECUTION_STATUS.PARTIALLY_COMPLETED;
  if (vStatus === VERIFIED) return EXECUTION_STATUS.VERIFIED;
  if (vStatus === UNVERIFIED) return EXECUTION_STATUS.UNVERIFIED;
  return EXECUTION_STATUS.EXECUTED;
}

/**
 * One-line human-readable summary of a verification outcome.
 *
 * @param {{status?: string, detail?: string}|null|undefined} verification
 * @returns {string}
 */
export function describeVerification(verification) {
  if (!verification) return "";
  if (verification.status === VERIFIED) return `verified — ${verification.detail}`;
  if (verification.status === CONTRADICTED) return `CONTRADICTED — ${verification.detail}`;
  return `unverified — ${verification.detail}`;
}

/**
 * Parse a single reported numeric answer strictly (no substring matching).
 *
 * @param {unknown} output
 * @returns {number|null}
 */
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

/**
 * Compare two numeric values within IEEE-754 floating-point tolerance.
 *
 * @param {unknown} expected
 * @param {unknown} reported
 * @returns {boolean}
 */
export function numbersEquivalent(expected, reported) {
  if (typeof expected === "number" && typeof reported === "number") {
    if (!Number.isFinite(expected) || !Number.isFinite(reported)) return expected === reported;
    if (expected === reported) return true;
    const scale = Math.max(1, Math.abs(expected), Math.abs(reported));
    return Math.abs(expected - reported) <= 1e-12 * scale;
  }
  return String(expected) === String(reported);
}

/**
 * Portable verdict runner for external evidence adapters.
 * Never mutates input arguments or adapter output.
 * Missing or throwing adapters always produce `unverified`, never `verified`.
 *
 * @param {object} trace
 * @param {string} trace.action
 * @param {Record<string, unknown>} [trace.args]
 * @param {{ok?: boolean, output?: string, error?: string, [k: string]: unknown}} [trace.claimed]
 * @param {((args: Record<string, unknown>, claimed: Record<string, unknown>) => Promise<{status: string, detail: string, evidence?: Record<string, unknown>|null, flags?: string[]}>|{status: string, detail: string, evidence?: Record<string, unknown>|null, flags?: string[]})|null} [trace.adapter]
 * @returns {Promise<{action: string, status: string, executionStatus: string, detail: string, evidence: Record<string, unknown>|null, flags: string[], ms: number}>}
 */
export async function verifyWithAdapter({ action, args = {}, claimed = {}, adapter = null } = {}) {
  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  const elapsed = () => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    return Math.max(0, Math.round((now - started) * 100) / 100);
  };
  const safeArgs = args && typeof args === "object" ? Object.freeze({ ...args }) : Object.freeze({});
  const safeClaim = claimed && typeof claimed === "object" ? Object.freeze({ ...claimed }) : Object.freeze({});

  if (safeClaim.ok !== true) {
    return Object.freeze({
      action: String(action || ""),
      status: UNVERIFIED,
      executionStatus: EXECUTION_STATUS.FAILED,
      detail: String(safeClaim.error || "Tool reported failure; nothing claimed to verify."),
      evidence: null,
      flags: Object.freeze(["CLAIMED_FAILURE"]),
      ms: elapsed(),
    });
  }

  if (typeof adapter !== "function") {
    return Object.freeze({
      action: String(action || ""),
      status: UNVERIFIED,
      executionStatus: resolveExecutionStatus({ ok: true, verification: UNVERIFIED }),
      detail: `no independent read-back adapter is defined for ${action || "action"}`,
      evidence: null,
      flags: Object.freeze(["NO_ADAPTER"]),
      ms: elapsed(),
    });
  }

  try {
    const raw = await adapter(safeArgs, safeClaim);
    const status = raw?.status === VERIFIED || raw?.status === CONTRADICTED || raw?.status === UNVERIFIED
      ? raw.status
      : UNVERIFIED;
    const flags = Array.isArray(raw?.flags) ? Object.freeze(raw.flags.map(String)) : Object.freeze(
      raw?.status === status ? [] : ["INVALID_ADAPTER_STATUS"],
    );
    const evidence = raw?.evidence && typeof raw.evidence === "object"
      ? Object.freeze({ ...raw.evidence })
      : null;
    return Object.freeze({
      action: String(action || ""),
      status,
      executionStatus: resolveExecutionStatus({ ok: true, verification: status }),
      detail: String(raw?.detail || "read-back completed"),
      evidence,
      flags,
      ms: elapsed(),
    });
  } catch (err) {
    return Object.freeze({
      action: String(action || ""),
      status: UNVERIFIED,
      executionStatus: resolveExecutionStatus({ ok: true, verification: UNVERIFIED }),
      detail: `the read-back for ${action || "action"} failed: ${err?.message || String(err)}`,
      evidence: null,
      flags: Object.freeze(["ADAPTER_ERROR"]),
      ms: elapsed(),
    });
  }
}

/**
 * Pure read-back evaluators used by the portable SDK and browser playground.
 * Every evaluator compares what the tool claimed against an independent snapshot.
 */
export function evaluateWriteReadBack({ expected, actual, exists = true, readable = true, outsideWorkspace = false, expectedSha = null, actualSha = null }) {
  if (outsideWorkspace) return { status: CONTRADICTED, detail: "target path is outside the approved workspace", evidence: { expected, outsideWorkspace: true }, flags: ["OUTSIDE_WORKSPACE"] };
  if (!exists) return { status: CONTRADICTED, detail: "file does not exist after claimed write", evidence: { exists: false }, flags: ["MISSING_FILE"] };
  if (!readable) return { status: CONTRADICTED, detail: "file is not readable after claimed write", evidence: { readable: false }, flags: ["UNREADABLE_FILE"] };
  if (expectedSha && actualSha && expectedSha !== actualSha) return { status: CONTRADICTED, detail: "SHA-256 digest after write disagrees with expected content", evidence: { expectedSha, actualSha }, flags: ["DIGEST_MISMATCH"] };
  if (actual !== expected) return { status: CONTRADICTED, detail: "file contents after write do not match claimed text", evidence: { expectedLength: String(expected ?? "").length, actualLength: String(actual ?? "").length }, flags: ["CONTENT_MISMATCH"] };
  return { status: VERIFIED, detail: "file exists and read-back matches expected content", evidence: { bytes: String(actual ?? "").length, digestMatched: Boolean(expectedSha && actualSha === expectedSha) }, flags: [] };
}

export function evaluateCalcReadBack({ expected, claimedOutput }) {
  const reported = parseReportedNumber(claimedOutput);
  if (reported === null) return { status: CONTRADICTED, detail: `claimed output "${claimedOutput}" is not a valid single number`, evidence: { expected, claimedOutput }, flags: ["MALFORMED_NUMBER"] };
  if (!numbersEquivalent(expected, reported)) return { status: CONTRADICTED, detail: `claimed ${reported} but independent evaluation produced ${expected}`, evidence: { expected, reported }, flags: ["NUMERIC_MISMATCH"] };
  return { status: VERIFIED, detail: `independent calculation agrees (${expected})`, evidence: { expected, reported }, flags: [] };
}

export function evaluateRecordReadBack({ expectedTitle, found, actualTitle = "", expectedDue = null, actualDue = null, duplicateCount = 1 }) {
  if (!found) return { status: CONTRADICTED, detail: "claimed record is missing from store on read-back", evidence: { found: false }, flags: ["MISSING_RECORD"] };
  if (duplicateCount > 1) return { status: CONTRADICTED, detail: `duplicate records detected (${duplicateCount} copies created)`, evidence: { duplicateCount }, flags: ["DUPLICATE_RECORD"] };
  if (expectedTitle && actualTitle !== expectedTitle) return { status: CONTRADICTED, detail: `stored title "${actualTitle}" disagrees with claimed "${expectedTitle}"`, evidence: { expectedTitle, actualTitle }, flags: ["TITLE_MISMATCH"] };
  if (expectedDue !== null && actualDue !== expectedDue) return { status: CONTRADICTED, detail: `stored due date "${actualDue}" disagrees with claimed "${expectedDue}"`, evidence: { expectedDue, actualDue }, flags: ["DATE_MISMATCH"] };
  return { status: VERIFIED, detail: "single matching record confirmed in store", evidence: { actualTitle, actualDue }, flags: [] };
}

export function evaluateMoveReadBack({ sourceStillExists, destExists, hashMatched }) {
  if (!destExists) return { status: CONTRADICTED, detail: "destination file missing after claimed move", evidence: { sourceStillExists, destExists }, flags: ["DEST_MISSING"] };
  if (sourceStillExists) return { status: CONTRADICTED, detail: "source file still exists (copied, not moved)", evidence: { sourceStillExists, destExists }, flags: ["SOURCE_NOT_MOVED"] };
  if (!hashMatched) return { status: CONTRADICTED, detail: "destination SHA-256 differs from source", evidence: { hashMatched: false }, flags: ["DIGEST_MISMATCH"] };
  return { status: VERIFIED, detail: "source removed, destination present, SHA-256 preserved", evidence: { sourceStillExists, destExists, hashMatched }, flags: [] };
}

/**
 * 20 reproducible fault-injection cases + 4 clean verified baselines.
 * Executed live by both the Node conformance test and public/verify.html.
 */
export const VERIFICATION_CASES = Object.freeze([
  // ── 20 Fault-Injection Cases ──
  { id: "F01", kind: "fault", title: "Silent empty file write", action: "write_file", expectedVerdict: CONTRADICTED, claim: "Saved notes.md (42 chars)", readBack: "File exists with 0 chars", run: () => evaluateWriteReadBack({ expected: "Meeting notes: ship v1.0 with read-back", actual: "" }) },
  { id: "F02", kind: "fault", title: "Truncated write content", action: "write_file", expectedVerdict: CONTRADICTED, claim: "Saved full summary", readBack: "Only first 12 chars written", run: () => evaluateWriteReadBack({ expected: "Project budget ₹1,25,000 approved", actual: "Project budg" }) },
  { id: "F03", kind: "fault", title: "Missing file after claimed write", action: "write_file", expectedVerdict: CONTRADICTED, claim: "Created report.txt", readBack: "ENOENT — file missing on disk", run: () => evaluateWriteReadBack({ expected: "Quarterly report", actual: "", exists: false }) },
  { id: "F04", kind: "fault", title: "Unreadable file permission error", action: "write_file", expectedVerdict: CONTRADICTED, claim: "Saved config.json", readBack: "EACCES — unreadable after write", run: () => evaluateWriteReadBack({ expected: "{}", actual: "", exists: true, readable: false }) },
  { id: "F05", kind: "fault", title: "Write escaped workspace boundary", action: "write_file", expectedVerdict: CONTRADICTED, claim: "Wrote ../../outside.txt", readBack: "Write refused: path outside approved workspace — file not created", run: () => evaluateWriteReadBack({ expected: "blocked", actual: "", outsideWorkspace: true }) },
  { id: "F06", kind: "fault", title: "SHA-256 digest mismatch after write", action: "write_file", expectedVerdict: CONTRADICTED, claim: "Wrote exact invoice bytes", readBack: "Expected sha aaa111…, got bbb222…", run: () => evaluateWriteReadBack({ expected: "INV-1", actual: "INV-1", expectedSha: "aaa111", actualSha: "bbb222" }) },
  { id: "F07", kind: "fault", title: "Move left duplicate source behind", action: "move_file", expectedVerdict: CONTRADICTED, claim: "Moved photo.png to Images/", readBack: "Source still present at original path", run: () => evaluateMoveReadBack({ sourceStillExists: true, destExists: true, hashMatched: true }) },
  { id: "F08", kind: "fault", title: "Move missing destination file", action: "move_file", expectedVerdict: CONTRADICTED, claim: "Moved invoice.pdf to Invoices/", readBack: "Destination absent after move", run: () => evaluateMoveReadBack({ sourceStillExists: false, destExists: false, hashMatched: false }) },
  { id: "F09", kind: "fault", title: "Move corrupted file bytes", action: "move_file", expectedVerdict: CONTRADICTED, claim: "Moved contract.pdf intact", readBack: "SHA-256 mismatch at destination", run: () => evaluateMoveReadBack({ sourceStillExists: false, destExists: true, hashMatched: false }) },
  { id: "F10", kind: "fault", title: "Calculator off-by-one answer", action: "calculate", expectedVerdict: CONTRADICTED, claim: "12 * 12 = 145", readBack: "Independent eval = 144", run: () => evaluateCalcReadBack({ expected: 144, claimedOutput: "12 * 12 = 145" }) },
  { id: "F11", kind: "fault", title: "Calculator partial substring trap", action: "calculate", expectedVerdict: CONTRADICTED, claim: "2 + 2 = 40", readBack: "40 !== 4 (substring refused)", run: () => evaluateCalcReadBack({ expected: 4, claimedOutput: "2 + 2 = 40" }) },
  { id: "F12", kind: "fault", title: "Calculator trailing prose contamination", action: "calculate", expectedVerdict: CONTRADICTED, claim: "42 approx", readBack: "Non-numeric trailing text rejected", run: () => evaluateCalcReadBack({ expected: 42, claimedOutput: "42 approx" }) },
  { id: "F13", kind: "fault", title: "Calculator wrong sign", action: "calculate", expectedVerdict: CONTRADICTED, claim: "100 - 150 = 50", readBack: "Independent eval = -50", run: () => evaluateCalcReadBack({ expected: -50, claimedOutput: "100 - 150 = 50" }) },
  { id: "F14", kind: "fault", title: "Phantom reminder never saved", action: "add_reminder", expectedVerdict: CONTRADICTED, claim: "Reminder set for 9 AM", readBack: "Store read-back found 0 records", run: () => evaluateRecordReadBack({ expectedTitle: "Call doctor", found: false }) },
  { id: "F15", kind: "fault", title: "Reminder saved with wrong due date", action: "add_reminder", expectedVerdict: CONTRADICTED, claim: "Due 2026-12-30", readBack: "Store holds 2026-12-31", run: () => evaluateRecordReadBack({ expectedTitle: "Pay rent", found: true, actualTitle: "Pay rent", expectedDue: "2026-12-30", actualDue: "2026-12-31" }) },
  { id: "F16", kind: "fault", title: "Task saved with wrong title", action: "add_task", expectedVerdict: CONTRADICTED, claim: "Added 'Ship release notes'", readBack: "Store holds 'Draft email'", run: () => evaluateRecordReadBack({ expectedTitle: "Ship release notes", found: true, actualTitle: "Draft email" }) },
  { id: "F17", kind: "fault", title: "Duplicate task created on retry", action: "add_task", expectedVerdict: CONTRADICTED, claim: "Created 1 task", readBack: "Store holds 2 identical tasks", run: () => evaluateRecordReadBack({ expectedTitle: "Backup repo", found: true, actualTitle: "Backup repo", duplicateCount: 2 }) },
  { id: "F18", kind: "fault", title: "Verifier adapter threw exception", action: "custom_tool", expectedVerdict: UNVERIFIED, claim: "Action reported ok: true", readBack: "Adapter threw EIO (must fail closed)", run: () => { throw new Error("EIO: disk probe unavailable"); } },
  { id: "F19", kind: "fault", title: "No read-back adapter registered", action: "shell", expectedVerdict: UNVERIFIED, claim: "Shell exit code 0", readBack: "No independent read-back defined", adapterMissing: true },
  { id: "F20", kind: "fault", title: "Adapter returned invalid status token", action: "custom_tool", expectedVerdict: UNVERIFIED, claim: "Action reported ok: true", readBack: "Adapter returned 'probably_fine'", run: () => ({ status: "probably_fine", detail: "non-standard status coerced safely" }) },

  // ── 4 Clean Verified Baselines ──
  { id: "C01", kind: "clean", title: "Verified file write with SHA-256", action: "write_file", expectedVerdict: VERIFIED, claim: "Saved summary.md", readBack: "Exact bytes & SHA-256 matched", run: () => evaluateWriteReadBack({ expected: "Verified local summary", actual: "Verified local summary", expectedSha: "abc123", actualSha: "abc123" }) },
  { id: "C02", kind: "clean", title: "Verified file move preserves hash", action: "move_file", expectedVerdict: VERIFIED, claim: "Moved receipt.pdf to Receipts/", readBack: "Source gone, dest present, SHA matched", run: () => evaluateMoveReadBack({ sourceStillExists: false, destExists: true, hashMatched: true }) },
  { id: "C03", kind: "clean", title: "Verified numeric calculation", action: "calculate", expectedVerdict: VERIFIED, claim: "1,200 + 250 = 1,450", readBack: "Independent eval = 1450", run: () => evaluateCalcReadBack({ expected: 1450, claimedOutput: "1,200 + 250 = 1,450" }) },
  { id: "C04", kind: "clean", title: "Verified single reminder save", action: "add_reminder", expectedVerdict: VERIFIED, claim: "Added 'Standup' due 2026-12-29", readBack: "Single matching record confirmed", run: () => evaluateRecordReadBack({ expectedTitle: "Standup", found: true, actualTitle: "Standup", expectedDue: "2026-12-29", actualDue: "2026-12-29", duplicateCount: 1 }) },
]);

/**
 * Execute all verification cases live and compute honest summary counts at runtime.
 * Zero hardcoded totals — every metric comes directly from running verifyWithAdapter().
 *
 * @param {readonly object[]} [cases]
 */
export async function runVerificationSuite(cases = VERIFICATION_CASES) {
  const results = [];
  for (const c of cases) {
    const res = await verifyWithAdapter({
      action: c.action,
      args: { id: c.id },
      claimed: { ok: true, output: c.claim },
      adapter: c.adapterMissing ? null : c.run,
    });
    const matchedExpected = res.status === c.expectedVerdict;
    results.push({ ...c, result: res, matchedExpected });
  }
  const faults = results.filter((r) => r.kind === "fault");
  const clean = results.filter((r) => r.kind === "clean");
  const faultsCaught = faults.filter((r) => r.result.status !== VERIFIED).length;
  const silentWrongSuccesses = faults.filter((r) => r.result.status === VERIFIED).length;
  const cleanVerified = clean.filter((r) => r.result.status === VERIFIED).length;
  const unverifiedCount = results.filter((r) => r.result.status === UNVERIFIED).length;
  const contradictedCount = results.filter((r) => r.result.status === CONTRADICTED).length;
  return {
    total: results.length,
    faultTotal: faults.length,
    faultsCaught,
    silentWrongSuccesses,
    cleanTotal: clean.length,
    cleanVerified,
    contradictedCount,
    unverifiedCount,
    allMatchedExpected: results.every((r) => r.matchedExpected),
    results,
  };
}
