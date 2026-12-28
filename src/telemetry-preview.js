/**
 * telemetry-preview.js — Opt-in aggregate reliability counter serializer and
 * zero-upload preview helper (issue #347 / docs/TELEMETRY-RFC.md).
 *
 * IMPORTANT: No upload service exists in Quasnooze. Declining, revoking, or
 * running offline always produces ZERO network requests.
 */
import { createHash } from "node:crypto";

export const TELEMETRY_SCHEMA = "quasnooze-aggregate-metrics/1";
export const DEFAULT_MIN_COHORT = 20;

const ALLOWED_OS = new Set(["win32", "darwin", "linux", "other"]);
const ALLOWED_TIER = new Set(["low", "standard", "high", "unknown"]);
const ALLOWED_COUNTERS = new Set([
  "fastPathMatched",
  "fastPathFallback",
  "verificationVerified",
  "verificationContradicted",
  "verificationUnverified",
  "approvalsGranted",
  "approvalsDenied",
]);
const ALLOWED_TOP_KEYS = new Set(["schema", "window", "appVersion", "osFamily", "hardwareTier", "counters"]);
const WEEK_RE = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
const SAFE_VERSION_RE = /^[a-z0-9._-]{1,32}$/i;

function assertNoForbiddenKeys(obj, allowed, label) {
  for (const key of Object.keys(obj || {})) {
    if (!allowed.has(key)) {
      throw new Error(`Telemetry allowlist rejected disallowed ${label} field: ${key}`);
    }
  }
}

function asNonNegativeInt(val, field) {
  const n = Number(val ?? 0);
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000) {
    throw new Error(`Telemetry counter "${field}" must be a non-negative integer`);
  }
  return n;
}

/**
 * Derive coarse local Day 1 / Day 7 / Day 28 return flags without any
 * persistent user or device identifier.
 */
export function computeLocalReturnEvents({ installDate, activeDates = [] } = {}) {
  const base = Date.parse(installDate);
  if (!Number.isFinite(base)) return { day1: false, day7: false, day28: false };
  const dayMs = 86_400_000;
  let day1 = false;
  let day7 = false;
  let day28 = false;
  for (const d of activeDates) {
    const t = Date.parse(d);
    if (!Number.isFinite(t) || t < base) continue;
    const deltaDays = Math.floor((t - base) / dayMs);
    if (deltaDays >= 1) day1 = true;
    if (deltaDays >= 7) day7 = true;
    if (deltaDays >= 28) day28 = true;
  }
  return { day1, day7, day28 };
}

/**
 * Strict counter-only allowlist serializer. Throws on any unexpected field
 * (prompts, replies, paths, audio, emails, secrets, persistent IDs, etc.).
 */
export function serializeAggregateMetrics(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Telemetry payload must be a plain object");
  }
  assertNoForbiddenKeys(input, ALLOWED_TOP_KEYS, "top-level");

  const window = String(input.window || "");
  if (!WEEK_RE.test(window)) {
    throw new Error(`Telemetry window must be ISO week format YYYY-Www, got "${window}"`);
  }
  const appVersion = String(input.appVersion || "engineering-preview");
  if (!SAFE_VERSION_RE.test(appVersion)) {
    throw new Error("Telemetry appVersion contains disallowed characters");
  }
  const osFamily = ALLOWED_OS.has(input.osFamily) ? input.osFamily : "other";
  const hardwareTier = ALLOWED_TIER.has(input.hardwareTier) ? input.hardwareTier : "unknown";

  const rawCounters = input.counters || {};
  if (typeof rawCounters !== "object" || Array.isArray(rawCounters)) {
    throw new Error("Telemetry counters must be a plain object");
  }
  const allowedCounterKeys = new Set([...ALLOWED_COUNTERS, "returnEvents"]);
  assertNoForbiddenKeys(rawCounters, allowedCounterKeys, "counter");

  const counters = {};
  for (const name of ALLOWED_COUNTERS) {
    counters[name] = asNonNegativeInt(rawCounters[name] ?? 0, name);
  }
  const rawRet = rawCounters.returnEvents || {};
  assertNoForbiddenKeys(rawRet, new Set(["day1", "day7", "day28"]), "returnEvents");
  counters.returnEvents = {
    day1: Boolean(rawRet.day1),
    day7: Boolean(rawRet.day7),
    day28: Boolean(rawRet.day28),
  };

  return {
    schema: TELEMETRY_SCHEMA,
    window,
    appVersion,
    osFamily,
    hardwareTier,
    counters,
  };
}

/**
 * Suppress small cohorts in sample aggregate reports to avoid re-identification.
 */
export function suppressSmallCohort(count, minCohort = DEFAULT_MIN_COHORT) {
  const n = Number(count);
  if (!Number.isFinite(n) || n < 0) return { suppressed: true, display: "invalid" };
  if (n < minCohort) return { suppressed: true, display: `<${minCohort}` };
  return { suppressed: false, display: String(Math.floor(n)) };
}

/**
 * Build an exact zero-upload preview of what would be serialized if opt-in
 * telemetry were ever enabled after privacy review.
 */
export function previewTelemetryPayload({
  metrics,
  optedIn = false,
  revoked = false,
  offline = true,
  destination = null,
} = {}) {
  const enabled = Boolean(optedIn) && !revoked && !offline && Boolean(destination);
  const sanitized = serializeAggregateMetrics(metrics);
  const body = JSON.stringify(sanitized, null, 2);
  const bytes = Buffer.from(body, "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  return {
    willSend: false, // Hard invariant: no upload service exists in Quasnooze.
    eligibleForFutureOptIn: enabled,
    destination: destination && !revoked && optedIn ? String(destination) : "DISABLED — local only",
    byteLength: bytes.length,
    sha256,
    payload: sanitized,
    serializedUtf8: body,
  };
}
