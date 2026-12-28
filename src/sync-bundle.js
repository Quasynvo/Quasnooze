/**
 * sync-bundle.js — Encrypted, user-owned cross-device continuity bundles
 * with dry-run conflict preview and zero vendor cloud relay (issue #369).
 *
 * Security invariants:
 *   - AES-256-GCM authenticated encryption + scrypt key derivation
 *   - SHA-256 integrity manifest inside the encrypted payload
 *   - Transient pending approvals and secrets are strictly stripped on export
 *     so approval tokens can never replay across devices
 *   - Wrong passphrase or tampered ciphertext fails closed with zero partial writes
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";

export const SYNC_BUNDLE_FORMAT = "quasnooze-sync-bundle";
export const SYNC_BUNDLE_VERSION = 1;

const STRIPPED_KEYS = new Set([
  "pendingApprovals",
  "approvals",
  "authKey",
  "apiKey",
  "openaiKey",
  "telegramToken",
  "discordToken",
  "slackToken",
]);

function deriveKey(passphrase, salt) {
  if (typeof passphrase !== "string" || passphrase.length < 8) {
    throw new Error("sync bundle passphrase must be at least 8 characters");
  }
  return scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function stripForbiddenFields(obj) {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(stripForbiddenFields);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (STRIPPED_KEYS.has(k)) continue;
    out[k] = stripForbiddenFields(v);
  }
  return out;
}

/**
 * Encrypt user-selected local data into a portable continuity bundle string.
 * Strips pending approvals and credentials automatically.
 */
export function exportSyncBundle({ data = {}, deviceId = "device-local", passphrase, createdAt = new Date().toISOString() } = {}) {
  const sanitized = stripForbiddenFields(data);
  const bodyJson = JSON.stringify(sanitized);
  const payload = JSON.stringify({
    format: SYNC_BUNDLE_FORMAT,
    version: SYNC_BUNDLE_VERSION,
    deviceId: String(deviceId),
    createdAt,
    payloadSha256: sha256Hex(bodyJson),
    data: sanitized,
  });

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(passphrase, salt);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return JSON.stringify({
    format: SYNC_BUNDLE_FORMAT,
    version: SYNC_BUNDLE_VERSION,
    kdf: "scrypt-16384-8-1",
    cipher: "aes-256-gcm",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
}

/**
 * Decrypt and integrity-verify a continuity bundle without mutating local state.
 */
export function inspectSyncBundle({ bundleText, passphrase } = {}) {
  let envelope;
  try {
    envelope = JSON.parse(String(bundleText || ""));
  } catch {
    throw new Error("sync bundle is not valid JSON");
  }
  if (envelope?.format !== SYNC_BUNDLE_FORMAT || envelope?.version !== SYNC_BUNDLE_VERSION) {
    throw new Error("unsupported sync bundle format or version");
  }
  if (envelope?.cipher !== "aes-256-gcm") {
    throw new Error("unsupported sync bundle cipher");
  }

  const salt = Buffer.from(String(envelope.salt || ""), "base64");
  const iv = Buffer.from(String(envelope.iv || ""), "base64");
  const authTag = Buffer.from(String(envelope.authTag || ""), "base64");
  const ciphertext = Buffer.from(String(envelope.ciphertext || ""), "base64");
  const key = deriveKey(passphrase, salt);

  let plain;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("sync bundle authentication failed (wrong passphrase or tampered data)");
  }

  const parsed = JSON.parse(plain);
  const recomputed = sha256Hex(JSON.stringify(parsed.data));
  if (recomputed !== parsed.payloadSha256) {
    throw new Error("sync bundle integrity digest mismatch");
  }
  return parsed;
}

/**
 * Compute a deterministic dry-run merge preview between local and incoming
 * keyed records ({ id, updatedAt, value }). Never silently overwrites conflicts.
 */
export function previewSyncMerge(localRecords = [], incomingRecords = []) {
  const localById = new Map(localRecords.map((r) => [String(r.id), r]));
  const added = [];
  const updated = [];
  const conflicts = [];
  const unchanged = [];

  for (const inc of incomingRecords) {
    const id = String(inc.id);
    const cur = localById.get(id);
    if (!cur) {
      added.push(inc);
      continue;
    }
    const sameValue = JSON.stringify(cur.value ?? cur) === JSON.stringify(inc.value ?? inc);
    if (sameValue) {
      unchanged.push(inc);
      continue;
    }
    const curTime = Date.parse(cur.updatedAt || 0) || 0;
    const incTime = Date.parse(inc.updatedAt || 0) || 0;
    if (curTime && incTime && curTime === incTime) {
      conflicts.push({ id, local: cur, incoming: inc, reason: "EQUAL_TIMESTAMP_DIVERGENCE" });
    } else {
      conflicts.push({
        id,
        local: cur,
        incoming: inc,
        reason: incTime > curTime ? "INCOMING_NEWER_REVIEW_REQUIRED" : "LOCAL_NEWER_REVIEW_REQUIRED",
      });
    }
  }

  return { added, updated, conflicts, unchanged };
}
