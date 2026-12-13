/**
 * src/agent/ledger.js — the local task ledger and run ledger (issue #145).
 *
 * Two records share this module, and both are local files in <data>/, mode
 * 0600, written atomically (tmp + fsync + rename) so a crash mid-write cannot
 * corrupt state:
 *
 *   1. **Run ledger** (`ledger.jsonl`, append-only, one JSON object per line):
 *      what happened to a run — drift, repair, stop — with the before/after
 *      state at the moment it happened, never a summary written later. F08
 *      writes drift events here (skill replay found the world different from
 *      what the compiled step assumed). Nothing here can approve, run, or
 *      undo anything; it is the record the owner reads to answer "what
 *      actually happened?".
 *
 *   2. **Task ledger** (`task-ledger.json`, versioned): durable, bounded
 *      per-task execution and verification records keyed to session and task,
 *      with an approved plan revision, phase, scoped steps and redacted
 *      execution receipts (command identity, cwd, exit status, timestamp and
 *      bounded output digest). Persisted atomically in owner-only local
 *      storage with configurable retention and deletion; secrets and raw
 *      output are never recorded. Paths and approvals are revalidated on
 *      resume; actions are never replayed after a crash — a task that was
 *      executing when the process died comes back paused and needs a fresh
 *      approval before anything runs again.
 *
 * A completion claim is blocked or explicitly marked unverified when current
 * receipts are absent, stale or failing. Two sessions cannot access or
 * approve each other's task records. No network transmission is added: this
 * module imports no HTTP client and performs no fetch.
 */
import { appendFileSync, readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, openSync, fsyncSync, closeSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { config } from "../config.js";
import { redactPreviewText, previewSecrets } from "../action-preview.js";

/* ───────────────────────────── run ledger ──────────────────────────────── */

const LEDGER_FILE = join(config.dataDir, "ledger.jsonl");
const MAX_LINE = 4_096;

/** Append one event. The event is frozen with a timestamp; throws never
 *  bubble into a run — a broken ledger must not stop honest work — but a
 *  write that fails is visible on the next read (the line is absent). */
export function recordLedgerEvent(event) {
  const record = Object.freeze({
    at: new Date().toISOString(),
    ...event,
  });
  const line = JSON.stringify(record);
  if (line.length <= MAX_LINE) {
    try {
      appendFileSync(LEDGER_FILE, `${line}\n`, { mode: 0o600 });
    } catch {
      /* the ledger is a record, not a dependency */
    }
  }
  return record;
}

/** Read events back, newest last. `kind` filters (e.g. "drift", "repair"). */
export function ledgerEvents({ kind = null, limit = 200 } = {}) {
  let raw = "";
  try {
    raw = readFileSync(LEDGER_FILE, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (kind === null || event.kind === kind) out.push(event);
    } catch {
      /* a torn last line is a crash, not corruption of what came before */
    }
  }
  return out.slice(-Math.max(1, limit));
}

/* ───────────────────────────── task ledger ─────────────────────────────── */

export const TASK_LEDGER_VERSION = 1;

/** Deterministic phases. `paused` is where a crash leaves a task; `done` and
 *  `blocked` are terminal. */
export const TASK_PHASES = Object.freeze([
  "planned",
  "executing",
  "verifying",
  "paused",
  "done",
  "blocked",
]);

export const STEP_STATUSES = Object.freeze([
  "pending",
  "started",
  "completed",
  "failed",
  "skipped",
  "denied",
]);

export const APPROVAL_TTL_MS = 10 * 60 * 1000;
export const LEASE_TTL_MS = 10 * 60 * 1000;
/** A receipt older than this is stale evidence, even if it once passed. */
export const MAX_RECEIPT_AGE_MS = 24 * 60 * 60 * 1000;
/** Output longer than this is digested as truncated. Matches the tool-output cap. */
export const OUTPUT_DIGEST_LIMIT = 12_000;
/** How many task records the local store keeps (configurable). */
export const MAX_TASK_RECORDS = Number.isFinite(config.ledgerMaxRecords) && config.ledgerMaxRecords > 0
  ? Math.floor(config.ledgerMaxRecords)
  : 100;

const DEFAULT_RETENTION_DAYS = Number.isFinite(config.ledgerRetentionDays) && config.ledgerRetentionDays > 0
  ? Math.floor(config.ledgerRetentionDays)
  : 30;

/**
 * This process's identity. A task written by another epoch is a task whose
 * execution state we do not know, so it is paused rather than resumed.
 * Guessing where we were is how an assistant repeats a step that already
 * happened.
 */
const EPOCH = randomUUID();

export class TaskLedgerError extends Error {
  constructor(message) {
    super(message);
    this.name = "TaskLedgerError";
  }
}

export function taskLedgerPath() {
  return join(config.dataDir, "task-ledger.json");
}

function readDoc() {
  const path = taskLedgerPath();
  if (!existsSync(path)) return { version: TASK_LEDGER_VERSION, tasks: [] };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new TaskLedgerError(
      `The task ledger at ${path} is unreadable (${err.message}). Nothing was executed and nothing was resumed. ` +
        "Move or delete that file to start clean; pending tasks are not recoverable from a corrupt ledger.",
    );
  }
  if (!parsed || !Array.isArray(parsed.tasks)) {
    throw new TaskLedgerError(
      `The task ledger at ${path} is not in the expected shape. Nothing was executed. ` +
        "Move or delete it to start clean.",
    );
  }
  return parsed;
}

function writeDoc(doc) {
  const path = taskLedgerPath();
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const bounded = {
    version: TASK_LEDGER_VERSION,
    tasks: [...doc.tasks]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, MAX_TASK_RECORDS),
  };
  // tmp + fsync + rename, like src/store.js: a crash mid-write must not
  // corrupt state. Owner-only: 0600 file, 0700 directory.
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(bounded, null, 2), { mode: 0o600 });
  try {
    const fd = openSync(tmp, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* some filesystems refuse to fsync; the rename is still atomic */
  }
  renameSync(tmp, path);
  return bounded;
}

function findTask(doc, sessionId, taskId) {
  return doc.tasks.find((t) => t.sessionId === sessionId && t.taskId === taskId) || null;
}

function saveTask(record) {
  const doc = readDoc();
  const index = doc.tasks.findIndex((t) => t.sessionId === record.sessionId && t.taskId === record.taskId);
  record.updatedAt = Date.now();
  if (index === -1) doc.tasks.unshift(record);
  else doc.tasks[index] = record;
  writeDoc(doc);
  return record;
}

function hashPlan(plan) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 32);
}

/* ──────────────────────────── redaction ────────────────────────────────── */

function ledgerSecrets() {
  return [
    ...previewSecrets(),
    config.authKey,
    config.llm?.openaiKey,
    config.telegram?.token,
    config.discord?.token,
    config.slack?.token,
    config.matrix?.accessToken,
  ].filter((v) => typeof v === "string" && v.length >= 4);
}

/**
 * A bounded digest of tool output. The hash is the evidence; the raw output
 * is never stored, so a receipt can prove what ran without becoming a second
 * copy of the conversation.
 */
export function outputDigest(output) {
  const text = String(output ?? "");
  const bytes = Buffer.byteLength(text, "utf8");
  return Object.freeze({
    sha256: createHash("sha256").update(text).digest("hex"),
    bytes,
    truncated: bytes > OUTPUT_DIGEST_LIMIT,
  });
}

/**
 * Command identity: tool name plus a redacted, bounded summary of the call.
 * File content is never included — a write_file receipt names the path and
 * the byte count, not the bytes. Secrets are redacted by value and by shape.
 */
function commandIdentity(tool, args = {}) {
  const a = args && typeof args === "object" ? args : {};
  let summary;
  if (tool === "shell") {
    summary = String(a.command ?? "").slice(0, 500);
  } else if (tool === "write_file") {
    summary = `${String(a.path ?? "?").slice(0, 200)} (${Buffer.byteLength(String(a.content ?? ""), "utf8")} bytes)`;
  } else if (tool === "calculator") {
    summary = String(a.expression ?? "").slice(0, 200);
  } else if (Array.isArray(a.operations)) {
    summary = `${a.operations.length} operation${a.operations.length === 1 ? "" : "s"}`;
  } else {
    const safeKeys = ["path", "from", "to", "query", "url", "title", "name", "repo", "id", "cwd", "command", "expression"];
    const parts = safeKeys
      .filter((k) => a[k] !== undefined && a[k] !== null)
      .map((k) => `${k}=${String(a[k]).slice(0, 100)}`);
    summary = parts.join(", ").slice(0, 500) || "(no args)";
  }
  const redacted = redactPreviewText(`${tool}: ${summary}`, ledgerSecrets());
  return Object.freeze({ tool: String(tool || "unknown"), identity: redacted.slice(0, 600) });
}

function redactCwd(cwd) {
  const text = String(cwd ?? "").slice(0, 500);
  return redactPreviewText(text, ledgerSecrets());
}

/* ───────────────────────────── task records ────────────────────────────── */

/**
 * Create (or replace) a task record. The plan revision is the hash of the
 * approved plan; steps are scoped execution steps, all pending.
 */
export function createTaskRecord({ sessionId, taskId, plan, steps = [], now = Date.now() } = {}) {
  if (!sessionId || typeof sessionId !== "string") throw new TaskLedgerError("a task record belongs to one session; none was given");
  if (!taskId || typeof taskId !== "string") throw new TaskLedgerError("a task record needs a task id; none was given");
  const planRevision = plan ? hashPlan(plan) : null;
  const record = {
    version: TASK_LEDGER_VERSION,
    sessionId,
    taskId,
    planRevision,
    planApprovedAt: null,
    approval: null,
    phase: "planned",
    steps: (Array.isArray(steps) ? steps : []).map((step, i) => ({
      index: i,
      tool: String(step?.tool || "unknown").slice(0, 80),
      scope: step?.scope && typeof step.scope === "object" ? { ...step.scope } : {},
      status: "pending",
    })),
    receipts: [],
    epoch: null,
    leaseExpiresAt: null,
    pausedReason: null,
    createdAt: now,
    updatedAt: now,
  };
  return saveTask(record);
}

/**
 * A task whose execution this process cannot vouch for becomes `paused`.
 * Pure: it returns the reconciled record without persisting, so callers and
 * tests can inspect the decision. `loadTaskRecord` persists it.
 */
export function reconcileTaskRecord(record, { epoch = EPOCH, now = Date.now() } = {}) {
  if (!record || typeof record !== "object") return record;
  const stale =
    ["executing", "verifying"].includes(record.phase) &&
    (record.epoch !== epoch || !(record.leaseExpiresAt > now));
  if (!stale) return record;
  return {
    ...record,
    phase: "paused",
    pausedReason:
      "interrupted: the run stopped before this step finished (restart, crash or an expired lease). " +
      "Nothing was resumed. Approve a fresh plan to continue.",
  };
}

export function loadTaskRecord(sessionId, taskId) {
  const doc = readDoc();
  const stored = findTask(doc, sessionId, taskId);
  if (!stored) return null;
  const reconciled = reconcileTaskRecord(stored, { epoch: EPOCH, now: Date.now() });
  if (reconciled.phase !== stored.phase) {
    // Persist the pause: a state that only exists in memory would resume on
    // the next read — which is exactly the bug this prevents.
    const index = doc.tasks.findIndex((t) => t.sessionId === stored.sessionId && t.taskId === stored.taskId);
    reconciled.updatedAt = Date.now();
    doc.tasks[index] = reconciled;
    writeDoc(doc);
    return structuredClone(reconciled);
  }
  return structuredClone(stored);
}

export function listTaskRecords(sessionId) {
  const doc = readDoc();
  let changed = false;
  const tasks = doc.tasks.map((t) => {
    const reconciled = reconcileTaskRecord(t, { epoch: EPOCH, now: Date.now() });
    if (reconciled.phase !== t.phase) changed = true;
    return reconciled;
  });
  if (changed) writeDoc({ version: TASK_LEDGER_VERSION, tasks });
  return tasks
    .filter((t) => t.sessionId === sessionId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((t) => structuredClone(t));
}

export function deleteTaskRecord(sessionId, taskId) {
  const doc = readDoc();
  const index = doc.tasks.findIndex((t) => t.sessionId === sessionId && t.taskId === taskId);
  if (index === -1) return false;
  doc.tasks.splice(index, 1);
  writeDoc(doc);
  return true;
}

/**
 * Prune records older than the retention window. Returns how many were
 * removed. Retention is configurable per call; the default comes from
 * QUASNOOZE_LEDGER_RETENTION_DAYS (30 days).
 */
export function pruneExpiredTasks({ now = Date.now(), retentionDays } = {}) {
  const days = Number.isFinite(retentionDays) ? retentionDays : DEFAULT_RETENTION_DAYS;
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  const doc = readDoc();
  const before = doc.tasks.length;
  doc.tasks = doc.tasks.filter((t) => (t.updatedAt || 0) >= cutoff);
  const removed = before - doc.tasks.length;
  if (removed) writeDoc(doc);
  return removed;
}

/* ───────────────────────────── approvals ───────────────────────────────── */

/**
 * Approve a plan revision. This writes an approval record; it does not run
 * anything, and it grants no tool permission of any kind. The approval is
 * single-use, session-bound and expiring.
 */
export function approveTaskPlan({ sessionId, taskId, planHash, now = Date.now() } = {}) {
  const doc = readDoc();
  const stored = findTask(doc, sessionId, taskId);
  if (!stored) {
    // Distinguish "no such task at all" from "the task exists but belongs to
    // another session": the second is a session-isolation refusal, not a
    // missing record, and the reason must say so.
    const ownedByOther = doc.tasks.some((t) => t.taskId === taskId);
    if (ownedByOther) return { ok: false, reason: "a task can only be approved in the session that owns it" };
    return { ok: false, reason: "no such task" };
  }
  if (!planHash || typeof planHash !== "string") {
    return { ok: false, reason: "a plan revision is required to approve" };
  }
  const approval = {
    sessionId,
    planHash,
    createdAt: now,
    expiresAt: now + APPROVAL_TTL_MS,
    usedAt: null,
  };
  const record = {
    ...stored,
    planRevision: planHash,
    planApprovedAt: now,
    approval,
    updatedAt: now,
  };
  saveTask(record);
  return { ok: true, record: structuredClone(record) };
}

/** Check an approval without spending it. Pure; never throws for bad input. */
export function validateApproval({ sessionId, taskId, planHash, now = Date.now() } = {}) {
  let stored;
  try {
    stored = findTask(readDoc(), sessionId, taskId);
  } catch {
    return { ok: false, reason: "the task ledger is unreadable" };
  }
  if (!stored) return { ok: false, reason: "no such task" };
  const approval = stored.approval;
  if (!approval) return { ok: false, reason: "this task has no approval" };
  if (approval.sessionId !== sessionId) {
    return { ok: false, reason: "this task approval belongs to another session" };
  }
  if (approval.planHash !== planHash) {
    return { ok: false, reason: "the plan changed after it was approved" };
  }
  if (!(approval.expiresAt > now)) {
    return { ok: false, reason: "the task approval expired" };
  }
  if (approval.usedAt) {
    return { ok: false, reason: "the task approval was already used" };
  }
  return { ok: true };
}

/**
 * Start executing an approved task. The approval is verified — session, plan
 * hash, expiry, single use — and spent here, before any tool runs.
 */
export function beginTaskExecution({ sessionId, taskId, now = Date.now() } = {}) {
  const stored = loadTaskRecord(sessionId, taskId);
  if (!stored) return { ok: false, reason: "no such task" };
  const approval = stored.approval;
  if (!approval || approval.sessionId !== sessionId) {
    return { ok: false, reason: "this task has no approval for this session" };
  }
  if (approval.usedAt) return { ok: false, reason: "the task approval was already used" };
  if (!(approval.expiresAt > now)) {
    return { ok: false, reason: "the task approval expired; approve the plan again" };
  }
  if (approval.planHash !== stored.planRevision) {
    return { ok: false, reason: "the plan changed after approval; nothing was executed" };
  }
  const record = {
    ...stored,
    phase: "executing",
    approval: { ...approval, usedAt: now },
    epoch: EPOCH,
    leaseExpiresAt: now + LEASE_TTL_MS,
    pausedReason: null,
    updatedAt: now,
  };
  saveTask(record);
  return { ok: true, record: structuredClone(record) };
}

/* ───────────────────────────── steps ───────────────────────────────────── */

export function markStepStarted({ sessionId, taskId, stepIndex, now = Date.now() } = {}) {
  const stored = loadTaskRecord(sessionId, taskId);
  if (!stored) throw new TaskLedgerError("no such task for this session");
  const step = stored.steps[stepIndex];
  if (!step) throw new TaskLedgerError(`no step ${stepIndex} on this task`);
  step.status = "started";
  step.startedAt = now;
  stored.updatedAt = now;
  saveTask(stored);
  return structuredClone(stored);
}

export function markStepCompleted({ sessionId, taskId, stepIndex, ok = true, now = Date.now() } = {}) {
  const stored = loadTaskRecord(sessionId, taskId);
  if (!stored) throw new TaskLedgerError("no such task for this session");
  const step = stored.steps[stepIndex];
  if (!step) throw new TaskLedgerError(`no step ${stepIndex} on this task`);
  step.status = ok ? "completed" : "failed";
  step.completedAt = now;
  stored.updatedAt = now;
  saveTask(stored);
  return structuredClone(stored);
}

/* ───────────────────────────── receipts ──────────────────────────────── */

/**
 * Record one execution receipt. The receipt is built from the tool result,
 * never from the model's words: command identity, cwd, exit status,
 * timestamp and a bounded output digest. Raw output and secrets are never
 * persisted. Throws when the task does not belong to this session.
 */
export function recordExecutionReceipt({
  sessionId,
  taskId,
  stepIndex,
  tool,
  args = {},
  cwd = "",
  result = null,
  verification = null,
  timestamp = Date.now(),
} = {}) {
  const stored = loadTaskRecord(sessionId, taskId);
  if (!stored) throw new TaskLedgerError("no such task for this session");
  const output = result && typeof result.output === "string" ? result.output : "";
  const ok = Boolean(result?.ok);
  const exitStatus = Number.isFinite(result?.code) ? Number(result.code) : ok ? 0 : 1;
  const receipt = {
    id: `rcpt_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
    stepIndex: Number.isInteger(stepIndex) ? stepIndex : null,
    command: commandIdentity(tool, args),
    cwd: redactCwd(cwd || args?.cwd || ""),
    exitStatus,
    ok,
    timestamp,
    outputDigest: outputDigest(output),
    verificationStatus: verification?.status ?? null,
    planRevision: stored.planRevision ?? null,
  };
  stored.receipts.push(receipt);
  stored.updatedAt = Date.now();
  saveTask(stored);
  return structuredClone(receipt);
}

/* ─────────────────────── completion verification ─────────────────────── */

/**
 * Check whether a completion claim may be made. Pure; never throws for bad
 * input. Returns `verified` only when every step is completed and every
 * receipt is fresh, passing and from the current plan revision. Otherwise
 * `blocked` (a receipt is failing or contradicted) or `unverified` (evidence
 * is absent or stale), with a reason a person can act on.
 */
export function verifyCompletion({ sessionId, taskId, now = Date.now(), maxReceiptAgeMs = MAX_RECEIPT_AGE_MS } = {}) {
  let stored;
  try {
    stored = findTask(readDoc(), sessionId, taskId);
  } catch {
    return { status: "blocked", reason: "the task ledger is unreadable" };
  }
  if (!stored) return { status: "blocked", reason: "no such task for this session" };

  const receipts = Array.isArray(stored.receipts) ? stored.receipts : [];
  const steps = Array.isArray(stored.steps) ? stored.steps : [];

  if (!receipts.length) {
    return { status: "unverified", reason: "no receipts recorded — there is no evidence the work ran" };
  }

  // A failing or contradicted receipt blocks the claim outright — checked
  // before step completion, so a failed step reports as a failure rather
  // than as missing evidence.
  for (const receipt of receipts) {
    if (receipt.verificationStatus === "contradicted") {
      return { status: "blocked", reason: `step ${receipt.stepIndex + 1} was contradicted by its read-back — the claim is blocked` };
    }
    if (receipt.ok !== true || receipt.exitStatus !== 0) {
      return { status: "blocked", reason: `step ${receipt.stepIndex + 1} failed (exit ${receipt.exitStatus}) — the claim is blocked` };
    }
  }

  // Every step must be completed. A pending or started step has no receipt
  // that could prove it, so the claim is unverified, not verified.
  for (const step of steps) {
    if (step.status !== "completed") {
      const hasReceipt = receipts.some((r) => r.stepIndex === step.index);
      return {
        status: "unverified",
        reason: hasReceipt
          ? `step ${step.index + 1} (${step.tool}) is ${step.status} — its receipt does not prove completion`
          : `no receipts for step ${step.index + 1} (${step.tool}) — receipts are absent`,
      };
    }
  }

  // Stale evidence is not evidence: a receipt from before the current plan
  // revision, or older than the freshness window, cannot prove this plan.
  for (const receipt of receipts) {
    if (receipt.planRevision !== stored.planRevision) {
      return { status: "unverified", reason: "a receipt is stale — it predates the current plan revision" };
    }
    if (stored.planApprovedAt && receipt.timestamp < stored.planApprovedAt) {
      return { status: "unverified", reason: "a receipt is stale — it predates the approved plan" };
    }
    if (!(receipt.timestamp > now - maxReceiptAgeMs)) {
      return { status: "unverified", reason: "a receipt is stale — it is older than the freshness window" };
    }
  }

  return { status: "verified", reason: "every step is completed with fresh, passing receipts", receipts: receipts.length };
}

/* ───────────────────────────── resume ──────────────────────────────────── */

function isPathInsideWorkspace(candidate) {
  if (candidate === undefined || candidate === null || candidate === "") return true;
  const text = String(candidate);
  if (text.includes("\0")) return false;
  const roots = Array.isArray(config.workspaceRoots) && config.workspaceRoots.length
    ? config.workspaceRoots
    : [process.cwd()];
  const absolute = isAbsolute(text) ? resolve(text) : resolve(roots[0], text);
  return roots.some((root) => {
    const rel = relative(resolve(root), absolute);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  });
}

/**
 * Resume a paused task. Requires a fresh, valid approval for the current
 * plan revision and revalidates every step's scoped paths against the
 * workspace. Never replays a started step: the step stays `started` and the
 * caller must explicitly restart it (a fresh decision) before running it.
 */
export function resumeTask({ sessionId, taskId, planHash, now = Date.now() } = {}) {
  const stored = loadTaskRecord(sessionId, taskId);
  if (!stored) return { ok: false, reason: "no such task for this session" };

  const approval = validateApproval({ sessionId, taskId, planHash, now });
  if (!approval.ok) {
    return { ok: false, reason: `the task approval is not valid (${approval.reason}); a fresh approval is required` };
  }

  for (const step of stored.steps) {
    const scoped = step.scope?.path ?? step.scope?.cwd;
    if (scoped !== undefined && !isPathInsideWorkspace(scoped)) {
      return { ok: false, reason: `step ${step.index + 1} is scoped outside the workspace (${String(scoped).slice(0, 120)}) — refusing to resume` };
    }
  }

  const record = {
    ...stored,
    phase: "planned",
    pausedReason: null,
    updatedAt: now,
  };
  saveTask(record);
  return { ok: true, record: structuredClone(record) };
}
