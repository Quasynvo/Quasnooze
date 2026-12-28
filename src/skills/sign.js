/**
 * sign.js — Optional Ed25519 detached signature verification for instruction
 * skill manifests (issue #368).
 *
 * Zero new dependencies: uses Node built-in node:crypto only.
 * Never executes skill code, never fetches keys over the network, and fails
 * closed on tampered bytes, mismatched keys, malformed signatures, or expiry.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export const VERIFIED_SIGNED = "VERIFIED_SIGNED";
export const LOCAL_UNSIGNED = "LOCAL_UNSIGNED";
export const INVALID_SIGNATURE = "INVALID_SIGNATURE";

/** Recursively sort object keys so canonical manifest bytes are deterministic. */
function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(",")}}`;
}

/**
 * Compute canonical UTF-8 bytes of a skill manifest (excluding any embedded
 * signature metadata field so signing and verification hash identical bytes).
 */
export function canonicalManifestBytes(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new TypeError("skill manifest must be a plain object");
  }
  const clone = { ...manifest };
  delete clone.signature;
  return Buffer.from(canonicalize(clone), "utf8");
}

/** Generate an Ed25519 key pair encoded as PEM strings (for tests / publisher tooling). */
export function generateSkillSigningKeyPair() {
  return generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

/** Create a detached Ed25519 signature envelope for a skill manifest. */
export function signSkillManifest(manifest, privateKeyPem, { publisher = "", expiresAt = null } = {}) {
  const bytes = canonicalManifestBytes(manifest);
  const key = createPrivateKey(privateKeyPem);
  const sig = sign(null, bytes, key).toString("base64");
  return {
    algorithm: "ed25519",
    publisher: String(publisher),
    expiresAt: expiresAt ? String(expiresAt) : null,
    value: sig,
  };
}

/**
 * Verify a skill manifest against an optional signature envelope and trusted
 * public key PEM. Fails closed on any mismatch or expiry — never silently
 * downgrades an invalid signature to LOCAL_UNSIGNED.
 */
export function verifySkillManifestSignature({ manifest, signature = manifest?.signature ?? null, publicKeyPem = "", now = Date.now() } = {}) {
  if (!signature) {
    return { status: LOCAL_UNSIGNED, valid: true, trustedPublisher: null, reason: "No signature attached; treated as local unsigned skill." };
  }
  if (typeof signature !== "object" || signature.algorithm !== "ed25519" || typeof signature.value !== "string") {
    return { status: INVALID_SIGNATURE, valid: false, trustedPublisher: null, reason: "Malformed signature envelope or unsupported algorithm." };
  }
  if (!publicKeyPem) {
    return { status: INVALID_SIGNATURE, valid: false, trustedPublisher: null, reason: "Signature present but no trusted public key was provided." };
  }
  if (signature.expiresAt) {
    const exp = Date.parse(signature.expiresAt);
    if (!Number.isFinite(exp) || now > exp) {
      return { status: INVALID_SIGNATURE, valid: false, trustedPublisher: null, reason: "Skill signature metadata has expired." };
    }
  }
  try {
    const bytes = canonicalManifestBytes(manifest);
    const key = createPublicKey(publicKeyPem);
    const sigBytes = Buffer.from(signature.value, "base64");
    const ok = verify(null, bytes, key, sigBytes);
    if (!ok) {
      return { status: INVALID_SIGNATURE, valid: false, trustedPublisher: null, reason: "Ed25519 signature does not match manifest bytes." };
    }
    return { status: VERIFIED_SIGNED, valid: true, trustedPublisher: signature.publisher || null, reason: "Ed25519 signature verified." };
  } catch (err) {
    return { status: INVALID_SIGNATURE, valid: false, trustedPublisher: null, reason: `Signature verification error: ${err.message}` };
  }
}
