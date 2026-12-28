/**
 * catalog.js — Local-first reviewed skill catalog builder & verifier (#368).
 *
 * Uses Ed25519 manifest signing from src/skills/sign.js:
 *   - unsigned manifests are surfaced as LOCAL_UNSIGNED
 *   - tampered, expired, or untrusted-key signatures fail closed
 *   - zero network fetches and zero automatic skill execution
 */
import {
  INVALID_SIGNATURE,
  LOCAL_UNSIGNED,
  VERIFIED_SIGNED,
  verifySkillManifestSignature,
} from "./sign.js";

/**
 * Verify one catalog entry against an optional map of trusted publisher keys.
 *
 * @param {object} entry
 * @param {object} entry.manifest
 * @param {object|null} [entry.signature]
 * @param {string} [entry.publisherId]
 * @param {Record<string, string>} [trustedKeys] - map of publisherId -> PEM public key
 * @param {number} [now]
 */
export function verifySkillCatalogEntry(entry, trustedKeys = {}, now = Date.now()) {
  const manifest = entry?.manifest;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { id: "", status: INVALID_SIGNATURE, ok: false, reason: "missing manifest object" };
  }
  const id = String(manifest.id || "");
  const signature = entry.signature ?? manifest.signature ?? null;
  if (!signature) {
    return { id, version: String(manifest.version || ""), status: LOCAL_UNSIGNED, ok: true, reason: "unsigned local skill" };
  }
  const publisherId = String(entry.publisherId || signature.publisher || "");
  const publicKeyPem = publisherId && trustedKeys && Object.hasOwn(trustedKeys, publisherId)
    ? trustedKeys[publisherId]
    : "";
  if (!publicKeyPem) {
    return {
      id,
      version: String(manifest.version || ""),
      publisherId,
      status: INVALID_SIGNATURE,
      ok: false,
      reason: `untrusted or missing public key for publisher "${publisherId || "unknown"}"`,
    };
  }
  const res = verifySkillManifestSignature({ manifest, signature, publicKeyPem, now });
  return {
    id,
    version: String(manifest.version || ""),
    publisherId,
    status: res.status,
    ok: res.status === VERIFIED_SIGNED,
    reason: res.reason || res.status,
  };
}

/**
 * Build a local reviewed catalog report from entries and a trusted key map.
 */
export function buildSkillCatalog({ entries = [], trustedKeys = {}, now = Date.now() } = {}) {
  const verified = [];
  const unsigned = [];
  const rejected = [];

  for (const entry of entries) {
    const check = verifySkillCatalogEntry(entry, trustedKeys, now);
    if (check.status === VERIFIED_SIGNED) verified.push(check);
    else if (check.status === LOCAL_UNSIGNED) unsigned.push(check);
    else rejected.push(check);
  }

  return {
    total: entries.length,
    verifiedCount: verified.length,
    unsignedCount: unsigned.length,
    rejectedCount: rejected.length,
    allTrustedOrLocal: rejected.length === 0,
    verified,
    unsigned,
    rejected,
  };
}
