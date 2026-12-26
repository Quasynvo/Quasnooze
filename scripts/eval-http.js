/**
 * scripts/eval-http.js — Centralized loopback-only HTTP policy & safe report
 * serialization for local evaluation/benchmark runners.
 *
 * Defense-in-depth guarantees:
 *   - Strict loopback-only URL validation (http/https to 127.0.0.1, localhost, ::1).
 *   - Rejects embedded URL credentials and scheme-relative path overrides (//host).
 *   - Sets redirect: "error" so requests never follow redirects off loopback.
 *   - Optional explicit request-field allowlist (allowedFields) + payload byte cap.
 *   - Strips credential/authorization-named keys before writing evaluation reports.
 */

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DEFAULT_MAX_BYTES = 1024 * 1024;
const SENSITIVE_KEY_RE = /^(authorization|proxy-authorization|cookie|set-cookie|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|bearer)$/i;

export function assertLoopbackEvalUrl(rawUrl, label = "evaluation endpoint") {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new Error(`Invalid ${label} URL "${String(rawUrl)}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Refusing non-HTTP(S) ${label} protocol "${parsed.protocol}".`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Refusing embedded credentials in ${label} URL.`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Refusing non-loopback ${label} host "${parsed.hostname}".`);
  }
  return parsed;
}

export async function localEvalFetch(baseUrl, path, {
  method = "GET",
  body = undefined,
  allowedFields = null,
  maxBytes = DEFAULT_MAX_BYTES,
  timeoutMs = 15_000,
} = {}) {
  const base = assertLoopbackEvalUrl(baseUrl, "evaluation base URL");
  const rel = String(path || "/");
  if (!rel.startsWith("/") || rel.startsWith("//")) {
    throw new Error(`Refusing non-relative evaluation path "${rel}".`);
  }
  const target = new URL(rel, base.origin);
  if (target.origin !== base.origin || !LOOPBACK_HOSTS.has(target.hostname.toLowerCase())) {
    throw new Error(`Refusing cross-origin evaluation target "${target.origin}".`);
  }

  let serialized;
  const headers = {};
  if (body !== undefined) {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new TypeError("Evaluation request body must be a plain object.");
    }
    const payload = Array.isArray(allowedFields)
      ? Object.fromEntries(allowedFields.filter((k) => Object.prototype.hasOwnProperty.call(body, k)).map((k) => [k, body[k]]))
      : body;
    serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
      throw new Error(`Evaluation request body exceeds ${maxBytes} bytes.`);
    }
    headers["content-type"] = "application/json";
  }

  return fetch(target.toString(), {
    method,
    headers,
    body: serialized,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export function stripSensitiveReportFields(value, depth = 0) {
  if (depth > 12 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => stripSensitiveReportFields(item, depth + 1));
  if (typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = stripSensitiveReportFields(v, depth + 1);
  }
  return out;
}

export function serializeEvaluationReport(report) {
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    throw new TypeError("Evaluation report must be an object.");
  }
  return JSON.stringify(stripSensitiveReportFields(report), null, 2);
}
