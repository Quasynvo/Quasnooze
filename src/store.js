/**
 * store.js — Quasnooze's memory, on disk, in plain JSON.
 *
 * No database, no cloud, no telemetry: data/ is yours. Files are
 * written atomically (tmp + fsync + rename) so a crash mid-write cannot
 * corrupt your conversation history.
 *
 * Reads are cached in-process. A turn used to read and re-parse the session and
 * the memory file four times, synchronously, on the main thread — measured at
 * ~2 ms per turn on an SSD and 20-100 ms on a Pi's SD card, blocking the SSE
 * stream and every other channel while it happened. The cache removes those
 * re-reads; writes are still synchronous and still atomic, because a debounced
 * write trades durability for a millisecond and this is someone's chat history.
 */
import { linkSync, mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, readdirSync, unlinkSync, openSync, fchmodSync, fsyncSync, closeSync, lstatSync, realpathSync, fstatSync, readSync, copyFileSync, chmodSync, constants, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { uptime } from "node:os";
import { config } from "./config.js";
import { MEMORY_VERSION, memoryScope, migrateMemory, validFact, createFact } from "./memory/provenance.js";
import {
  isEncryptionEnabled,
  isEncryptedEnvelope,
  looksLikeTruncatedEnvelope,
  encryptPayload,
  decryptPayload,
  resolveStateKey,
  shouldEncryptStore,
  storeLabelFor,
  StoreDecryptionError,
} from "./crypto-store.js";

const DATA = config.dataDir;

export function ensureData() {
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  mkdirSync(join(DATA, "sessions"), { recursive: true, mode: 0o700 });
}

/**
 * The single choke point where anything reaches disk.
 *
 * Everything written here ultimately came off a socket (a chat message, a
 * memory fact, a reminder), so this is the one function worth being paranoid
 * in: the destination must resolve inside data/, and the payload must be JSON
 * that parses back. A caller that gets either wrong fails here, loudly, instead
 * of writing something unexpected somewhere unexpected.
 */
function atomicWrite(path, text, { validated = false } = {}) {
  const target = resolve(String(path));
  if (!isInside(resolve(DATA), target)) {
    throw new Error(`refusing to write outside the data directory: ${target}`);
  }
  if (typeof text !== "string") throw new TypeError("atomicWrite expects a string");

  // Generic atomic persistence primitive (owner-only 0o600 + fchmodSync + fsyncSync + rename).
  // Domain-specific schema validation is performed by callers before passing data here;
  // untrusted external JSON strings are additionally round-trip parsed below.
  if (!validated && (text.trimStart().startsWith("{") || text.trimStart().startsWith("["))) {
    JSON.parse(text);
  }

  let onDiskText = text;
  if (shouldEncryptStore(target, DATA) && isEncryptionEnabled()) {
    const { key } = resolveStateKey({ dataDir: DATA, create: true });
    onDiskText = encryptPayload(text, { key, storeLabel: storeLabelFor(target, DATA) });
  }

  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  // Every write serialises against other processes, including the writes that
  // are a single file with no read-modify-write (a session, a persona). The
  // lock is re-entrant, so a caller that already holds it for a wider
  // transaction pays nothing here.
  return withStoreLock(() => {
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      if (process.platform !== "win32") {
        try { fchmodSync(fd, 0o600); } catch { /* filesystem ACLs handle user ownership */ }
      }
      writeFileSync(fd, onDiskText, "utf8");
      // Without the fsync, a power cut between write and rename can leave a
      // zero-length file where a conversation used to be: the rename is durable,
      // the data behind it is not.
      try { fsyncSync(fd); } catch { /* some filesystems refuse to fsync; the rename is still atomic */ }
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, target);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* best-effort tmp cleanup */ }
    throw err;
  }
  }, { label: basename(target) });
}

function isInside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/* ──────────────── one writer at a time, and version-checked writes ───────── */

/*
 * Quasnooze has three writers and one file format: `quasnooze remember …` in a
 * terminal, the panel from `npm start`, and the Windows host from
 * `npm run desktop`, all reading and writing the same JSON in the same data
 * directory. `atomicWrite` makes each individual write durable; it never made
 * the *sequence* safe. Two processes that both read before either writes will
 * each write their own version, and the later rename wins — the first
 * process's record is gone, with no error and no trace (issue #320).
 *
 * Two mechanisms, because they answer different questions:
 *
 *   withStoreLock   — mutual exclusion *between processes*, so a read-modify-
 *                     write cannot interleave in the first place. Cheap, but it
 *                     only works for writers polite enough to take it.
 *   CAS on write    — a content hash checked at write time, so a write built on
 *                     a stale read is refused and retried instead of applied.
 *                     This is what actually closes the lost-update window: a
 *                     panel tab holding an old cache, an editor saving the
 *                     file, a future writer that forgets the lock.
 *
 * The lock is a file in the data directory, not a mutex in shared memory, so it
 * survives the process that took it. A holder that died leaves a lock whose pid
 * is gone (or whose boot epoch does not match this boot); the next writer
 * reclaims it, says so through a notice, and carries on. A killed process must
 * never wedge the store.
 */

const LOCK_FILE = join(DATA, ".writer.lock");
const DEFAULT_LOCK_TIMEOUT_MS = 5000;

function lockTimeoutMs() {
  const raw = Number(process.env.QUASNOOZE_LOCK_TIMEOUT_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_LOCK_TIMEOUT_MS;
}

/** Wall-clock start of this boot, to 1-minute resolution: a reboot invalidates a lock. */
function bootEpoch() {
  return Math.round((Date.now() - Math.round(uptime() * 1000)) / 60000) * 60000;
}

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Read the lock file, keeping "absent" and "present but unparseable" apart.
 *
 * They look the same and mean opposite things: absent is free, unparseable is
 * usually a writer that has created the file and not finished writing its
 * payload yet — a window of microseconds that showed up as one lost record in
 * a 30-write stress test. The mtime is what tells the two apart, so the caller
 * can wait out a creation and only reclaim a genuine corpse.
 */
function readLockFile() {
  let raw;
  let mtimeMs = null;
  try {
    raw = readFileSync(LOCK_FILE, "utf8");
    try { mtimeMs = statSync(LOCK_FILE).mtimeMs; } catch { mtimeMs = null; }
  } catch (err) {
    if (err && err.code === "ENOENT") return { absent: true, value: null, mtimeMs: null };
    return { absent: false, value: null, mtimeMs: null };
  }
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === "object") return { absent: false, value, mtimeMs };
  } catch { /* fall through: present but not readable as JSON */ }
  return { absent: false, value: null, mtimeMs };
}

function lockHolderAlive(holder) {
  if (!holder || typeof holder.pid !== "number" || !Number.isInteger(holder.pid) || holder.pid <= 0) return false;
  if (typeof holder.bootEpoch === "number" && Math.abs(holder.bootEpoch - bootEpoch()) > 120000) return false;
  try {
    process.kill(holder.pid, 0);
    return true;
  } catch (err) {
    return err && err.code === "EPERM"; // exists, owned by someone else
  }
}

function reclaimLock(holder, reason) {
  const aside = `${LOCK_FILE}.stale-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    renameSync(LOCK_FILE, aside);
  } catch (err) {
    if (err && err.code === "ENOENT") return true; // someone else reclaimed it first
    return false;
  }
  notice({
    kind: "lock-reclaimed",
    holder: holder ? { pid: holder.pid, startedAt: holder.startedAt ?? null } : null,
    reason,
    savedAs: aside,
  });
  return true;
}

let lockDepth = 0;
let lockOwned = null;

/**
 * Create the lock file with its payload already in place.
 *
 * `openSync(..., "wx")` creates the file first and fills it afterwards, which
 * left a window where a competing writer could read an empty lock and decide it
 * was stale — one lost record in a 120-write race. Writing the payload to a
 * private file and hard-linking it into place makes creation atomic: anyone who
 * sees the lock sees a complete one.
 */
let dataDirReady = false;
function ensureDataDir() {
  if (dataDirReady) return;
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  dataDirReady = true;
}

/**
 * The lock file records only what this process generated: pid, wall clock, boot
 * epoch and a random token.
 *
 * The human label ("tasks", "session-ab12.json") is deliberately *not* written.
 * It comes from a path, and a path can come from a request — a session id, a
 * document name — so persisting it would put request-derived text into a file,
 * which is what CodeQL rightly flags as "network data written to file"
 * (`js/http-to-file-access`). The label stays in memory, where it is only ever
 * used in an error message this process prints about itself.
 */
function createLockFile(payload) {
  const tmp = `${LOCK_FILE}.${process.pid}.${payload.token}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
  try {
    linkSync(tmp, LOCK_FILE); // throws EEXIST if another writer got there first
    return;
  } catch (err) {
    // Some filesystems refuse hard links; fall back to the create-then-write
    // form rather than leaving the data directory unprotected.
    if (err && err.code !== "EPERM" && err.code !== "EXDEV" && err.code !== "ENOTSUP" && err.code !== "EOPNOTSUPP") throw err;
    const fd = openSync(LOCK_FILE, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(payload), "utf8");
      try { fsyncSync(fd); } catch { /* small file, short life */ }
    } finally {
      closeSync(fd);
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* best effort */ }
  }
}

function acquireLockSync(label) {
  if (lockDepth > 0) {
    lockDepth += 1;
    return;
  }
  const deadline = Date.now() + lockTimeoutMs();
  for (;;) {
    try {
      ensureDataDir();
      const payload = {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        bootEpoch: bootEpoch(),
        token: randomBytes(8).toString("hex"),
        label, // in memory only — see createLockFile()
      };
      const onDisk = { pid: payload.pid, startedAt: payload.startedAt, bootEpoch: payload.bootEpoch, token: payload.token };
      createLockFile(onDisk);
      try { payload.ino = statSync(LOCK_FILE).ino; } catch { payload.ino = null; }
      lockOwned = payload;
      lockDepth = 1;
      return;
    } catch (err) {
      if (!err || err.code !== "EEXIST") throw err;
      const read = readLockFile();
      const holder = read.value;
      if (read.absent) {
        // It was released between our failed create and this read: try again
        // immediately. Nothing to report — this is a lock doing its job.
        continue;
      }
      if (!holder) {
        // Created but not yet filled in. Give the creator time to finish before
        // deciding it is a corpse — otherwise two writers both "reclaim" a lock
        // that was held the entire time.
        const age = read.mtimeMs === null ? Infinity : Date.now() - read.mtimeMs;
        if (age < 2000) {
          if (Date.now() >= deadline) throw storeBusyError(null);
          sleepSync(Math.min(25, 2 + (Date.now() % 7)));
          continue;
        }
        if (reclaimLock(null, "the lock file was unreadable for over 2 s")) continue;
      } else if (!lockHolderAlive(holder)) {
        const why = `pid ${holder ? holder.pid : "?"} is gone or predates this boot`;
        if (reclaimLock(holder, why)) continue;
      }
      if (Date.now() >= deadline) throw storeBusyError(holder);
      sleepSync(Math.min(25, 2 + (Date.now() % 7)));
    }
  }
}

function storeBusyError(holder) {
  const who = holder ? `pid ${holder.pid} since ${holder.startedAt ?? "unknown"}` : "a writer that did not identify itself";
  return Object.assign(
    new Error(
      `another Quasnooze writer (${who}) is using ${DATA}; waited ${lockTimeoutMs()} ms. ` +
        `Nothing was written. If that process is stuck, delete ${LOCK_FILE}; to wait longer, raise QUASNOOZE_LOCK_TIMEOUT_MS.`,
    ),
    { code: "ESTOREBUSY", holder },
  );
}

function releaseLock() {
  if (lockDepth > 1) {
    lockDepth -= 1;
    return;
  }
  lockDepth = 0;
  const owned = lockOwned;
  lockOwned = null;
  if (!owned) return;
  // The inode is the lock's identity: if someone reclaimed our lock while we
  // held it (a pid we could not see, a recycled lock), the file on disk is
  // theirs and deleting it would hand two writers the same section.
  try {
    const current = statSync(LOCK_FILE);
    if (owned.ino === null || current.ino === owned.ino) unlinkSync(LOCK_FILE);
  } catch { /* already released or reclaimed: nothing of ours to delete */ }
}

/**
 * Run `fn` while holding the data directory's writer lock.
 *
 * Re-entrant within a process: an operation that spans stores (a task save that
 * updates a reminder) takes the lock once, not twice. Nested calls are the norm
 * here, not an accident.
 */
export function withStoreLock(fn, { label = "write" } = {}) {
  acquireLockSync(label);
  try {
    return fn();
  } finally {
    releaseLock();
  }
}

/** What the writer lock looks like right now — for `quasnooze doctor` and the census. */
export function storeLockState() {
  const { value: holder } = readLockFile();
  return {
    lockFile: LOCK_FILE,
    held: Boolean(holder),
    ours: Boolean(holder && lockOwned && holder.token === lockOwned.token),
    holder: holder ? { pid: holder.pid, startedAt: holder.startedAt ?? null, label: holder.label ?? null, stale: !lockHolderAlive(holder) } : null,
    timeoutMs: lockTimeoutMs(),
  };
}

/** Content hash of a store, used as its version for a compare-and-set write. */
function versionOfText(text) {
  return text === null ? null : createHash("sha1").update(text).digest("hex");
}

function currentVersion(path) {
  try {
    return versionOfText(readFileSync(path, "utf8"));
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function decodeStoreText(path, text) {
  if (looksLikeTruncatedEnvelope(text)) {
    throw new StoreDecryptionError(
      "STORE_ENVELOPE_CORRUPT",
      `Encrypted store "${storeLabelFor(path, DATA)}" is truncated or corrupted; refusing to treat it as empty.`,
    );
  }
  const parsed = JSON.parse(text);
  if (isEncryptedEnvelope(parsed)) {
    const { key } = resolveStateKey({ dataDir: DATA, create: false });
    const plaintext = decryptPayload(parsed, { key, storeLabel: storeLabelFor(path, DATA) });
    return JSON.parse(plaintext);
  }
  return parsed;
}

/**
 * Read a file and the version it was read at, so a later write can prove
 * nothing changed in between.
 */
export function readVersioned(path, fallback) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return { value: fallback, version: null };
    throw err;
  }
  try {
    return { value: decodeStoreText(path, text), version: versionOfText(text) };
  } catch (err) {
    if (err instanceof StoreDecryptionError) throw err;
    quarantine(path, err);
    return { value: fallback, version: versionOfText(text), unreadable: true };
  }
}

/**
 * Write only if the file still holds the version the caller read.
 *
 * `expected` of `undefined` means "I did not read it, just write" — the
 * explicit opt-out, not the default. A stale write throws `ESTALE` before
 * anything reaches disk, so the caller can re-read and retry instead of
 * silently dropping the other writer's record.
 */
export function writeVersioned(path, text, expected, options = {}) {
  const target = resolve(String(path));
  if (!isInside(resolve(DATA), target)) {
    throw new Error(`refusing to write outside the data directory: ${target}`);
  }
  if (expected !== undefined) {
    const current = currentVersion(target);
    if (current !== expected) {
      throw Object.assign(
        new Error(`${basename(target)} changed since it was read (expected ${String(expected).slice(0, 8)}, found ${String(current).slice(0, 8)}); refusing to overwrite`),
        { code: "ESTALE", path: target },
      );
    }
  }
  atomicWrite(target, text, { validated: true, ...options });
}

/**
 * Read-modify-write with a bounded retry, holding the writer lock.
 *
 * `mutate` receives the current value and returns the next one (or `undefined`
 * to write nothing — a validation refusal, not an error). If another writer
 * lands between our read and our write, the CAS refuses and we try again with
 * the fresh value, up to `attempts` times. When the budget runs out the caller
 * gets an error naming the store; it never gets a silent overwrite.
 */
export function mutateJson(path, fallback, mutate, { serialize = (v) => JSON.stringify(v), attempts = 6, label = basename(String(path)) } = {}) {
  return withStoreLock(() => {
    for (let attempt = 1; ; attempt += 1) {
      const { value, version } = readVersioned(path, fallback);
      const next = mutate(value, attempt);
      if (next === undefined) return value;
      try {
        writeVersioned(path, serialize(next), version);
        return next;
      } catch (err) {
        if (!err || err.code !== "ESTALE") throw err;
        if (attempt >= attempts) {
          throw Object.assign(
            new Error(`${label} kept changing under this process (${attempts} attempts); nothing was written. Retry, or check whether another Quasnooze process is stuck.`),
            { code: "ESTALEEXHAUSTED", path: String(path) },
          );
        }
        sleepSync(2 * attempt);
      }
    }
  }, { label });
}

/* ─────────────────── retention, archive, and honest failure ────────────── */

/**
 * Caps on the stores that grow without a natural end.
 *
 * A cap bounds two real costs: the full-file rewrite on every save, and the
 * size of the payload a model is ever handed. Neither is a reason to delete
 * someone's data, so a record that falls off the end is appended to
 * `data/archive/<store>.jsonl` before the store shrinks (issue #319). When the
 * archive cannot be written the save fails and the store keeps everything,
 * because an unrecorded eviction is a deletion.
 */
export const RETENTION = Object.freeze({
  tasks: Object.freeze({
    file: "tasks.json",
    cap: 100,
    keepOldest: true, // the live queue keeps the newest work; older work is archived
    reason: "one full-file rewrite per save, and the model only ever needs the active queue",
  }),
  reminders: Object.freeze({
    file: "reminders.json",
    cap: 500,
    keepOldest: false, // reminders are appended in time order; the oldest are the ones to retire
    pretty: true, // the shape this file has always had on disk
    reason: "past-due reminders would otherwise accumulate forever",
  }),
});

const ARCHIVE_DIR = join(DATA, "archive");

/** One-shot, per-process records of anything that changed the user's data. */
const notices = [];
export function takeStoreNotices() {
  return notices.splice(0, notices.length);
}
function notice(entry) {
  // Coalesce repeated evictions of the same store while the notices are still
  // undrained: one line for the user, not one per record and not one per save.
  if (entry.kind === "evicted") {
    const open = notices.find((n) => n.kind === "evicted" && n.store === entry.store);
    if (open) {
      open.count += entry.count;
      open.at = new Date().toISOString();
      return;
    }
  }
  notices.push({ at: new Date().toISOString(), ...entry });
}

function archivePath(store) {
  return join(ARCHIVE_DIR, `${store}.jsonl`);
}

/**
 * Append evicted records to the archive, one JSON object per line.
 *
 * O_APPEND + fsync, and deliberately allowed to throw: if this fails, the
 * caller must not shrink the store. Silent data loss is the bug this function
 * exists to prevent, so it fails the save rather than the promise.
 */
function appendArchive(store, records) {
  if (!records.length) return null;
  mkdirSync(ARCHIVE_DIR, { recursive: true, mode: 0o700 });
  const path = archivePath(store);
  const stamp = new Date().toISOString();
  const lines = records.map((record) => JSON.stringify({ archivedAt: stamp, record })).join("\n") + "\n";
  const fd = openSync(path, "a", 0o600);
  try {
    writeFileSync(fd, lines, "utf8");
    try {
      fsyncSync(fd);
    } catch {
      // Some filesystems refuse to fsync a directory-backed append; the data
      // is still written, and the store is not shrunk until it is.
    }
  } finally {
    closeSync(fd);
  }
  return path;
}

/**
 * Apply a store's retention policy to `records` and write the survivors.
 *
 * Under the cap this is the write it always was. Over it, the evicted slice is
 * appended to the archive *before* the store shrinks — and if that append
 * fails, the whole save fails and the store keeps everything, because an
 * unrecorded eviction is a deletion (issue #319).
 *
 * The write goes through `mutateJson`, so it is also compare-and-set: a record
 * set built on a stale read is refused and the read-modify-write is retried
 * rather than applied over another process's work (issue #320).
 */
function mutateRetained(store, mutate) {
  const policy = RETENTION[store];
  const file = join(DATA, policy.file);
  const archivedThisCall = new Set();
  return mutateJson(
    file,
    [],
    (records) => {
      const list = Array.isArray(records) ? records.filter(Boolean) : [];
      const next = mutate(list.slice());
      if (next === undefined || !Array.isArray(next)) return undefined;
      if (next.length <= policy.cap) return next;

      const over = next.length - policy.cap;
      const evicted = policy.keepOldest ? next.slice(policy.cap) : next.slice(0, over);
      const kept = policy.keepOldest ? next.slice(0, policy.cap) : next.slice(over);

      // A retry re-reads and may see the same overflow again; a record is
      // archived once per call, not once per attempt.
      const fresh = evicted.filter((record) => {
        const key = record && typeof record === "object" ? record.id : JSON.stringify(record);
        return !archivedThisCall.has(key);
      });
      if (fresh.length) {
        appendArchive(store, fresh);
        for (const record of fresh) {
          archivedThisCall.add(record && typeof record === "object" ? record.id : JSON.stringify(record));
        }
      }
      notice({ kind: "evicted", store, count: evicted.length, cap: policy.cap, archive: archivePath(store) });
      return kept;
    },
    { label: store, serialize: policy.pretty ? (value) => JSON.stringify(value, null, 2) : (value) => JSON.stringify(value) },
  );
}

/**
 * Preserve a file we cannot parse, instead of treating it as absent.
 *
 * The old reader returned its fallback on *any* error, so a truncated
 * tasks.json read back as "no tasks" and the next save wrote that emptiness to
 * disk. The bytes are copied aside and reported; callers still get their
 * fallback so the product stays usable.
 */
function quarantine(path, err) {
  // Copy, never move. Several stores (memory, personas) already refuse to save
  // over an unreadable file, and renaming it out from under them would turn
  // "I cannot read this" into "there was never anything here". The original
  // stays exactly where it is; a dated copy is added beside it and reported.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const savedAs = `${path}.corrupt-${stamp}`;
  let preserved = false;
  try {
    if (lstatSync(path).isFile()) {
      copyFileSync(path, savedAs);
      chmodSync(savedAs, 0o600);
      preserved = true;
    }
  } catch {
    // A locked or vanished file still gets reported; nothing is renamed.
  }
  notice({
    kind: "corrupt",
    path,
    preserved,
    savedAs: preserved ? savedAs : null,
    error: String((err && err.message) || err || "unreadable").slice(0, 200),
  });
  return preserved ? savedAs : null;
}

function readJson(path, fallback) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    // Absent is normal: a store is created by its first write. Anything else
    // (permissions, a directory where a file should be) is worth reporting.
    if (err && err.code !== "ENOENT") {
      // A directory or a permission problem is not corruption of a store we
      // own; report it without pretending the bytes are ours to copy.
      if (err.code !== "EISDIR" && err.code !== "EACCES" && err.code !== "EPERM") quarantine(path, err);
      else notice({ kind: "unreadable", path, error: String(err.message).slice(0, 200) });
    }
    return fallback;
  }
  try {
    return decodeStoreText(path, text);
  } catch (err) {
    if (err instanceof StoreDecryptionError) throw err;
    quarantine(path, err);
    return fallback;
  }
}

/**
 * Parsed-file cache, keyed by absolute path.
 *
 * Every entry is handed out as a deep copy, so a caller that mutates what it
 * read cannot corrupt the cache for the next caller — the same guarantee the
 * old read-every-time behaviour gave for free.
 */
const MAX_CACHE_ENTRIES = 128;
const cache = new Map();

function cacheSet(path, value) {
  if (cache.has(path)) cache.delete(path);
  cache.set(path, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function readCached(path, fallback) {
  if (cache.has(path)) {
    const hit = cache.get(path);
    cache.delete(path);
    cache.set(path, hit);
    return structuredClone(hit);
  }
  const parsed = readJson(path, fallback);
  cacheSet(path, parsed);
  return structuredClone(parsed);
}

/** Called by every writer so the next reader sees what was just written. */
function writeCached(path, value, text, options = { validated: true }) {
  atomicWrite(path, text, options);
  cacheSet(path, value);
}

export function invalidate(path) {
  if (path) cache.delete(path);
  else cache.clear();
}

/** Bounded, non-sensitive store diagnostics (counts only, zero user content). */
export function getStoreDiagnostics() {
  return {
    cacheEntries: cache.size,
    cacheLimit: MAX_CACHE_ENTRIES,
    sessionIndexEntries: sessionIndex.size,
    referentSessions: sessionReferents.size,
    sessionDeleteListeners: sessionDeleteListeners.size,
  };
}

/* ───────────────────────────── memory (facts) ──────────────────────────── */

const MEMORY_FILE = join(DATA, "memory.json");

// Read without silently overwriting corrupt or future-version state. Invalid
// individual records are retained on disk but excluded from recall.
function memoryState() {
  const raw = readCached(MEMORY_FILE, null);
  if (raw === null && !existsSync(MEMORY_FILE)) return { version: MEMORY_VERSION, facts: [], profile: {}, updatedAt: null };
  return migrateMemory(raw);
}
const emptyMemory = () => ({ version: MEMORY_VERSION, facts: [], profile: {}, updatedAt: null });

/**
 * Read-modify-write for memory, under the writer lock and a content check.
 *
 * Memory was the worst case of the lost update: `remember()` built its next
 * state from the in-process cache, so a fact added by the CLI while the panel
 * was running could be overwritten by the panel's stale copy — the cache is an
 * optimisation, and it was being trusted as the truth. The mutation now re-reads
 * the file, and the write is refused if the file changed under it (issue #320).
 */
function mutateMemory(mutate, { attempts = 6 } = {}) {
  return withStoreLock(() => {
    for (let attempt = 1; ; attempt += 1) {
      const { value, version } = readVersioned(MEMORY_FILE, null);
      const absent = value === null && !existsSync(MEMORY_FILE);
      const state = absent ? emptyMemory() : migrateMemory(value); // throws on malformed/unsupported, as before
      const next = mutate(state);
      if (next === undefined) return state;

      // Back up the exact original once, before the first legacy migration.
      // Never overwrite an existing backup: it may be the owner's only
      // rollback copy.
      if (!absent && value && value.version !== MEMORY_VERSION) {
        const backup = MEMORY_FILE + ".v1.bak";
        try { copyFileSync(MEMORY_FILE, backup, constants.COPYFILE_EXCL); chmodSync(backup, 0o600); }
        catch (err) { if (err.code !== "EEXIST") throw err; }
      }
      next.version = MEMORY_VERSION;
      next.updatedAt = new Date().toISOString();
      const text = JSON.stringify(next, null, 2);
      try {
        writeVersioned(MEMORY_FILE, text, version);
      } catch (err) {
        if (!err || err.code !== "ESTALE") throw err;
        if (attempt >= attempts) {
          throw Object.assign(
            new Error(`memory.json kept changing under this process (${attempts} attempts); nothing was written. Retry, or check whether another Quasnooze process is stuck.`),
            { code: "ESTALEEXHAUSTED", path: MEMORY_FILE },
          );
        }
        sleepSync(2 * attempt);
        continue;
      }
      cacheSet(MEMORY_FILE, structuredClone(next));
      return next;
    }
  }, { label: "memory" });
}

/** Scope comes from trusted local configuration or an owner-only caller. */
export function loadMemory({ scope = config.memoryScope } = {}) {
  const selected = memoryScope(scope);
  let state;
  try { state = memoryState(); }
  catch { return { facts: [], profile: {}, updatedAt: null, warning: "memory.json is malformed or unsupported; it was not changed." }; }
  return { ...state, facts: state.facts.filter(f => validFact(f) && f.scope === selected && !f.supersededBy), profile: state.profile || {}, updatedAt: state.updatedAt || null };
}
/** Full owner export, including other scopes and correction history. */
export function exportMemory() { return memoryState(); }

// Existing profile updates must not replace hidden scopes or correction history.
export function saveMemory(memory) {
  const profile = memory && typeof memory === "object" ? memory.profile || {} : {};
  mutateMemory((state) => {
    state.profile = profile;
    return state;
  });
  return loadMemory();
}

export function remember(text, tag = "general", { scope = config.memoryScope, source } = {}) {
  const selected = memoryScope(scope);
  const clean = String(text || "").trim().slice(0, 500);
  if (!clean) return loadMemory({ scope: selected });
  mutateMemory((state) => {
    const duplicate = state.facts.some(
      (f) => validFact(f) && f.scope === selected && !f.supersededBy && f.text.toLowerCase() === clean.toLowerCase(),
    );
    if (duplicate) return undefined; // already known: nothing to write, nothing to lose
    state.facts.push(createFact(clean, tag, selected, source));
    return state;
  });
  return loadMemory({ scope: selected });
}

/** Replace one active fact, keeping its provenance and linking its history. */
export function correctMemory(id, text, { scope = config.memoryScope, source, tag } = {}) {
  const selected = memoryScope(scope);
  let replacement = null;
  mutateMemory((state) => {
    const original = state.facts.find((f) => validFact(f) && f.scope === selected && f.id === id && !f.supersededBy);
    if (!original) return undefined;
    replacement = createFact(text, tag === undefined ? original.tag : tag, selected, source);
    original.supersededBy = replacement.id;
    state.facts.push(replacement);
    return state;
  });
  if (!replacement) throw new Error('Active fact not found in this scope.');
  return replacement;
}

export function forget(text, { scope = config.memoryScope } = {}) {
  const selected = memoryScope(scope);
  const needle = String(text || '').trim().toLowerCase();
  if (!needle) return { memory: loadMemory({ scope: selected }), removed: 0 };
  // Delete the complete correction chain, including stale versions, if any
  // member matches. Never touch another scope or opaque malformed records.
  let removed = 0;
  mutateMemory((state) => {
    const records = state.facts.filter((f) => validFact(f) && f.scope === selected);
    const ids = new Set(records.filter((f) => f.text.toLowerCase().includes(needle)).map((f) => f.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of records) if (f.supersededBy && (ids.has(f.id) || ids.has(f.supersededBy))) {
        if (!ids.has(f.id)) { ids.add(f.id); changed = true; }
        if (!ids.has(f.supersededBy)) { ids.add(f.supersededBy); changed = true; }
      }
    }
    removed = records.filter((f) => ids.has(f.id)).length;
    if (!removed) return undefined;
    state.facts = state.facts.filter((f) => !(validFact(f) && f.scope === selected && ids.has(f.id)));
    return state;
  });
  return { memory: loadMemory({ scope: selected }), removed };
}

/* ──────────────────────────── sessions (chats) ─────────────────────────── */

const SESSIONS = join(DATA, "sessions");

/**
 * A session id comes straight off an HTTP request, so it is the one piece of
 * user input that decides a file path. Allowlist the shape, refuse anything
 * that could walk out of `data/sessions`, then assert the result really is
 * inside it — belt, braces, and a check that does not depend on my regex being
 * perfect forever.
 */
export function sessionPath(id) {
  const raw = String(id ?? "");
  const safe = raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100).replace(/^\.+/, "_");
  const file = join(SESSIONS, `${safe}.json`);
  if (!resolve(file).startsWith(resolve(SESSIONS) + sep)) {
    throw new Error("invalid session id");
  }
  return file;
}

/** Search persisted user/assistant turns, never the stale parsed-file cache.
 * Literal, case-insensitive substring search; newest message timestamp first.
 * Empty queries return before any filesystem access. No query becomes a path.
 * Root/file symlinks are refused; O_NOFOLLOW guards the final component when
 * supported. Like the rest of this store, this is not a sandbox against a local
 * process concurrently replacing parent directories.
 */
export function searchSessions(query, { limit = 10 } = {}) {
  if (typeof query !== "string" || !query.trim()) return [];
  const needle = query.trim().toLowerCase();
  if (needle.length > 1000) return [];
  const count = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.floor(limit))) : 10;
  let root, entries;
  try {
    if (!lstatSync(SESSIONS).isDirectory()) return [];
    root = realpathSync(SESSIONS);
    entries = readdirSync(SESSIONS, { withFileTypes: true });
  } catch { return []; }
  const hits = [];
  // Stable ordering for equal/missing timestamps, independent of filesystem order.
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (!entry.isFile() || !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}\.json$/.test(entry.name)) continue;
    const file = join(SESSIONS, entry.name);
    let fd;
    try {
      fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
      const info = fstatSync(fd);
      // Validate the opened descriptor, not a pre-open path check. On platforms
      // without O_NOFOLLOW, reject links after opening and before reading bytes.
      const current = lstatSync(file);
      if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || dirname(realpathSync(file)) !== root) continue;
      const maxBytes = 2 * 1024 * 1024;
      if (!info.isFile() || info.size > maxBytes) continue;
      const buffer = Buffer.alloc(maxBytes + 1);
      let size = 0, n;
      while (size < buffer.length && (n = readSync(fd, buffer, size, buffer.length - size, null))) size += n;
      if (size > maxBytes) continue;
      const session = JSON.parse(buffer.subarray(0, size).toString("utf8"));
      if (!Array.isArray(session?.messages)) continue;
      // Derive identity from the confined filename, never an untrusted JSON id.
      const sessionId = entry.name.slice(0, -5);
      for (const message of session.messages) {
        if (!message || !["user", "assistant"].includes(message.role) || typeof message.content !== "string") continue;
        const at = message.content.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const text = message.content;
        const start = Math.max(0, at - 60);
        const prefix = start ? "…" : "";
        const available = 240 - prefix.length;
        let snippet = prefix + text.slice(start, start + available);
        if (start + available < text.length) snippet = snippet.slice(0, 239) + "…";
        const date = typeof message.at === "string" ? Date.parse(message.at) : NaN;
        const ts = Number.isFinite(date) ? new Date(date).toISOString() : null;
        hits.push({ sessionId, role: message.role, snippet, ts });
        hits.sort((a, b) => (b.ts === null ? -Infinity : Date.parse(b.ts)) - (a.ts === null ? -Infinity : Date.parse(a.ts)));
        if (hits.length > count) hits.length = count;
      }
    } catch { /* malformed, unreadable, deleted or replaced file: skip */ }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  return hits;
}

export function loadSession(id) {
  return readCached(sessionPath(id), { id, messages: [], createdAt: new Date().toISOString() });
}

export function saveSession(id, session) {
  session.updatedAt = new Date().toISOString();
  // Keep the tail bounded: 200 messages is plenty of context and keeps
  // the file small enough to read on a Raspberry Pi.
  if (session.messages.length > 200) session.messages = session.messages.slice(-200);
  writeCached(sessionPath(id), session, JSON.stringify(session, null, 2));
  sessionIndex.set(session.id || String(id), {
    id: session.id || String(id),
    messages: session.messages.length,
    updatedAt: session.updatedAt,
    preview: previewOf(session),
  });
  return session;
}

export function appendMessage(id, message) {
  const session = loadSession(id);
  session.messages.push({ at: new Date().toISOString(), ...message });
  return saveSession(id, session);
}

function previewOf(session) {
  const last = [...(session.messages || [])].reverse().find((m) => m.role === "user");
  return last ? String(last.content).slice(0, 80) : "—";
}

/** Sidebar metadata, built once, then maintained by saveSession(). */
const sessionIndex = new Map();
let indexBuilt = false;

export function listSessions() {
  if (!existsSync(SESSIONS)) return [];
  if (!indexBuilt) {
    // One scan at boot. After this the panel reads memory, not 200 files.
    for (const file of readdirSync(SESSIONS)) {
      if (!file.endsWith(".json")) continue;
      const full = join(SESSIONS, file);
      const s = readJson(full, null);
      if (!s) continue;
      cacheSet(full, s);
      sessionIndex.set(s.id || file.replace(/\.json$/, ""), {
        id: s.id || file.replace(/\.json$/, ""),
        messages: (s.messages || []).length,
        updatedAt: s.updatedAt || s.createdAt,
        preview: previewOf(s),
      });
    }
    indexBuilt = true;
  }
  return [...sessionIndex.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

const sessionDeleteListeners = new Set();

export function onSessionDeleted(listener) {
  if (typeof listener === "function") sessionDeleteListeners.add(listener);
  return () => sessionDeleteListeners.delete(listener);
}

export function deleteSession(id) {
  const path = sessionPath(id);
  const canonical = path.slice(SESSIONS.length + 1, -5);
  try {
    unlinkSync(path);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  cache.delete(path);
  sessionIndex.delete(String(id));
  sessionIndex.delete(canonical);
  clearReferents(id);
  for (const listener of sessionDeleteListeners) {
    try { listener(canonical, String(id)); } catch { /* listener errors must not block deletion */ }
  }
}

/* ───────────── session referents (short-lived turn context) ───────────── */

/**
 * Ephemeral per-session referents ("it", "that", "the second one", "do it
 * again"). Kept strictly in memory with a bounded TTL so nothing here ever
 * becomes long-term memory, telemetry, or part of a support bundle.
 */
export const REFERENT_TTL_MS = 10 * 60 * 1000;
const MAX_REFERENT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_REFERENT_SESSIONS = 128;
const MAX_REFERENT_FAMILIES = 12;
const MAX_REFERENT_LIST_ITEMS = 12;
const MAX_REFERENT_TEXT = 240;
const MAX_REPLAY_STRING = 400;
const REFERENT_TOKEN_RE = /^[a-zA-Z0-9_.:/-]{1,80}$/;

const sessionReferents = new Map();

function canonicalReferentSession(id) {
  if (typeof id !== "string" && typeof id !== "number") return null;
  const raw = String(id).trim();
  if (!raw) return null;
  return sessionPath(raw).slice(SESSIONS.length + 1, -5);
}

function defaultReferentSecrets(env = process.env) {
  return Object.entries(env)
    .filter(([key]) => /(?:key|token|secret|password|credential)/i.test(key))
    .map(([, value]) => value);
}

function redactReferentText(value, secrets = []) {
  let text = String(value ?? "").slice(0, 4096).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ");
  for (const secret of [...secrets].filter((v) => typeof v === "string" && v.length >= 4).sort((a, b) => b.length - a.length)) {
    for (const form of new Set([secret, encodeURIComponent(secret)])) {
      text = text.split(form).join("[REDACTED]");
    }
  }
  return text
    .replace(/\b(?:Bearer\s+)[^\s,;]{1,512}/gi, "Bearer [REDACTED]")
    .replace(/\b([\w-]{1,64})(\s*[=:]\s*)(?:"[^"\r\n]{0,512}"|'[^'\r\n]{0,512}'|[^\s,;&]{1,512})/gi, (full, key, sepText) =>
      /(?:token|secret|password|api[_-]?key|authorization)/i.test(key) ? `${key}${sepText}[REDACTED]` : full,
    )
    .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w]{8,}|github_pat_[\w]{8,})\b/g, "[REDACTED]")
    .replace(/(https?:\/\/)[^\s/:@]{1,256}:[^\s/@]{1,256}@/gi, "$1[REDACTED]@");
}

function cleanReferentToken(value) {
  const token = typeof value === "string" ? value.trim() : "";
  return REFERENT_TOKEN_RE.test(token) ? token : "";
}

function cleanReferentText(value, secrets = [], maxLen = MAX_REFERENT_TEXT) {
  if (typeof value !== "string") return "";
  const cleaned = redactReferentText(value, secrets).replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function sanitizeReplayArgsValue(value, secrets = [], depth = 0) {
  if (depth > 4) return { ok: false, value: null };
  if (value === null || typeof value === "boolean") return { ok: true, value };
  if (typeof value === "number") return Number.isFinite(value) ? { ok: true, value } : { ok: false, value: null };
  if (typeof value === "string") {
    if (value.length > MAX_REPLAY_STRING) return { ok: false, value: null };
    if (redactReferentText(value, secrets) !== value) return { ok: false, value: null };
    return { ok: true, value };
  }
  if (Array.isArray(value)) {
    if (value.length > 25) return { ok: false, value: null };
    const out = [];
    for (const item of value) {
      const next = sanitizeReplayArgsValue(item, secrets, depth + 1);
      if (!next.ok) return { ok: false, value: null };
      out.push(next.value);
    }
    return { ok: true, value: out };
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const entries = Object.entries(value);
    if (entries.length > 16) return { ok: false, value: null };
    const out = {};
    for (const [k, v] of entries) {
      if (typeof k !== "string" || !k || k.length > 64 || k === "__proto__" || k === "constructor" || k === "prototype") {
        return { ok: false, value: null };
      }
      if (v === undefined) continue;
      const next = sanitizeReplayArgsValue(v, secrets, depth + 1);
      if (!next.ok) return { ok: false, value: null };
      out[k] = next.value;
    }
    return { ok: true, value: out };
  }
  return { ok: false, value: null };
}

function pruneReferentEntry(entry, nowMs) {
  if (!entry || entry.expiresAtMs <= nowMs) return false;
  for (const [family, slot] of Object.entries(entry.targets)) {
    if (!slot || slot.expiresAtMs <= nowMs) delete entry.targets[family];
  }
  if (entry.lastAction && entry.lastAction.expiresAtMs <= nowMs) entry.lastAction = null;
  if (entry.lastList && entry.lastList.expiresAtMs <= nowMs) entry.lastList = null;
  if (entry.lastError && entry.lastError.expiresAtMs <= nowMs) entry.lastError = null;
  return Boolean(
    Object.keys(entry.targets).length > 0 ||
    entry.lastAction ||
    entry.lastList ||
    entry.lastError,
  );
}

function pruneReferentStore(nowMs) {
  for (const [key, entry] of sessionReferents) {
    if (!pruneReferentEntry(entry, nowMs)) sessionReferents.delete(key);
  }
}

function publicReferentView(entry) {
  const targets = {};
  for (const [family, slot] of Object.entries(entry.targets)) {
    targets[family] = {
      tool: slot.tool,
      target: slot.target,
      ...(slot.summary ? { summary: slot.summary } : {}),
      at: slot.at,
    };
  }
  const lastAction = entry.lastAction
    ? {
        family: entry.lastAction.family,
        tool: entry.lastAction.tool,
        ...(entry.lastAction.target ? { target: entry.lastAction.target } : {}),
        ...(entry.lastAction.summary ? { summary: entry.lastAction.summary } : {}),
        args: entry.lastAction.args,
        ...(entry.lastAction.argsWithheld ? { argsWithheld: true } : {}),
        at: entry.lastAction.at,
      }
    : null;
  const lastList = entry.lastList
    ? {
        family: entry.lastList.family,
        tool: entry.lastList.tool,
        items: entry.lastList.items,
        at: entry.lastList.at,
      }
    : null;
  const lastError = entry.lastError
    ? {
        family: entry.lastError.family,
        tool: entry.lastError.tool,
        ...(entry.lastError.target ? { target: entry.lastError.target } : {}),
        message: entry.lastError.message,
        at: entry.lastError.at,
      }
    : null;
  return structuredClone({
    sessionId: entry.sessionId,
    updatedAt: entry.updatedAt,
    expiresAt: entry.expiresAt,
    targets,
    lastAction,
    lastList,
    lastError,
  });
}

export function loadReferents(sessionId, { now = Date.now() } = {}) {
  const key = canonicalReferentSession(sessionId);
  if (!key) return null;
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const entry = sessionReferents.get(key);
  if (!entry) return null;
  if (!pruneReferentEntry(entry, nowMs)) {
    sessionReferents.delete(key);
    return null;
  }
  return publicReferentView(entry);
}

export function clearReferents(sessionId) {
  if (sessionId === undefined) {
    sessionReferents.clear();
    return;
  }
  const key = canonicalReferentSession(sessionId);
  if (key) sessionReferents.delete(key);
}

export function recordReferents(
  sessionId,
  update = {},
  { now = Date.now(), ttlMs = REFERENT_TTL_MS, secrets = defaultReferentSecrets() } = {},
) {
  const key = canonicalReferentSession(sessionId);
  if (!key || !update || typeof update !== "object") return null;
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const effectiveTtl = Number.isFinite(ttlMs)
    ? Math.max(1, Math.min(MAX_REFERENT_TTL_MS, Math.trunc(ttlMs)))
    : REFERENT_TTL_MS;
  pruneReferentStore(nowMs);

  // Referents are written only for interactive actions the user actually took.
  if (update.unattended === true || update.userInitiated === false) {
    return loadReferents(key, { now: nowMs });
  }

  let entry = sessionReferents.get(key);
  if (entry && !pruneReferentEntry(entry, nowMs)) {
    sessionReferents.delete(key);
    entry = null;
  }

  // A denied/unexecuted turn never establishes a target, list, or error; if
  // nothing executed on that turn, clear lastAction so "do it again" cannot
  // reach past the denial to repeat an older action.
  if (update.denied === true) {
    if (entry) {
      entry.lastAction = null;
      if (!pruneReferentEntry(entry, nowMs)) sessionReferents.delete(key);
    }
    return loadReferents(key, { now: nowMs });
  }

  const stampIso = new Date(nowMs).toISOString();
  const expiresAtMs = nowMs + effectiveTtl;
  const expiresIso = new Date(expiresAtMs).toISOString();

  if (!entry) {
    entry = {
      sessionId: key,
      updatedAtMs: nowMs,
      updatedAt: stampIso,
      expiresAtMs,
      expiresAt: expiresIso,
      targets: {},
      lastAction: null,
      lastList: null,
      lastError: null,
    };
  }

  let changed = false;

  // Support both `{ targets: { window: ... } }` and shorthand `{ family, tool, target }`.
  const incomingTargets =
    update.targets && typeof update.targets === "object" ? { ...update.targets } : {};
  if (update.family && update.tool && update.target) {
    incomingTargets[update.family] = {
      tool: update.tool,
      target: update.target,
      ...(update.summary ? { summary: update.summary } : {}),
    };
  }

  for (const [rawFamily, rawSlot] of Object.entries(incomingTargets)) {
    const family = cleanReferentToken(rawFamily).toLowerCase();
    if (!family || !rawSlot || typeof rawSlot !== "object") continue;
    const tool = cleanReferentToken(rawSlot.tool);
    const target = cleanReferentText(rawSlot.target, secrets);
    const summary = cleanReferentText(rawSlot.summary, secrets);
    if (!tool || !target) continue;
    entry.targets[family] = {
      tool,
      target,
      ...(summary ? { summary } : {}),
      at: stampIso,
      updatedAtMs: nowMs,
      expiresAtMs,
    };
    changed = true;
  }

  const familyKeys = Object.keys(entry.targets);
  if (familyKeys.length > MAX_REFERENT_FAMILIES) {
    familyKeys
      .sort((a, b) => (entry.targets[a]?.updatedAtMs ?? 0) - (entry.targets[b]?.updatedAtMs ?? 0))
      .slice(0, familyKeys.length - MAX_REFERENT_FAMILIES)
      .forEach((oldest) => delete entry.targets[oldest]);
  }

  if (update.clearLastAction === true || update.lastAction === null) {
    if (entry.lastAction !== null) {
      entry.lastAction = null;
      changed = true;
    }
  } else if (update.lastAction && typeof update.lastAction === "object") {
    const family = cleanReferentToken(update.lastAction.family).toLowerCase();
    const tool = cleanReferentToken(update.lastAction.tool);
    const target = cleanReferentText(update.lastAction.target, secrets);
    const summary = cleanReferentText(update.lastAction.summary, secrets);
    if (family && tool) {
      let args = null;
      let argsWithheld = Boolean(update.lastAction.argsWithheld);
      if (!argsWithheld && update.lastAction.args && typeof update.lastAction.args === "object" && !Array.isArray(update.lastAction.args)) {
        const checked = sanitizeReplayArgsValue(update.lastAction.args, secrets);
        if (checked.ok) args = checked.value;
        else argsWithheld = true;
      } else if (update.lastAction.args !== null && update.lastAction.args !== undefined) {
        argsWithheld = true;
      }
      entry.lastAction = {
        family,
        tool,
        ...(target ? { target } : {}),
        ...(summary ? { summary } : {}),
        args,
        ...(argsWithheld ? { argsWithheld: true } : {}),
        at: stampIso,
        expiresAtMs,
      };
      changed = true;
    }
  }

  if (update.lastList === null) {
    if (entry.lastList !== null) {
      entry.lastList = null;
      changed = true;
    }
  } else if (update.lastList && typeof update.lastList === "object" && Array.isArray(update.lastList.items)) {
    const family = cleanReferentToken(update.lastList.family).toLowerCase();
    const tool = cleanReferentToken(update.lastList.tool);
    const cleanedItems = [];
    for (const rawItem of update.lastList.items) {
      if (cleanedItems.length >= MAX_REFERENT_LIST_ITEMS) break;
      if (!rawItem || typeof rawItem !== "object") continue;
      const label = cleanReferentText(rawItem.label, secrets);
      const target = cleanReferentText(rawItem.target ?? rawItem.label, secrets);
      const text = cleanReferentText(rawItem.text, secrets);
      const kind = cleanReferentToken(rawItem.kind).toLowerCase();
      if (!label || !target) continue;
      cleanedItems.push({
        index: cleanedItems.length + 1,
        label,
        target,
        ...(kind ? { kind } : {}),
        ...(text ? { text } : {}),
      });
    }
    if (family && tool && cleanedItems.length > 0) {
      entry.lastList = {
        family,
        tool,
        items: cleanedItems,
        at: stampIso,
        expiresAtMs,
      };
      changed = true;
    }
  }

  if (update.lastError === null) {
    if (entry.lastError !== null) {
      entry.lastError = null;
      changed = true;
    }
  } else if (update.lastError && typeof update.lastError === "object") {
    const family = cleanReferentToken(update.lastError.family).toLowerCase();
    const tool = cleanReferentToken(update.lastError.tool);
    const target = cleanReferentText(update.lastError.target, secrets);
    const message = cleanReferentText(update.lastError.message, secrets);
    if (family && tool && message) {
      entry.lastError = {
        family,
        tool,
        ...(target ? { target } : {}),
        message,
        at: stampIso,
        expiresAtMs,
      };
      changed = true;
    }
  }

  if (!changed) {
    return loadReferents(key, { now: nowMs });
  }

  entry.updatedAtMs = nowMs;
  entry.updatedAt = stampIso;
  entry.expiresAtMs = Math.max(
    expiresAtMs,
    entry.lastAction?.expiresAtMs ?? 0,
    entry.lastList?.expiresAtMs ?? 0,
    entry.lastError?.expiresAtMs ?? 0,
    ...Object.values(entry.targets).map((slot) => slot.expiresAtMs ?? 0),
  );
  entry.expiresAt = new Date(entry.expiresAtMs).toISOString();

  if (!pruneReferentEntry(entry, nowMs)) {
    sessionReferents.delete(key);
    return null;
  }

  sessionReferents.delete(key);
  sessionReferents.set(key, entry);
  while (sessionReferents.size > MAX_REFERENT_SESSIONS) {
    let oldestKey = null;
    let oldestMs = Infinity;
    for (const [candidateKey, candidate] of sessionReferents) {
      if ((candidate.updatedAtMs ?? 0) < oldestMs) {
        oldestMs = candidate.updatedAtMs ?? 0;
        oldestKey = candidateKey;
      }
    }
    if (!oldestKey) break;
    sessionReferents.delete(oldestKey);
  }
  return publicReferentView(entry);
}

/* ─────────────────────────── reminders/timers ──────────────────────────── */

const REMINDERS_FILE = join(DATA, "reminders.json");

export function loadReminders() {
  return readJson(REMINDERS_FILE, []);
}

export function addReminder(reminder) {
  mutateRetained("reminders", (list) => {
    list.push(reminder);
    return list;
  });
  return reminder;
}

export function updateReminder(id, patch) {
  let updated = null;
  mutateRetained("reminders", (list) => {
    const index = list.findIndex((r) => r.id === id);
    if (index === -1) return undefined;
    list[index] = { ...list[index], ...patch };
    updated = list[index];
    return list;
  });
  return updated;
}

export function removeReminder(id) {
  let removed = 0;
  mutateRetained("reminders", (list) => {
    const next = list.filter((r) => r.id !== id);
    removed = list.length - next.length;
    return next;
  });
  return removed;
}

export function pendingReminders() {
  // `enabled !== false`: rows restored from a backup arrive disabled (F10b) —
  // the data survives a reinstall, but nothing fires until the owner
  // deliberately re-enables it.
  return loadReminders().filter((r) => !r.fired && !r.cancelled && r.enabled !== false);
}

/* ──────────────────────── schedules (unattended runs) ──────────────────── */

const SCHEDULES_FILE = join(DATA, "schedules.json");

export function loadSchedules() {
  const list = readJson(SCHEDULES_FILE, []);
  return Array.isArray(list) ? list : [];
}

function writeSchedules(list) {
  writeCached(SCHEDULES_FILE, list.slice(0, 50), JSON.stringify(list.slice(0, 50), null, 2));
  return list;
}

export function saveSchedule(schedule) {
  const list = loadSchedules();
  const index = list.findIndex((s) => s.id === schedule.id);
  if (index === -1) list.push(schedule);
  else list[index] = schedule;
  writeSchedules(list);
  return schedule;
}

export function updateSchedule(id, patch) {
  const list = loadSchedules();
  const index = list.findIndex((s) => s.id === id);
  if (index === -1) return null;
  list[index] = { ...list[index], ...patch };
  writeSchedules(list);
  return list[index];
}

export function removeSchedule(id) {
  const list = loadSchedules();
  const next = list.filter((s) => s.id !== id);
  writeSchedules(next);
  return list.length - next.length;
}

/* ─────────────────────────── tasks (agent queue) ───────────────────────── */

const TASKS_FILE = join(DATA, "tasks.json");

export function loadTasks() {
  return readJson(TASKS_FILE, []);
}

export function saveTask(task) {
  mutateRetained("tasks", (tasks) => {
    const i = tasks.findIndex((t) => t.id === task.id);
    if (i === -1) tasks.unshift(task);
    else tasks[i] = task;
    return tasks;
  });
  return task;
}

export function updateTask(id, mutator) {
  let updated = null;
  mutateRetained("tasks", (tasks) => {
    const i = tasks.findIndex((t) => t.id === String(id));
    if (i === -1) return undefined;
    const next = mutator({ ...tasks[i] });
    if (!next) return undefined;
    tasks[i] = next;
    updated = next;
    return tasks;
  });
  return updated;
}

export function deleteTask(id) {
  let removed = 0;
  mutateRetained("tasks", (tasks) => {
    const next = tasks.filter((t) => t.id !== id);
    removed = tasks.length - next.length;
    return next;
  });
  return removed;
}

/* ──────────────────────── voice calibration profile ────────────────────── */

const VOICE_CALIBRATION_FILE = join(DATA, "voice-calibration.json");

export function loadVoiceCalibration() {
  return readJson(VOICE_CALIBRATION_FILE, null);
}

export function saveVoiceCalibration(profile) {
  atomicWrite(VOICE_CALIBRATION_FILE, JSON.stringify(profile, null, 2));
  return profile;
}

/* ─────────────────────────── onboarding state ───────────────────────────── */

const ONBOARDING_FILE = join(DATA, "onboarding.json");

export function loadOnboardingState() {
  return readJson(ONBOARDING_FILE, null);
}

export function saveOnboardingState(state) {
  atomicWrite(ONBOARDING_FILE, JSON.stringify(state, null, 2));
  return state;
}

/* ───────────────────────────── UI settings ──────────────────────────────── */

const SETTINGS_FILE = join(DATA, "settings.json");

export function loadSettings() {
  const raw = readJson(SETTINGS_FILE, null);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

export function saveSettings(settings) {
  const next = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
  atomicWrite(SETTINGS_FILE, JSON.stringify(next, null, 2));
  return next;
}

/* ───────────────────────── document library state ───────────────────────── */

const DOCUMENT_LIBRARY_FILE = join(DATA, "documents-library.json");

export function loadDocumentLibrary() {
  return readJson(DOCUMENT_LIBRARY_FILE, null);
}

export function saveDocumentLibrary(state) {
  atomicWrite(DOCUMENT_LIBRARY_FILE, JSON.stringify(state), { validated: true });
  return state;
}

/* ───────────────────────── file organizer state ─────────────────────────── */

const FILE_ORGANIZE_FILE = join(DATA, "file-organize.json");

export function loadOrganizeState() {
  return readJson(FILE_ORGANIZE_FILE, null);
}

export function saveOrganizeState(state) {
  atomicWrite(FILE_ORGANIZE_FILE, JSON.stringify(state), { validated: true });
  return state;
}

/* ─────────────────────── workflow studio state ──────────────────────────── */

const WORKFLOWS_FILE = join(DATA, "workflows.json");

export function loadWorkflowsState() {
  return readJson(WORKFLOWS_FILE, null);
}

export function saveWorkflowsState(state) {
  atomicWrite(WORKFLOWS_FILE, JSON.stringify(state), { validated: true });
  return state;
}

/* ─────────────────── file-action journal (the undo record) ────────────── */

/**
 * One entry per mutation, written through this store like everything else
 * that reaches disk: atomic, inside data/, JSON that parses back.
 *
 * The journal is what makes `move_path` / `rename_path` / `trash_path`
 * honest: a mutation with no record is a promise, and this product does not
 * make promises about files. Entries are written *ahead* of the rename with
 * status "pending" and updated to "applied" or "failed" after it lands, so a
 * crash between the two states leaves a record that says "unknown" rather
 * than a gap that says "nothing happened".
 *
 *   id, batchId   one batch = one approved plan; undo reverses a whole batch
 *   kind          "apply" (a file action) or "undo" (a reversal of one)
 *   action        move | rename | trash
 *   source        where the bytes were before
 *   destination   where they are after
 *   status        pending → applied | failed; applied → undone by a reversal
 *   turnId        which assistant turn performed it (null when run directly)
 */
const FILE_JOURNAL = join(DATA, "file-journal.json");
const JOURNAL_MAX_ENTRIES = 500;

const JOURNAL_ACTIONS = new Set(["move", "rename", "trash"]);
const JOURNAL_KINDS = new Set(["apply", "undo"]);
const JOURNAL_STATUSES = new Set(["pending", "applied", "failed", "undone"]);

function validJournalEntry(entry) {
  return Boolean(entry) && typeof entry === "object" && !Array.isArray(entry) &&
    typeof entry.id === "string" && entry.id.length > 0 && entry.id.length <= 80 &&
    typeof entry.batchId === "string" && entry.batchId.length > 0 && entry.batchId.length <= 80 &&
    JOURNAL_KINDS.has(entry.kind) && JOURNAL_ACTIONS.has(entry.action) &&
    typeof entry.source === "string" && entry.source.length <= 4096 &&
    typeof entry.destination === "string" && entry.destination.length <= 4096 &&
    JOURNAL_STATUSES.has(entry.status) &&
    typeof entry.at === "string" && entry.at.length <= 40 &&
    (entry.turnId == null || (typeof entry.turnId === "string" && entry.turnId.length <= 80));
}

export function loadFileJournal() {
  const list = readJson(FILE_JOURNAL, []);
  if (!Array.isArray(list)) return [];
  return list.filter(validJournalEntry);
}

/** Append entries (write-ahead or completed) and return the stored list. */
export function appendFileJournal(entries) {
  const clean = (Array.isArray(entries) ? entries : [entries]).filter(validJournalEntry);
  if (!clean.length) return loadFileJournal();
  return mutateJson(
    FILE_JOURNAL,
    [],
    (current) => {
      const list = Array.isArray(current) ? current.filter(validJournalEntry) : [];
      return [...list, ...clean].slice(-JOURNAL_MAX_ENTRIES);
    },
    { label: "file-journal" },
  );
}

/** Patch one entry by id; refuses a patch that would make it invalid. */
export function updateFileJournalEntry(id, patch) {
  let merged = null;
  mutateJson(
    FILE_JOURNAL,
    [],
    (current) => {
      const list = Array.isArray(current) ? current.filter(validJournalEntry) : [];
      const index = list.findIndex((entry) => entry.id === id);
      if (index === -1) return undefined;
      const next = { ...list[index], ...(patch && typeof patch === "object" ? patch : {}) };
      if (!validJournalEntry(next)) return undefined;
      list[index] = next;
      merged = next;
      return list;
    },
    { label: "file-journal" },
  );
  return merged;
}

/**
 * Atomically patch multiple journal entries in a single fsynced write.
 * If any targeted entry is missing or becomes invalid, nothing is written.
 */
export function updateFileJournalEntries(updates) {
  if (!Array.isArray(updates) || updates.length === 0) return { ok: true, updated: [] };
  let outcome = { ok: false, updated: [] };
  mutateJson(
    FILE_JOURNAL,
    [],
    (current) => {
      const list = Array.isArray(current) ? current.filter(validJournalEntry) : [];
      const indexById = new Map(list.map((entry, idx) => [entry.id, idx]));
      const staged = [];
      for (const item of updates) {
        if (!item || typeof item.id !== "string") return undefined;
        const idx = indexById.get(item.id);
        if (idx === undefined) return undefined;
        const merged = { ...list[idx], ...(item.patch && typeof item.patch === "object" ? item.patch : {}) };
        if (!validJournalEntry(merged)) return undefined;
        staged.push({ idx, merged });
      }
      for (const { idx, merged } of staged) list[idx] = merged;
      outcome = { ok: true, updated: staged.map((stage) => stage.merged) };
      return list;
    },
    { label: "file-journal" },
  );
  return outcome;
}

/* ─────────────────── saved style personas (not security policy) ───────── */
const PERSONAS_FILE = join(DATA, 'personas.json');
const emptyPersonas = () => ({ version: 1, personas: [], selections: [] });
function personaName(value) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(value) || value === 'default') throw new Error('Use a lowercase persona name (1–40 letters/digits/_/-), other than default.');
  return value;
}
function personaSession(id) {
  // Same identity as the session store, not a second namespace with aliases.
  return sessionPath(id).slice(SESSIONS.length + 1, -5);
}
function validPersonaState(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.personas) || !Array.isArray(value.selections) || value.personas.length > 50 || value.selections.length > 1000 || Object.keys(value).some(k => !['version','personas','selections'].includes(k))) return false;
  const names = new Set(), sessions = new Set();
  for (const p of value.personas) {
    if (!p || typeof p !== 'object' || Object.keys(p).some(k => !['name','instructions'].includes(k))) return false;
    try { personaName(p.name); } catch { return false; }
    if (names.has(p.name) || typeof p.instructions !== 'string' || !p.instructions.trim() || p.instructions.length > 2000) return false;
    names.add(p.name);
  }
  for (const s of value.selections) {
    if (!s || typeof s.sessionId !== 'string' || s.sessionId !== personaSession(s.sessionId) || !names.has(s.name) || sessions.has(s.sessionId) || Object.keys(s).some(k => !['sessionId','name'].includes(k))) return false;
    sessions.add(s.sessionId);
  }
  return true;
}
export function loadPersonas({ strict = false } = {}) {
  // Reload this small bounded registry: CLI/other processes can update presets.
  const value = readJson(PERSONAS_FILE, null);
  if (value === null && !existsSync(PERSONAS_FILE)) return emptyPersonas();
  if (validPersonaState(value)) return value;
  if (strict) throw new Error('personas.json is malformed or unsupported; repair/back it up before editing. It was not overwritten.');
  return { ...emptyPersonas(), warning: 'personas.json is malformed or unsupported; default persona is in use.' };
}
function savePersonaState(state) {
  if (!validPersonaState(state)) throw new Error('Invalid persona library.');
  writeCached(PERSONAS_FILE, structuredClone(state), JSON.stringify(state, null, 2));
  return state;
}
export function savePersona(name, instructions) {
  personaName(name);
  if (typeof instructions !== 'string' || !instructions.trim() || instructions.length > 2000) throw new Error('Persona instructions must contain 1–2000 characters.');
  const state = loadPersonas({ strict: true });
  const index = state.personas.findIndex(p => p.name === name);
  const preset = { name, instructions: instructions.trim() };
  if (index < 0) state.personas.push(preset); else state.personas[index] = preset;
  savePersonaState(state); return structuredClone(preset);
}
export function selectPersona(sessionId, name) {
  if (name !== 'default') personaName(name);
  const state = loadPersonas({ strict: true });
  if (name !== 'default' && !state.personas.some(p => p.name === name)) throw new Error('Persona not found. Use /persona list.');
  const id = personaSession(sessionId);
  state.selections = state.selections.filter(s => s.sessionId !== id);
  if (name !== 'default') state.selections.push({sessionId:id,name});
  savePersonaState(state); return name;
}
export function activePersona(sessionId) {
  const state = loadPersonas();
  const selection = state.selections.find(s => s.sessionId === personaSession(sessionId));
  return state.personas.find(p => p.name === selection?.name) || null;
}
export function removePersona(name) {
  personaName(name); const state = loadPersonas({ strict:true });
  if (!state.personas.some(p => p.name === name)) throw new Error('Persona not found.');
  state.personas = state.personas.filter(p => p.name !== name);
  state.selections = state.selections.filter(s => s.name !== name);
  savePersonaState(state);
}

/* ────────────────────────────── storage census ──────────────────────────── */

/**
 * Every store this module owns, as a census row. `kind` decides how a record
 * count is read out of a file whose shape differs per store.
 */
export const STORAGE_STORES = Object.freeze({
  tasks: { file: "tasks.json", kind: "array" },
  reminders: { file: "reminders.json", kind: "array" },
  schedules: { file: "schedules.json", kind: "array" },
  "file-journal": { file: "file-journal.json", kind: "array" },
  memory: { file: "memory.json", kind: "facts" },
  personas: { file: "personas.json", kind: "personas" },
  documents: { file: "documents-library.json", kind: "document" },
  workflows: { file: "workflows.json", kind: "document" },
  onboarding: { file: "onboarding.json", kind: "document" },
  "voice-calibration": { file: "voice-calibration.json", kind: "document" },
});

const TIME_KEYS = ["createdAt", "updatedAt", "at", "dueAt", "when", "ts", "time", "lastUsedAt"];

function countRecords(value, kind) {
  if (kind === "array") return Array.isArray(value) ? value.length : 0;
  if (kind === "facts") return Array.isArray(value?.facts) ? value.facts.length : 0;
  if (kind === "personas") return Array.isArray(value?.personas) ? value.personas.length : 0;
  return value && typeof value === "object" ? 1 : 0;
}

function recordTimes(value, kind) {
  const rows = kind === "array" ? value : kind === "facts" ? value?.facts : kind === "personas" ? value?.personas : [];
  let oldest = null;
  let newest = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    for (const key of TIME_KEYS) {
      const raw = row[key];
      if (raw === undefined || raw === null) continue;
      const t = typeof raw === "number" ? raw : Date.parse(raw);
      if (!Number.isFinite(t)) continue;
      if (oldest === null || t < oldest) oldest = t;
      if (newest === null || t > newest) newest = t;
    }
  }
  return { oldest, newest };
}

function fileSize(path) {
  try {
    const s = statSync(path);
    return s.isFile() ? s.size : 0;
  } catch {
    return 0; // no file is a size of zero, not an error worth surfacing here
  }
}

function archiveStats(store) {
  const path = archivePath(store);
  try {
    const text = readFileSync(path, "utf8");
    const lines = text.split("\n").filter((line) => line.trim().length > 0);
    return { records: lines.length, bytes: Buffer.byteLength(text, "utf8"), path };
  } catch {
    return { records: 0, bytes: 0, path };
  }
}

/**
 * Read-only census of everything Quasnooze keeps on this machine.
 *
 * Answers the question `quasnooze export` cannot: *what is in here, how big is
 * it, what is capped, and what has already been archived?* It parses each file
 * through the same reader the product uses, so a corrupt store shows up as
 * corrupt rather than as an empty one.
 */
export function storageStats() {
  const rows = [];
  for (const [store, spec] of Object.entries(STORAGE_STORES)) {
    const path = join(DATA, spec.file);
    let value = null;
    let readable = true;
    try {
      value = readJson(path, null);
      if (value === null && existsSync(path)) readable = false;
    } catch {
      readable = false;
    }
    const { oldest, newest } = recordTimes(value, spec.kind);
    const archive = archiveStats(store);
    rows.push({
      store,
      file: path,
      records: readable ? countRecords(value, spec.kind) : 0,
      cap: RETENTION[store]?.cap ?? null,
      bytes: fileSize(path),
      oldest,
      newest,
      readable,
      archived: archive.records,
      archivedBytes: archive.bytes,
      archiveFile: archive.path,
    });
  }

  // Conversation history is a directory of one file per session, so it is
  // counted the same way rather than pretending it is a single record.
  let sessions = 0;
  let sessionBytes = 0;
  let sessionOldest = null;
  let sessionNewest = null;
  try {
    for (const name of readdirSync(join(DATA, "sessions"))) {
      if (!name.endsWith(".json")) continue;
      sessions += 1;
      const full = join(DATA, "sessions", name);
      sessionBytes += fileSize(full);
      const s = statSync(full);
      const t = s.mtimeMs;
      if (sessionOldest === null || t < sessionOldest) sessionOldest = t;
      if (sessionNewest === null || t > sessionNewest) sessionNewest = t;
    }
  } catch {
    /* no sessions directory yet — an empty history is not an error */
  }
  rows.push({
    store: "sessions",
    file: join(DATA, "sessions"),
    records: sessions,
    cap: null,
    bytes: sessionBytes,
    oldest: sessionOldest,
    newest: sessionNewest,
    readable: true,
    archived: 0,
    archivedBytes: 0,
    archiveFile: null,
  });

  return rows;
}
