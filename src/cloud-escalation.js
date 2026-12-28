/**
 * cloud-escalation.js — Consent-based per-turn cloud escalation boundary
 * with exact UTF-8 byte preview, SHA-256 digest binding, secret refusal,
 * single-use consent tokens, and redacted receipts (issues #343, #357).
 *
 * Zero automatic cloud fallback. Denied, expired, disabled, secret-bearing,
 * tampered, or replayed requests never call fetchImpl.
 */
import { createHash, randomBytes } from "node:crypto";

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/,
  /\bAIza[A-Za-z0-9_-]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function detectSecrets(text) {
  const hits = [];
  for (const re of SECRET_PATTERNS) {
    if (re.test(text)) hits.push(re.source);
  }
  return hits;
}

/**
 * Build an immutable, user-inspectable outbound payload preview before asking
 * for single-turn consent. Estimates tokens conservatively (~4 chars/token).
 */
export function buildEscalationPreview({
  provider = "openai-compatible",
  model = "",
  payload = {},
  contextLabels = [],
  costPer1kTokensUsd = 0,
} = {}) {
  const serialized = JSON.stringify(payload);
  const bytes = Buffer.from(serialized, "utf8");
  const digest = sha256Hex(bytes);
  const estimatedTokens = Math.max(1, Math.ceil(bytes.length / 4));
  const secretMatches = detectSecrets(serialized);
  const estimatedCostUsd = Number.isFinite(costPer1kTokensUsd) && costPer1kTokensUsd > 0
    ? Number(((estimatedTokens / 1000) * costPer1kTokensUsd).toFixed(6))
    : 0;

  return Object.freeze({
    provider: String(provider),
    model: String(model),
    contextLabels: Object.freeze(contextLabels.map(String)),
    serialized,
    byteLength: bytes.length,
    sha256: digest,
    estimatedTokens,
    estimatedCostUsd,
    blockedBySecrets: secretMatches.length > 0,
    secretHitCount: secretMatches.length,
  });
}

/**
 * Create a single-use consent token bound tightly to one preview's SHA-256.
 */
export function createConsentToken({
  preview,
  decision = "deny",
  ttlMs = 60_000,
  mode = "ask",
  now = Date.now(),
} = {}) {
  return Object.freeze({
    token: randomBytes(16).toString("hex"),
    mode,
    decision,
    approvedSha256: preview?.sha256 || "",
    expiresAt: now + Math.max(1, Number(ttlMs) || 60_000),
  });
}

/**
 * Execute one outbound escalation request ONLY when consent matches the exact
 * serialized UTF-8 payload bytes. Records zero credentials in the receipt.
 */
export async function sendWithEscalationConsent({
  preview,
  consent,
  usedTokens = new Set(),
  endpoint,
  authHeader = "",
  wirePayloadBytes = null,
  fetchImpl = globalThis.fetch,
  now = Date.now(),
} = {}) {
  if (!preview || !preview.serialized || !preview.sha256) {
    return { sent: false, reason: "INVALID_PREVIEW", bytesSent: 0 };
  }
  if (!consent || consent.mode === "disabled") {
    return { sent: false, reason: "MODE_DISABLED", bytesSent: 0 };
  }
  if (consent.decision !== "allow-once") {
    return { sent: false, reason: "DENIED", bytesSent: 0 };
  }
  if (now > Number(consent.expiresAt)) {
    return { sent: false, reason: "EXPIRED", bytesSent: 0 };
  }
  if (!consent.token || usedTokens.has(consent.token)) {
    return { sent: false, reason: "TOKEN_ALREADY_USED", bytesSent: 0 };
  }
  if (preview.blockedBySecrets || detectSecrets(preview.serialized).length > 0) {
    return { sent: false, reason: "SECRET_REFUSED", bytesSent: 0 };
  }
  const previewBytes = Buffer.from(preview.serialized, "utf8");
  const actualPreviewHash = sha256Hex(previewBytes);
  if (consent.approvedSha256 !== actualPreviewHash) {
    return { sent: false, reason: "INPUT_CHANGED", bytesSent: 0 };
  }

  const outboundBytes = wirePayloadBytes ? Buffer.from(wirePayloadBytes) : previewBytes;
  const outboundHash = sha256Hex(outboundBytes);
  if (outboundHash !== actualPreviewHash || outboundBytes.length !== previewBytes.length) {
    return { sent: false, reason: "WIRE_PAYLOAD_MISMATCH", bytesSent: 0 };
  }

  // Consume single-use token BEFORE sending so retries/replays cannot reuse consent.
  usedTokens.add(consent.token);

  const headers = { "content-type": "application/json" };
  if (authHeader) headers.authorization = authHeader;

  const response = await fetchImpl(endpoint, {
    method: "POST",
    redirect: "manual",
    headers,
    body: outboundBytes,
  });

  return {
    sent: true,
    status: response.status,
    bytesSent: outboundBytes.length,
    receipt: Object.freeze({
      provider: preview.provider,
      model: preview.model,
      approvedBytes: previewBytes.length,
      sentBytes: outboundBytes.length,
      sha256: actualPreviewHash,
      credentialsRedacted: true,
      redirectPolicy: "manual",
      status: response.status,
    }),
  };
}
