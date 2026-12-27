/**
 * crypto-store.js — opt-in AES-256-GCM envelope encryption at rest for local
 * Quasnooze state stores (issue #318).
 *
 * Zero new runtime dependencies (node:crypto, node:child_process, node:fs,
 * node:path only). Off by default; enable with QUASNOOZE_ENCRYPT_AT_REST=on.
 *
 * Key resolution order (OS keystore first, 0600 file only as last resort):
 *   1. Windows DPAPI (via desktop/windows.ps1 ProtectedData, stdin/stdout)
 *   2. macOS Keychain (`security`, writes piped via stdin — never in ps argv)
 *   3. Linux libsecret (`secret-tool`, secret piped via stdin — never in ps argv)
 *   4. Owner-only 0600 file `<dataDir>/.state.key` with one-line stderr warning
 *
 * Security invariants:
 *   - Envelope format: { v: 2, enc: "aes-256-gcm", kid, iv, tag, ct }
 *   - AAD binds ciphertext to `storeLabel` so swapping files across stores fails
 *   - Never silently falls back to an empty store on decrypt/tamper/truncation
 *   - Never logs, returns, or embeds the key in errors, exports, bundles, or ps
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ENVELOPE_VERSION = 2;
export const ENVELOPE_CIPHER = "aes-256-gcm";
export const KEY_BYTES = 32;
export const KEY_FILE_NAME = ".state.key";
export const MIGRATION_JOURNAL_NAME = ".migration-journal.json";
const KEY_SERVICE = "quasnooze-state-key";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const PERSONAL_STORE_FILES = Object.freeze([
  "memory.json",
  "tasks.json",
  "reminders.json",
  "schedules.json",
  "personas.json",
  "workflows.json",
  "documents-library.json",
  "file-organize.json",
  "file-journal.json",
  "onboarding.json",
  "voice-calibration.json",
]);

const PERSONAL_STORE_SET = new Set(PERSONAL_STORE_FILES);
const KEY_ID_CACHE = new WeakMap();
const keyCache = new Map(); // dataDir -> { key: Buffer, backend: string, kid: string }
const warnedFallbackDirs = new Set();

export class StoreDecryptionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "StoreDecryptionError";
    this.code = code;
  }
}

/** True when QUASNOOZE_ENCRYPT_AT_REST is explicitly enabled. */
export function isEncryptionEnabled(env = process.env) {
  return /^(1|true|yes|on)$/i.test(String(env.QUASNOOZE_ENCRYPT_AT_REST || "").trim());
}

/** Normalized forward-slash store identifier bound into AES-GCM AAD. */
export function storeLabelFor(filePath, dataDir) {
  const rel = relative(resolve(String(dataDir)), resolve(String(filePath))).split(sep).join("/");
  return rel || basename(String(filePath));
}

/** True when `filePath` is one of the personal stores covered by encryption at rest. */
export function shouldEncryptStore(filePath, dataDir) {
  const rel = storeLabelFor(filePath, dataDir);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
  if (PERSONAL_STORE_SET.has(rel)) return true;
  if (/^sessions\/[^/]+\.json$/.test(rel)) return true;
  if (/^pre-restore-[^/]+\.json$/.test(rel)) return true;
  return false;
}

/** List all existing personal store JSON files inside `dataDir` (including `sessions/*.json`). */
export function listPersonalStoreFiles(dataDir) {
  const base = resolve(String(dataDir));
  const files = [];
  for (const name of PERSONAL_STORE_FILES) {
    const full = join(base, name);
    if (existsSync(full)) files.push(full);
  }
  const sessionsDir = join(base, "sessions");
  if (existsSync(sessionsDir)) {
    for (const entry of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".json")) {
        files.push(join(sessionsDir, entry.name));
      }
    }
  }
  return files.sort();
}

export function keyIdOf(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new StoreDecryptionError("STORE_KEY_INVALID", "Encryption key must be exactly 32 bytes.");
  }
  if (KEY_ID_CACHE.has(key)) return KEY_ID_CACHE.get(key);
  const kid = createHash("sha256").update(key).digest("hex").slice(0, 16);
  KEY_ID_CACHE.set(key, kid);
  return kid;
}

/** Strictly recognize a parsed v2 encrypted envelope object. */
export function isEncryptedEnvelope(value) {
  return Boolean(
    value
    && typeof value === "object"
    && !Array.isArray(value)
    && value.v === ENVELOPE_VERSION
    && value.enc === ENVELOPE_CIPHER,
  );
}

/**
 * Detect a truncated or damaged encrypted envelope string before JSON.parse
 * fails so callers never quarantine or silently replace it with an empty store.
 */
export function looksLikeTruncatedEnvelope(raw) {
  const text = String(raw || "").trimStart();
  if (!text.startsWith("{")) return false;
  if (!/^\{[\s\n]*"v"\s*:\s*2\s*,[\s\n]*"enc"\s*:\s*"aes-256-gcm"/.test(text)) return false;
  try {
    JSON.parse(text);
    return false; // valid JSON — let isEncryptedEnvelope / decryptPayload inspect it
  } catch {
    return true;
  }
}

/**
 * Encrypt UTF-8 plaintext into the canonical v2 JSON envelope bound to `storeLabel`.
 */
export function encryptPayload(plaintext, { key, storeLabel = "store" } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new StoreDecryptionError("STORE_KEY_INVALID", "Encryption key must be exactly 32 bytes.");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv(ENVELOPE_CIPHER, key, iv);
  cipher.setAAD(Buffer.from(`quasnooze-store-v2:${storeLabel}`, "utf8"));
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: ENVELOPE_VERSION,
    enc: ENVELOPE_CIPHER,
    kid: keyIdOf(key),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ct: ct.toString("base64"),
  });
}

/**
 * Decrypt a v2 encrypted envelope (object or JSON string) bound to `storeLabel`.
 * Throws StoreDecryptionError on any truncation, tampering, wrong key, or store swap.
 */
export function decryptPayload(envelope, { key, storeLabel = "store" } = {}) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new StoreDecryptionError("STORE_KEY_INVALID", "Encryption key must be exactly 32 bytes.");
  }
  let doc = envelope;
  if (typeof envelope === "string") {
    try {
      doc = JSON.parse(envelope);
    } catch {
      throw new StoreDecryptionError(
        "STORE_ENVELOPE_CORRUPT",
        `Encrypted store "${storeLabel}" is truncated or corrupted; refusing to treat it as empty.`,
      );
    }
  }
  if (!isEncryptedEnvelope(doc)) {
    throw new StoreDecryptionError(
      "STORE_ENVELOPE_CORRUPT",
      `Encrypted store "${storeLabel}" has an invalid or unsupported envelope format.`,
    );
  }
  if (typeof doc.iv !== "string" || typeof doc.tag !== "string" || typeof doc.ct !== "string") {
    throw new StoreDecryptionError(
      "STORE_ENVELOPE_CORRUPT",
      `Encrypted store "${storeLabel}" is missing required envelope fields.`,
    );
  }
  const expectedKid = keyIdOf(key);
  if (typeof doc.kid === "string" && doc.kid && doc.kid !== expectedKid) {
    throw new StoreDecryptionError(
      "STORE_DECRYPT_FAILED",
      `Encrypted store "${storeLabel}" was sealed with a different key id (${doc.kid}); refusing to read it as empty.`,
    );
  }
  let iv;
  let tag;
  let ct;
  try {
    iv = Buffer.from(doc.iv, "base64");
    tag = Buffer.from(doc.tag, "base64");
    ct = Buffer.from(doc.ct, "base64");
  } catch {
    throw new StoreDecryptionError(
      "STORE_ENVELOPE_CORRUPT",
      `Encrypted store "${storeLabel}" has malformed base64 fields.`,
    );
  }
  if (iv.length !== 12 || tag.length !== 16) {
    throw new StoreDecryptionError(
      "STORE_ENVELOPE_CORRUPT",
      `Encrypted store "${storeLabel}" has invalid IV or authentication tag length.`,
    );
  }
  try {
    const decipher = createDecipheriv(ENVELOPE_CIPHER, key, iv);
    decipher.setAAD(Buffer.from(`quasnooze-store-v2:${storeLabel}`, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    throw new StoreDecryptionError(
      "STORE_DECRYPT_FAILED",
      `Cannot decrypt store "${storeLabel}" — ciphertext was tampered with, wrong key, or file was swapped between stores. Refusing to return empty data.`,
    );
  }
}

/* ────────────────────── OS keystore & 0600 fallback ────────────────────── */

function accountFor(dataDir) {
  return createHash("sha256").update(resolve(String(dataDir))).digest("hex").slice(0, 16);
}

function parseKeyBase64(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return null;
  const buf = Buffer.from(clean, "base64");
  return buf.length === KEY_BYTES ? buf : null;
}

function writeOwnerFileAtomic(absPath, content) {
  mkdirSync(dirname(absPath), { recursive: true, mode: 0o700 });
  const tmp = `${absPath}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      if (process.platform !== "win32") {
        try { fchmodSync(fd, 0o600); } catch { /* ignore */ }
      }
      writeFileSync(fd, content, "utf8");
      try { fsyncSync(fd); } catch { /* ignore */ }
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, absPath);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function tryWindowsDpapi(action, dataDir, b64Key = null) {
  if (process.platform !== "win32") return null;
  const script = join(ROOT, "desktop", "windows.ps1");
  if (!existsSync(script)) return null;
  const keyFile = join(resolve(String(dataDir)), ".state.key.dpapi");
  try {
    if (action === "get") {
      if (!existsSync(keyFile)) return null;
      const res = spawnSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-StateKeyGet", "-StateKeyPath", keyFile],
        { encoding: "utf8", timeout: 8000, windowsHide: true },
      );
      if (res.status !== 0) return null;
      return parseKeyBase64(res.stdout);
    }
    if (action === "set" && b64Key) {
      const res = spawnSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-StateKeySet", "-StateKeyPath", keyFile],
        { input: `${b64Key}\n`, encoding: "utf8", timeout: 8000, windowsHide: true },
      );
      return res.status === 0;
    }
  } catch {
    return null;
  }
  return null;
}

function tryMacKeychain(action, dataDir, b64Key = null) {
  if (process.platform !== "darwin") return null;
  const account = accountFor(dataDir);
  try {
    if (action === "get") {
      const res = spawnSync(
        "security",
        ["find-generic-password", "-s", KEY_SERVICE, "-a", account, "-w"],
        { encoding: "utf8", timeout: 5000 },
      );
      if (res.status !== 0) return null;
      return parseKeyBase64(res.stdout);
    }
    if (action === "set" && b64Key) {
      // Pipe the command over stdin so the secret never appears in `ps` argv.
      const cmd = `add-generic-password -U -s ${KEY_SERVICE} -a ${account} -w ${b64Key}\n`;
      const res = spawnSync("security", ["-i"], { input: cmd, encoding: "utf8", timeout: 5000 });
      return res.status === 0;
    }
  } catch {
    return null;
  }
  return null;
}

function tryLinuxLibsecret(action, dataDir, b64Key = null) {
  if (process.platform !== "linux") return null;
  const account = accountFor(dataDir);
  try {
    if (action === "get") {
      const res = spawnSync(
        "secret-tool",
        ["lookup", "service", KEY_SERVICE, "account", account],
        { encoding: "utf8", timeout: 5000 },
      );
      if (res.status !== 0) return null;
      return parseKeyBase64(res.stdout);
    }
    if (action === "set" && b64Key) {
      // secret-tool reads the secret from stdin (never argv / ps).
      const res = spawnSync(
        "secret-tool",
        ["store", "--label=Quasnooze State Key", "service", KEY_SERVICE, "account", account],
        { input: b64Key, encoding: "utf8", timeout: 5000 },
      );
      return res.status === 0;
    }
  } catch {
    return null;
  }
  return null;
}

function readKeyFile(dataDir) {
  const path = join(resolve(String(dataDir)), KEY_FILE_NAME);
  if (!existsSync(path)) return null;
  try {
    return parseKeyBase64(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function warnKeyFileFallback(dataDir) {
  const norm = resolve(String(dataDir));
  if (warnedFallbackDirs.has(norm)) return;
  warnedFallbackDirs.add(norm);
  process.stderr.write(
    `[quasnooze] warning: OS keystore unavailable; using owner-only 0600 key file ${KEY_FILE_NAME} in data dir.\n`,
  );
}

/**
 * Resolve (or lazily generate) the 32-byte encryption key for `dataDir`.
 *
 * When `create` is false (decrypting an existing encrypted store), throws
 * `StoreDecryptionError("STORE_ENCRYPTED_KEY_MISSING", ...)` instead of
 * silently generating a new key that could never decrypt existing files.
 */
export function resolveStateKey({ dataDir, create = true, overrideKey = null, disableOsKeystore = false } = {}) {
  if (overrideKey) {
    if (!Buffer.isBuffer(overrideKey) || overrideKey.length !== KEY_BYTES) {
      throw new StoreDecryptionError("STORE_KEY_INVALID", "Encryption key must be exactly 32 bytes.");
    }
    return { key: overrideKey, backend: "override", kid: keyIdOf(overrideKey) };
  }

  const normDir = resolve(String(dataDir));
  if (keyCache.has(normDir)) return keyCache.get(normDir);

  if (!disableOsKeystore) {
    const winKey = tryWindowsDpapi("get", normDir);
    if (winKey) {
      const entry = { key: winKey, backend: "dpapi", kid: keyIdOf(winKey) };
      keyCache.set(normDir, entry);
      return entry;
    }
    const macKey = tryMacKeychain("get", normDir);
    if (macKey) {
      const entry = { key: macKey, backend: "keychain", kid: keyIdOf(macKey) };
      keyCache.set(normDir, entry);
      return entry;
    }
    const linKey = tryLinuxLibsecret("get", normDir);
    if (linKey) {
      const entry = { key: linKey, backend: "libsecret", kid: keyIdOf(linKey) };
      keyCache.set(normDir, entry);
      return entry;
    }
  }

  const fileKey = readKeyFile(normDir);
  if (fileKey) {
    warnKeyFileFallback(normDir);
    const entry = { key: fileKey, backend: "keyfile", kid: keyIdOf(fileKey) };
    keyCache.set(normDir, entry);
    return entry;
  }

  if (!create) {
    throw new StoreDecryptionError(
      "STORE_ENCRYPTED_KEY_MISSING",
      "Encrypted state exists, but no matching key was found in the OS keystore or .state.key. Refusing to treat the store as empty.",
    );
  }

  const fresh = randomBytes(KEY_BYTES);
  const b64 = fresh.toString("base64");
  let backend = null;

  if (!disableOsKeystore) {
    if (tryWindowsDpapi("set", normDir, b64)) backend = "dpapi";
    else if (tryMacKeychain("set", normDir, b64)) backend = "keychain";
    else if (tryLinuxLibsecret("set", normDir, b64)) backend = "libsecret";
  }

  if (!backend) {
    writeOwnerFileAtomic(join(normDir, KEY_FILE_NAME), `${b64}\n`);
    warnKeyFileFallback(normDir);
    backend = "keyfile";
  }

  const entry = { key: fresh, backend, kid: keyIdOf(fresh) };
  keyCache.set(normDir, entry);
  return entry;
}

export function resetKeyCache() {
  keyCache.clear();
  warnedFallbackDirs.clear();
}

/* ───────────── idempotent, crash-recoverable migration ─────────────────── */

function copyFileOwnerOnly(src, dest) {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  copyFileSync(src, dest);
  if (process.platform !== "win32") {
    try {
      const fd = openSync(dest, "r+");
      try {
        fchmodSync(fd, 0o600);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch { /* ignore */ }
  }
}

/**
 * Recover an interrupted `--encrypt` / `--decrypt` migration from its journal
 * and exact original backup copies. Safe to call when no journal exists.
 */
export function recoverPendingMigration({ dataDir } = {}) {
  const normDir = resolve(String(dataDir));
  const journalPath = join(normDir, MIGRATION_JOURNAL_NAME);
  if (!existsSync(journalPath)) return { recovered: false, restored: [] };

  let journal;
  try {
    journal = JSON.parse(readFileSync(journalPath, "utf8"));
  } catch {
    throw new Error("Migration journal is unreadable; inspect .migration-journal.json before retrying.");
  }
  const restored = [];
  if (journal && typeof journal.backupDir === "string" && Array.isArray(journal.files)) {
    for (const rel of journal.files) {
      const backupFile = join(journal.backupDir, rel);
      const liveFile = join(normDir, rel);
      if (existsSync(backupFile)) {
        const raw = readFileSync(backupFile, "utf8");
        writeOwnerFileAtomic(liveFile, raw);
        restored.push(rel);
      }
    }
  }
  try { unlinkSync(journalPath); } catch { /* ignore */ }
  return { recovered: true, restored, backupDir: journal?.backupDir || null };
}

/**
 * Migrate all personal stores in `dataDir` between plaintext JSON and v2
 * AES-256-GCM envelopes. Idempotent, backed up first, round-trip verified, and
 * crash-recoverable via `.migration-journal.json`.
 */
export function migrateEncryption({ dataDir, mode = "encrypt", key = null, disableOsKeystore = false } = {}) {
  if (mode !== "encrypt" && mode !== "decrypt") {
    throw new Error(`Invalid migration mode "${mode}" — use "encrypt" or "decrypt".`);
  }
  const normDir = resolve(String(dataDir));
  mkdirSync(normDir, { recursive: true, mode: 0o700 });

  // Recover any previous interrupted migration first so we never double-wrap.
  const recovery = recoverPendingMigration({ dataDir: normDir });

  const resolved = resolveStateKey({
    dataDir: normDir,
    create: mode === "encrypt",
    overrideKey: key,
    disableOsKeystore,
  });

  const files = listPersonalStoreFiles(normDir);
  const toMigrate = [];
  const skipped = [];

  for (const full of files) {
    const rel = storeLabelFor(full, normDir);
    const raw = readFileSync(full, "utf8");
    if (looksLikeTruncatedEnvelope(raw)) {
      throw new StoreDecryptionError(
        "STORE_ENVELOPE_CORRUPT",
        `Store "${rel}" appears to be a truncated encrypted envelope; aborting migration.`,
      );
    }
    const parsed = JSON.parse(raw);
    const alreadyEncrypted = isEncryptedEnvelope(parsed);
    if (mode === "encrypt" && alreadyEncrypted) {
      skipped.push(rel);
      continue;
    }
    if (mode === "decrypt" && !alreadyEncrypted) {
      skipped.push(rel);
      continue;
    }
    toMigrate.push({ full, rel, raw, parsed });
  }

  if (!toMigrate.length) {
    return {
      ok: true,
      mode,
      backend: resolved.backend,
      migrated: [],
      skipped,
      backupDir: null,
      recovered: recovery.recovered,
    };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = join(normDir, `.migration-backup-${mode}-${stamp}`);
  const journalPath = join(normDir, MIGRATION_JOURNAL_NAME);
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  // Backup exact originals BEFORE changing any live file.
  for (const item of toMigrate) {
    copyFileOwnerOnly(item.full, join(backupDir, item.rel));
  }
  writeOwnerFileAtomic(
    journalPath,
    JSON.stringify({ mode, startedAt: new Date().toISOString(), backupDir, files: toMigrate.map((i) => i.rel), completed: [] }, null, 2),
  );

  const migrated = [];
  for (const item of toMigrate) {
    let nextText;
    if (mode === "encrypt") {
      nextText = encryptPayload(item.raw, { key: resolved.key, storeLabel: item.rel });
      // Verify round-trip before promoting.
      const check = decryptPayload(nextText, { key: resolved.key, storeLabel: item.rel });
      if (check !== item.raw) {
        throw new Error(`Round-trip verification failed for "${item.rel}"; originals remain in ${backupDir}.`);
      }
    } else {
      nextText = decryptPayload(item.parsed, { key: resolved.key, storeLabel: item.rel });
      JSON.parse(nextText);
    }
    writeOwnerFileAtomic(item.full, nextText);
    migrated.push(item.rel);
    writeOwnerFileAtomic(
      journalPath,
      JSON.stringify({ mode, startedAt: new Date().toISOString(), backupDir, files: toMigrate.map((i) => i.rel), completed: migrated }, null, 2),
    );
  }

  // Finalize: remove the in-progress journal while retaining the exact backup copy.
  try { unlinkSync(journalPath); } catch { /* ignore */ }

  return {
    ok: true,
    mode,
    backend: resolved.backend,
    migrated,
    skipped,
    backupDir,
    recovered: recovery.recovered,
  };
}
