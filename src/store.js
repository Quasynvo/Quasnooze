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
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, readdirSync, unlinkSync, openSync, fchmodSync, fsyncSync, closeSync, lstatSync, realpathSync, fstatSync, readSync, copyFileSync, chmodSync, constants, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { config } from "./config.js";
import { MEMORY_VERSION, memoryScope, migrateMemory, validFact, createFact } from "./memory/provenance.js";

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

  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      if (process.platform !== "win32") {
        try { fchmodSync(fd, 0o600); } catch { /* filesystem ACLs handle user ownership */ }
      }
      writeFileSync(fd, text, "utf8");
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
}

function isInside(root, target) {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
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
 * Write `records` under a store's retention policy.
 *
 * Under the cap this is just the write it always was. Over the cap, the
 * evicted slice is archived first and only then dropped.
 */
function writeWithRetention(store, records, write) {
  const policy = RETENTION[store];
  if (!policy || records.length <= policy.cap) {
    write(records);
    return records;
  }
  const over = records.length - policy.cap;
  const evicted = policy.keepOldest ? records.slice(policy.cap) : records.slice(0, over);
  const kept = policy.keepOldest ? records.slice(0, policy.cap) : records.slice(over);
  appendArchive(store, evicted); // throws → the store keeps everything
  write(kept);
  notice({ kind: "evicted", store, count: evicted.length, cap: policy.cap, archive: archivePath(store) });
  return kept;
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
    return JSON.parse(text);
  } catch (err) {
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
const cache = new Map();

function readCached(path, fallback) {
  if (cache.has(path)) return structuredClone(cache.get(path));
  const parsed = readJson(path, fallback);
  cache.set(path, parsed);
  return structuredClone(parsed);
}

/** Called by every writer so the next reader sees what was just written. */
function writeCached(path, value, text, options = { validated: true }) {
  atomicWrite(path, text, options);
  cache.set(path, value);
}

export function invalidate(path) {
  if (path) cache.delete(path);
  else cache.clear();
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
function writeMemory(state) {
  // Back up the exact original once, before the first legacy migration. Never
  // overwrite an existing backup: it may be the owner's only rollback copy.
  if (existsSync(MEMORY_FILE)) {
    const original = readCached(MEMORY_FILE, null);
    if (original && original.version !== MEMORY_VERSION) {
      const backup = MEMORY_FILE + '.v1.bak';
      try { copyFileSync(MEMORY_FILE, backup, constants.COPYFILE_EXCL); chmodSync(backup, 0o600); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
  }
  state.version = MEMORY_VERSION;
  state.updatedAt = new Date().toISOString();
  writeCached(MEMORY_FILE, state, JSON.stringify(state, null, 2));
  return state;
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
  const state = memoryState();
  state.profile = memory.profile || {};
  writeMemory(state);
  return loadMemory();
}

export function remember(text, tag = "general", { scope = config.memoryScope, source } = {}) {
  const selected = memoryScope(scope);
  const state = memoryState();
  const clean = String(text || "").trim().slice(0, 500);
  if (!clean) return loadMemory({ scope: selected });
  if (!state.facts.some(f => validFact(f) && f.scope === selected && !f.supersededBy && f.text.toLowerCase() === clean.toLowerCase())) {
    state.facts.push(createFact(clean, tag, selected, source));
    writeMemory(state);
  }
  return loadMemory({ scope: selected });
}

/** Replace one active fact, keeping its provenance and linking its history. */
export function correctMemory(id, text, { scope = config.memoryScope, source, tag } = {}) {
  const selected = memoryScope(scope), state = memoryState();
  const original = state.facts.find(f => validFact(f) && f.scope === selected && f.id === id && !f.supersededBy);
  if (!original) throw new Error('Active fact not found in this scope.');
  const replacement = createFact(text, tag === undefined ? original.tag : tag, selected, source);
  original.supersededBy = replacement.id;
  state.facts.push(replacement);
  writeMemory(state);
  return replacement;
}

export function forget(text, { scope = config.memoryScope } = {}) {
  const selected = memoryScope(scope), state = memoryState();
  const needle = String(text || '').trim().toLowerCase();
  if (!needle) return { memory: loadMemory({ scope: selected }), removed: 0 };
  // Delete the complete correction chain, including stale versions, if any
  // member matches. Never touch another scope or opaque malformed records.
  const records = state.facts.filter(f => validFact(f) && f.scope === selected);
  const ids = new Set(records.filter(f => f.text.toLowerCase().includes(needle)).map(f => f.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of records) if (f.supersededBy && (ids.has(f.id) || ids.has(f.supersededBy))) {
      if (!ids.has(f.id)) { ids.add(f.id); changed = true; }
      if (!ids.has(f.supersededBy)) { ids.add(f.supersededBy); changed = true; }
    }
  }
  const removed = records.filter(f => ids.has(f.id)).length;
  if (removed) { state.facts = state.facts.filter(f => !(validFact(f) && f.scope === selected && ids.has(f.id))); writeMemory(state); }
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
      cache.set(full, s);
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

function writeReminders(list) {
  return writeWithRetention("reminders", list, (kept) =>
    atomicWrite(REMINDERS_FILE, JSON.stringify(kept, null, 2), { validated: true }),
  );
}

export function addReminder(reminder) {
  const list = loadReminders();
  list.push(reminder);
  writeReminders(list);
  return reminder;
}

export function updateReminder(id, patch) {
  const list = loadReminders();
  const index = list.findIndex((r) => r.id === id);
  if (index === -1) return null;
  list[index] = { ...list[index], ...patch };
  writeReminders(list);
  return list[index];
}

export function removeReminder(id) {
  const list = loadReminders();
  const next = list.filter((r) => r.id !== id);
  writeReminders(next);
  return list.length - next.length;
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
  const tasks = loadTasks();
  const i = tasks.findIndex((t) => t.id === task.id);
  if (i === -1) tasks.unshift(task);
  else tasks[i] = task;
  writeWithRetention("tasks", tasks, (kept) => atomicWrite(TASKS_FILE, JSON.stringify(kept), { validated: true }));
  return task;
}

export function updateTask(id, mutator) {
  const tasks = loadTasks();
  const i = tasks.findIndex((t) => t.id === String(id));
  if (i === -1) return null;
  const next = mutator({ ...tasks[i] });
  if (!next) return null;
  tasks[i] = next;
  writeWithRetention("tasks", tasks, (kept) => atomicWrite(TASKS_FILE, JSON.stringify(kept), { validated: true }));
  return next;
}

export function deleteTask(id) {
  const tasks = loadTasks();
  const next = tasks.filter((t) => t.id !== id);
  atomicWrite(TASKS_FILE, JSON.stringify(next), { validated: true });
  return tasks.length - next.length;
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
  const next = [...loadFileJournal(), ...clean].slice(-JOURNAL_MAX_ENTRIES);
  atomicWrite(FILE_JOURNAL, JSON.stringify(next), { validated: true });
  return next;
}

/** Patch one entry by id; refuses a patch that would make it invalid. */
export function updateFileJournalEntry(id, patch) {
  const list = loadFileJournal();
  const index = list.findIndex((entry) => entry.id === id);
  if (index === -1) return null;
  const merged = { ...list[index], ...(patch && typeof patch === "object" ? patch : {}) };
  if (!validJournalEntry(merged)) return null;
  list[index] = merged;
  atomicWrite(FILE_JOURNAL, JSON.stringify(list), { validated: true });
  return merged;
}

/**
 * Atomically patch multiple journal entries in a single fsynced write.
 * If any targeted entry is missing or becomes invalid, nothing is written.
 */
export function updateFileJournalEntries(updates) {
  if (!Array.isArray(updates) || updates.length === 0) return { ok: true, updated: [] };
  const list = loadFileJournal();
  const indexById = new Map(list.map((entry, idx) => [entry.id, idx]));
  const staged = [];
  for (const item of updates) {
    if (!item || typeof item.id !== "string") return { ok: false, updated: [] };
    const idx = indexById.get(item.id);
    if (idx === undefined) return { ok: false, updated: [] };
    const merged = { ...list[idx], ...(item.patch && typeof item.patch === "object" ? item.patch : {}) };
    if (!validJournalEntry(merged)) return { ok: false, updated: [] };
    staged.push({ idx, merged });
  }
  for (const { idx, merged } of staged) list[idx] = merged;
  atomicWrite(FILE_JOURNAL, JSON.stringify(list), { validated: true });
  return { ok: true, updated: staged.map((s) => s.merged) };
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
