/**
 * agent-ledger.test.js — issue #145 (`agentic-02-evidence-ledger`).
 *
 * The claim under test: a durable, bounded per-task execution and verification
 * ledger exists, keyed to session and task, with an approved plan revision,
 * phase, scoped steps and redacted execution receipts. It persists atomically
 * in owner-only local storage with configurable retention and deletion; it
 * never records secrets or raw output; it revalidates paths and approvals on
 * resume and never replays an action after a crash; and a completion claim is
 * blocked or explicitly marked unverified when current receipts are absent,
 * stale or failing. Two sessions cannot access or approve each other's task
 * records, and no network transmission is added.
 *
 * Written before the task-ledger half of src/agent/ledger.js exists, so the
 * first run is the expected failure. No real model, no network beyond a
 * loopback fake, no secrets.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, openSync, fstatSync, closeSync, readFileSync, writeFileSync, existsSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

const sandbox = mkdtempSync(join(tmpdir(), "pinch-ledger-ws-"));
process.env.PINCH_WORKSPACE = sandbox;
process.env.PINCH_DATA = mkdtempSync(join(tmpdir(), "pinch-ledger-data-"));
process.env.PINCH_AUTO_APPROVE = "false";
process.env.PINCH_FAST_PATH = "off";
process.env.LLM_PROVIDER = "mock";

const ledger = await import("../src/agent/ledger.js");

const {
  TASK_LEDGER_VERSION,
  TASK_PHASES,
  taskLedgerPath,
  createTaskRecord,
  loadTaskRecord,
  listTaskRecords,
  deleteTaskRecord,
  pruneExpiredTasks,
  approveTaskPlan,
  validateApproval,
  beginTaskExecution,
  recordExecutionReceipt,
  markStepStarted,
  markStepCompleted,
  verifyCompletion,
  resumeTask,
  reconcileTaskRecord,
  outputDigest,
  TaskLedgerError,
} = ledger;

const PLAN = {
  goal: "Tidy the downloads folder",
  scope: ["downloads/"],
  steps: [
    { n: 1, action: "List downloads and count files by extension", check: "counts reported per extension" },
    { n: 2, action: "Move every .zip older than 30 days into archive/", check: "archive/ exists and holds the zips" },
  ],
  successChecks: ["downloads/ contains no .zip older than 30 days", "nothing was deleted"],
};

function planHash(plan) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 32);
}

beforeEach(() => {
  try { rmSync(taskLedgerPath(), { force: true }); } catch { /* first run */ }
  try { rmSync(join(process.env.PINCH_DATA, "ledger.jsonl"), { force: true }); } catch { /* first run */ }
});

/* ── versioned records keyed to session and task ────────────────────────── */

test("a task record is versioned, keyed to session and task, and carries plan revision, phase and scoped steps", () => {
  const record = createTaskRecord({
    sessionId: "s-ledger-1",
    taskId: "task-1",
    plan: PLAN,
    steps: [
      { tool: "list_dir", scope: { path: "downloads" } },
      { tool: "move_path", scope: { path: "downloads" } },
    ],
  });
  assert.equal(record.version, TASK_LEDGER_VERSION);
  assert.equal(record.sessionId, "s-ledger-1");
  assert.equal(record.taskId, "task-1");
  assert.equal(record.planRevision, planHash(PLAN));
  assert.ok(TASK_PHASES.includes(record.phase));
  assert.equal(record.steps.length, 2);
  assert.equal(record.steps[0].tool, "list_dir");
  assert.equal(record.steps[0].status, "pending");
  assert.ok(record.createdAt);
  assert.ok(record.updatedAt);

  const loaded = loadTaskRecord("s-ledger-1", "task-1");
  assert.equal(loaded.taskId, "task-1");
  assert.equal(loaded.planRevision, planHash(PLAN));
  assert.equal(loaded.steps.length, 2);
});

test("listing is scoped to the owning session", () => {
  createTaskRecord({ sessionId: "s-a", taskId: "t-1", plan: PLAN, steps: [] });
  createTaskRecord({ sessionId: "s-b", taskId: "t-2", plan: PLAN, steps: [] });
  const a = listTaskRecords("s-a");
  const b = listTaskRecords("s-b");
  assert.equal(a.length, 1);
  assert.equal(a[0].taskId, "t-1");
  assert.equal(b.length, 1);
  assert.equal(b[0].taskId, "t-2");
});

/* ── redacted receipts: identity, cwd, exit status, timestamp, digest ───── */

test("a receipt records identity, cwd, exit status, timestamp and a bounded output digest — never raw output or secrets", () => {
  createTaskRecord({ sessionId: "s-receipt", taskId: "t-receipt", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });
  const secret = "sk-testsecret1234567890";
  const rawOutput = `hello ${secret} world`;
  const receipt = recordExecutionReceipt({
    sessionId: "s-receipt",
    taskId: "t-receipt",
    stepIndex: 0,
    tool: "shell",
    args: { command: `echo ${secret}`, cwd: "downloads" },
    cwd: "downloads",
    result: { ok: true, code: 0, output: rawOutput },
    verification: { status: "verified", detail: "read back ok" },
    timestamp: Date.now(),
  });
  assert.equal(receipt.command.tool, "shell");
  assert.ok(receipt.command.identity, "command identity is recorded");
  assert.equal(receipt.cwd, "downloads");
  assert.equal(receipt.exitStatus, 0);
  assert.equal(receipt.ok, true);
  assert.ok(receipt.timestamp);
  assert.ok(receipt.outputDigest);
  assert.equal(receipt.outputDigest.sha256, createHash("sha256").update(rawOutput).digest("hex"));
  assert.equal(receipt.outputDigest.bytes, Buffer.byteLength(rawOutput, "utf8"));
  assert.equal(receipt.outputDigest.truncated, false);

  // The persisted record must not contain the raw output or the secret.
  const raw = readFileSync(taskLedgerPath(), "utf8");
  assert.doesNotMatch(raw, /hello sk-testsecret/, "raw output must not be persisted");
  assert.doesNotMatch(raw, /sk-testsecret1234567890/, "secrets must not be persisted");
  assert.doesNotMatch(raw, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "secret value must be redacted");

  const loaded = loadTaskRecord("s-receipt", "t-receipt");
  assert.equal(loaded.receipts.length, 1);
  assert.equal(loaded.receipts[0].outputDigest.sha256, receipt.outputDigest.sha256);
  assert.equal(loaded.receipts[0].output, undefined, "no raw output field on a persisted receipt");
});

test("outputDigest bounds large output and never stores it", () => {
  const big = "x".repeat(100_000);
  const digest = outputDigest(big);
  assert.equal(digest.bytes, 100_000);
  assert.equal(digest.truncated, true);
  assert.ok(digest.sha256);
  assert.equal(digest.output, undefined);
  // Small output is not truncated.
  assert.equal(outputDigest("hi").truncated, false);
});

test("a write_file receipt never records file content", () => {
  createTaskRecord({ sessionId: "s-wf", taskId: "t-wf", plan: PLAN, steps: [{ tool: "write_file", scope: {} }] });
  recordExecutionReceipt({
    sessionId: "s-wf",
    taskId: "t-wf",
    stepIndex: 0,
    tool: "write_file",
    args: { path: "notes.txt", content: "TOPSECRET-CONTENT-12345" },
    cwd: "",
    result: { ok: true, code: 0, output: "wrote 23 bytes" },
    timestamp: Date.now(),
  });
  const raw = readFileSync(taskLedgerPath(), "utf8");
  assert.doesNotMatch(raw, /TOPSECRET-CONTENT-12345/, "file content must not be persisted");
});

/* ── atomic, owner-only persistence ─────────────────────────────────────── */

test("the ledger file is owner-only and written atomically", () => {
  createTaskRecord({ sessionId: "s-perm", taskId: "t-perm", plan: PLAN, steps: [] });
  const path = taskLedgerPath();
  const fd = openSync(path, "r");
  try {
    // Windows reports synthetic mode bits, so only POSIX can check them.
    if (process.platform !== "win32") {
      const mode = fstatSync(fd).mode & 0o777;
      assert.equal(mode, 0o600, `ledger file must be 0600, got ${mode.toString(8)}`);
    }
    const doc = JSON.parse(readFileSync(fd, "utf8"));
    assert.equal(doc.version, TASK_LEDGER_VERSION);
    assert.ok(Array.isArray(doc.tasks));
  } finally {
    closeSync(fd);
  }
  if (process.platform === "win32") return;
  const dirMode = statSync(process.env.PINCH_DATA).mode & 0o777;
  // The data dir is created 0700 by ensureData; at minimum it must not be world-readable.
  assert.ok((dirMode & 0o077) === 0, `data dir must not be group/world accessible, got ${dirMode.toString(8)}`);

  // No tmp left behind.
  const leftovers = existsSync(`${path}.tmp`) || existsSync(`${path}.${process.pid}.tmp`);
  assert.equal(leftovers, false, "no tmp file must remain after an atomic write");
});

test("a corrupt ledger file fails loudly instead of guessing", () => {
  writeFileSync(taskLedgerPath(), "{ not json at all");
  assert.throws(() => loadTaskRecord("s-x", "t-x"), TaskLedgerError);
  assert.throws(() => listTaskRecords("s-x"), TaskLedgerError);
});

/* ── crash/restart: paused, no replay without a fresh decision ──────────── */

test("crash/restart restores an executing task as paused and never replays a started step", () => {
  createTaskRecord({
    sessionId: "s-crash",
    taskId: "t-crash",
    plan: PLAN,
    steps: [{ tool: "shell", scope: {} }, { tool: "shell", scope: {} }],
  });
  approveTaskPlan({ sessionId: "s-crash", taskId: "t-crash", planHash: planHash(PLAN) });
  const begun = beginTaskExecution({ sessionId: "s-crash", taskId: "t-crash" });
  assert.equal(begun.ok, true);
  assert.equal(begun.record.phase, "executing");

  // Mark step 0 started, then simulate a crash: a different owner epoch.
  markStepStarted({ sessionId: "s-crash", taskId: "t-crash", stepIndex: 0 });
  const stored = loadTaskRecord("s-crash", "t-crash");
  assert.equal(stored.steps[0].status, "started");

  // Reconcile as if this process is not the one that started it.
  const reconciled = reconcileTaskRecord(stored, { epoch: "some-previous-process", now: Date.now() });
  assert.equal(reconciled.phase, "paused");
  assert.match(reconciled.pausedReason, /interrupted|crash|restart/i);
  // The started step is not silently marked completed or retried.
  assert.equal(reconciled.steps[0].status, "started", "a started step stays started — it is not replayed");
  assert.equal(reconciled.steps[0].completedAt, undefined);

  // A paused task cannot execute without a fresh decision (resume + re-approval).
  const resumed = resumeTask({ sessionId: "s-crash", taskId: "t-crash", planHash: planHash(PLAN) });
  // resumeTask without a fresh approval must refuse: the old approval is spent/stale.
  assert.equal(resumed.ok, false, "resume without fresh approval must refuse");
  assert.match(resumed.reason, /approval|fresh|re-approve/i);
});

test("a fresh approval after a crash allows resume, but the started step still needs an explicit restart", () => {
  createTaskRecord({ sessionId: "s-resume", taskId: "t-resume", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });
  approveTaskPlan({ sessionId: "s-resume", taskId: "t-resume", planHash: planHash(PLAN) });
  beginTaskExecution({ sessionId: "s-resume", taskId: "t-resume" });
  markStepStarted({ sessionId: "s-resume", taskId: "t-resume", stepIndex: 0 });

  // Simulate crash + reload: load reconciles executing -> paused.
  const stored = loadTaskRecord("s-resume", "t-resume");
  const crashed = reconcileTaskRecord(stored, { epoch: "old-epoch", now: Date.now() });
  assert.equal(crashed.phase, "paused");

  // Fresh approval for the same plan revision.
  const fresh = approveTaskPlan({ sessionId: "s-resume", taskId: "t-resume", planHash: planHash(PLAN), now: Date.now() });
  assert.equal(fresh.ok, true);
  const resumed = resumeTask({ sessionId: "s-resume", taskId: "t-resume", planHash: planHash(PLAN), now: Date.now() });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.record.phase, "planned");
  // The started step is still started: resume does not replay it. The caller
  // must explicitly mark it started again (a fresh decision) before running.
  assert.equal(resumed.record.steps[0].status, "started");
});

/* ── completion claims: blocked/unverified when absent, stale or failing ── */

test("a completion claim is blocked when receipts are absent", () => {
  createTaskRecord({ sessionId: "s-noreceipt", taskId: "t-noreceipt", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });
  approveTaskPlan({ sessionId: "s-noreceipt", taskId: "t-noreceipt", planHash: planHash(PLAN) });
  beginTaskExecution({ sessionId: "s-noreceipt", taskId: "t-noreceipt" });
  const verdict = verifyCompletion({ sessionId: "s-noreceipt", taskId: "t-noreceipt", now: Date.now() });
  assert.notEqual(verdict.status, "verified");
  assert.ok(["blocked", "unverified"].includes(verdict.status));
  assert.match(verdict.reason, /receipt|absent|missing|no evidence/i);
});

test("a completion claim is blocked when a receipt is failing", () => {
  createTaskRecord({ sessionId: "s-fail", taskId: "t-fail", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });
  approveTaskPlan({ sessionId: "s-fail", taskId: "t-fail", planHash: planHash(PLAN) });
  beginTaskExecution({ sessionId: "s-fail", taskId: "t-fail" });
  recordExecutionReceipt({
    sessionId: "s-fail", taskId: "t-fail", stepIndex: 0, tool: "shell",
    args: { command: "false", cwd: "" }, cwd: "",
    result: { ok: false, code: 1, output: "boom" },
    timestamp: Date.now(),
  });
  markStepCompleted({ sessionId: "s-fail", taskId: "t-fail", stepIndex: 0, ok: false });
  const verdict = verifyCompletion({ sessionId: "s-fail", taskId: "t-fail", now: Date.now() });
  assert.equal(verdict.status, "blocked");
  assert.match(verdict.reason, /fail|exit|non-zero/i);
});

test("a completion claim is blocked when a receipt is stale", () => {
  const now = Date.now();
  createTaskRecord({ sessionId: "s-stale", taskId: "t-stale", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });
  approveTaskPlan({ sessionId: "s-stale", taskId: "t-stale", planHash: planHash(PLAN), now: now - 48 * 60 * 60 * 1000 });
  beginTaskExecution({ sessionId: "s-stale", taskId: "t-stale", now: now - 48 * 60 * 60 * 1000 });
  // Receipt from two days ago: stale under the default 24h freshness window.
  recordExecutionReceipt({
    sessionId: "s-stale", taskId: "t-stale", stepIndex: 0, tool: "shell",
    args: { command: "echo ok", cwd: "" }, cwd: "",
    result: { ok: true, code: 0, output: "ok" },
    timestamp: now - 48 * 60 * 60 * 1000,
  });
  markStepCompleted({ sessionId: "s-stale", taskId: "t-stale", stepIndex: 0, ok: true });
  const verdict = verifyCompletion({ sessionId: "s-stale", taskId: "t-stale", now });
  assert.notEqual(verdict.status, "verified");
  assert.match(verdict.reason, /stale|expired|old/i);
});

test("a completion claim is blocked when the plan changed after the receipts", () => {
  const now = Date.now();
  const planV2 = { ...PLAN, goal: "Tidy the downloads folder (revised)" };
  createTaskRecord({ sessionId: "s-rev", taskId: "t-rev", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });
  approveTaskPlan({ sessionId: "s-rev", taskId: "t-rev", planHash: planHash(PLAN), now: now - 60_000 });
  beginTaskExecution({ sessionId: "s-rev", taskId: "t-rev", now: now - 60_000 });
  recordExecutionReceipt({
    sessionId: "s-rev", taskId: "t-rev", stepIndex: 0, tool: "shell",
    args: { command: "echo ok", cwd: "" }, cwd: "",
    result: { ok: true, code: 0, output: "ok" },
    timestamp: now - 30_000,
  });
  markStepCompleted({ sessionId: "s-rev", taskId: "t-rev", stepIndex: 0, ok: true });
  // A new plan revision is approved after the receipt: the receipt is stale
  // for the new revision even though it is recent.
  approveTaskPlan({ sessionId: "s-rev", taskId: "t-rev", planHash: planHash(planV2), now });
  const verdict = verifyCompletion({ sessionId: "s-rev", taskId: "t-rev", now });
  assert.notEqual(verdict.status, "verified");
  assert.match(verdict.reason, /stale|revision|plan/i);
});

test("a completion claim is verified only with fresh, passing receipts for every step", () => {
  const now = Date.now();
  createTaskRecord({
    sessionId: "s-ok", taskId: "t-ok", plan: PLAN,
    steps: [{ tool: "shell", scope: {} }, { tool: "calculator", scope: {} }],
  });
  approveTaskPlan({ sessionId: "s-ok", taskId: "t-ok", planHash: planHash(PLAN), now });
  beginTaskExecution({ sessionId: "s-ok", taskId: "t-ok", now });
  for (const [i, tool] of [[0, "shell"], [1, "calculator"]]) {
    recordExecutionReceipt({
      sessionId: "s-ok", taskId: "t-ok", stepIndex: i, tool,
      args: tool === "shell" ? { command: "echo ok", cwd: "" } : { expression: "1+1" }, cwd: "",
      result: { ok: true, code: 0, output: "ok" },
      verification: { status: "verified", detail: "ok" },
      timestamp: now,
    });
    markStepCompleted({ sessionId: "s-ok", taskId: "t-ok", stepIndex: i, ok: true });
  }
  const verdict = verifyCompletion({ sessionId: "s-ok", taskId: "t-ok", now });
  assert.equal(verdict.status, "verified");
  assert.equal(verdict.receipts, 2);
});

test("a contradicted verification blocks completion", () => {
  const now = Date.now();
  createTaskRecord({ sessionId: "s-contra", taskId: "t-contra", plan: PLAN, steps: [{ tool: "write_file", scope: {} }] });
  approveTaskPlan({ sessionId: "s-contra", taskId: "t-contra", planHash: planHash(PLAN), now });
  beginTaskExecution({ sessionId: "s-contra", taskId: "t-contra", now });
  recordExecutionReceipt({
    sessionId: "s-contra", taskId: "t-contra", stepIndex: 0, tool: "write_file",
    args: { path: "a.txt" }, cwd: "",
    result: { ok: true, code: 0, output: "wrote" },
    verification: { status: "contradicted", detail: "file not there" },
    timestamp: now,
  });
  markStepCompleted({ sessionId: "s-contra", taskId: "t-contra", stepIndex: 0, ok: true });
  const verdict = verifyCompletion({ sessionId: "s-contra", taskId: "t-contra", now });
  assert.equal(verdict.status, "blocked");
});

/* ── session isolation: no cross-session access or approval ─────────────── */

test("two sessions cannot access or approve each other's task records", () => {
  createTaskRecord({ sessionId: "s-owner", taskId: "t-owner", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });

  // Access: another session cannot load the record.
  assert.equal(loadTaskRecord("s-stranger", "t-owner"), null, "another session must not load the record");

  // Approval: another session cannot approve it.
  const refused = approveTaskPlan({ sessionId: "s-stranger", taskId: "t-owner", planHash: planHash(PLAN) });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /session|owner|only/i);

  // Execution: another session cannot begin it.
  const begun = beginTaskExecution({ sessionId: "s-stranger", taskId: "t-owner" });
  assert.equal(begun.ok, false);

  // Receipts: another session cannot append to it.
  assert.throws(
    () => recordExecutionReceipt({
      sessionId: "s-stranger", taskId: "t-owner", stepIndex: 0, tool: "shell",
      args: { command: "echo hi", cwd: "" }, cwd: "",
      result: { ok: true, code: 0, output: "hi" }, timestamp: Date.now(),
    }),
    /session|owner|not found|no such/i,
  );

  // Verification: another session cannot verify it.
  const verdict = verifyCompletion({ sessionId: "s-stranger", taskId: "t-owner", now: Date.now() });
  assert.notEqual(verdict.status, "verified");

  // Deletion: another session cannot delete it.
  assert.equal(deleteTaskRecord("s-stranger", "t-owner"), false);
  assert.ok(loadTaskRecord("s-owner", "t-owner"), "the owner's record survives a stranger's delete attempt");

  // The owner's own approval still works.
  assert.equal(approveTaskPlan({ sessionId: "s-owner", taskId: "t-owner", planHash: planHash(PLAN) }).ok, true);
});

/* ── retention and deletion ─────────────────────────────────────────────── */

test("retention prunes expired records and deletion removes only the owner's record", () => {
  const now = Date.now();
  createTaskRecord({ sessionId: "s-ret", taskId: "t-old", plan: PLAN, steps: [] });
  // Age the record beyond a 7-day retention window.
  const path = taskLedgerPath();
  const doc = JSON.parse(readFileSync(path, "utf8"));
  doc.tasks.find((t) => t.taskId === "t-old").updatedAt = now - 10 * 24 * 60 * 60 * 1000;
  doc.tasks.find((t) => t.taskId === "t-old").createdAt = now - 10 * 24 * 60 * 60 * 1000;
  writeFileSync(path, JSON.stringify(doc));
  createTaskRecord({ sessionId: "s-ret", taskId: "t-fresh", plan: PLAN, steps: [] });

  const pruned = pruneExpiredTasks({ now, retentionDays: 7 });
  assert.equal(pruned, 1);
  assert.equal(loadTaskRecord("s-ret", "t-old"), null);
  assert.ok(loadTaskRecord("s-ret", "t-fresh"));

  // Deletion is session-scoped and idempotent.
  assert.equal(deleteTaskRecord("s-ret", "t-fresh"), true);
  assert.equal(loadTaskRecord("s-ret", "t-fresh"), null);
  assert.equal(deleteTaskRecord("s-ret", "t-fresh"), false);
});

test("retention is configurable and bounded", () => {
  const now = Date.now();
  createTaskRecord({ sessionId: "s-cfg", taskId: "t-cfg", plan: PLAN, steps: [] });
  const path = taskLedgerPath();
  const doc = JSON.parse(readFileSync(path, "utf8"));
  doc.tasks[0].updatedAt = now - 2 * 24 * 60 * 60 * 1000;
  writeFileSync(path, JSON.stringify(doc));
  // A 30-day window keeps it; a 1-day window prunes it.
  assert.equal(pruneExpiredTasks({ now, retentionDays: 30 }), 0);
  assert.equal(pruneExpiredTasks({ now, retentionDays: 1 }), 1);
});

/* ── resume revalidates paths and approvals ─────────────────────────────── */

test("resume revalidates step paths against the workspace", () => {
  const now = Date.now();
  createTaskRecord({
    sessionId: "s-path", taskId: "t-path", plan: PLAN,
    steps: [{ tool: "read_file", scope: { path: "../../etc/passwd" } }],
  });
  approveTaskPlan({ sessionId: "s-path", taskId: "t-path", planHash: planHash(PLAN), now });
  beginTaskExecution({ sessionId: "s-path", taskId: "t-path", now });
  // Pause it (as a crash would), then try to resume.
  const stored = loadTaskRecord("s-path", "t-path");
  const crashed = reconcileTaskRecord(stored, { epoch: "old", now });
  assert.equal(crashed.phase, "paused");
  // Persist the paused state so resumeTask reads it.
  const path = taskLedgerPath();
  const doc = JSON.parse(readFileSync(path, "utf8"));
  doc.tasks.find((t) => t.taskId === "t-path").phase = "paused";
  writeFileSync(path, JSON.stringify(doc));
  approveTaskPlan({ sessionId: "s-path", taskId: "t-path", planHash: planHash(PLAN), now });
  const resumed = resumeTask({ sessionId: "s-path", taskId: "t-path", planHash: planHash(PLAN), now });
  assert.equal(resumed.ok, false, "a step scoped outside the workspace must not resume");
  assert.match(resumed.reason, /path|workspace|outside|scope/i);
});

test("resume refuses an expired or plan-mismatched approval", () => {
  const now = Date.now();
  createTaskRecord({ sessionId: "s-exp", taskId: "t-exp", plan: PLAN, steps: [{ tool: "shell", scope: {} }] });
  approveTaskPlan({ sessionId: "s-exp", taskId: "t-exp", planHash: planHash(PLAN), now: now - 20 * 60 * 1000 });
  beginTaskExecution({ sessionId: "s-exp", taskId: "t-exp", now: now - 20 * 60 * 1000 });
  const stored = loadTaskRecord("s-exp", "t-exp");
  reconcileTaskRecord(stored, { epoch: "old", now });
  const path = taskLedgerPath();
  const doc = JSON.parse(readFileSync(path, "utf8"));
  doc.tasks.find((t) => t.taskId === "t-exp").phase = "paused";
  writeFileSync(path, JSON.stringify(doc));
  // The approval from 20 minutes ago is past the 10-minute TTL.
  const resumed = resumeTask({ sessionId: "s-exp", taskId: "t-exp", planHash: planHash(PLAN), now });
  assert.equal(resumed.ok, false);
  assert.match(resumed.reason, /expired|approval/i);

  // A different plan hash also refuses.
  const other = { ...PLAN, goal: "different" };
  const mismatched = resumeTask({ sessionId: "s-exp", taskId: "t-exp", planHash: planHash(other), now });
  assert.equal(mismatched.ok, false);
});

test("validateApproval checks session, plan hash, expiry and single use", () => {
  const now = Date.now();
  createTaskRecord({ sessionId: "s-val", taskId: "t-val", plan: PLAN, steps: [] });
  assert.equal(validateApproval({ sessionId: "s-val", taskId: "t-val", planHash: planHash(PLAN), now }).ok, false, "no approval yet");
  approveTaskPlan({ sessionId: "s-val", taskId: "t-val", planHash: planHash(PLAN), now });
  assert.equal(validateApproval({ sessionId: "s-val", taskId: "t-val", planHash: planHash(PLAN), now }).ok, true);
  assert.equal(validateApproval({ sessionId: "s-other", taskId: "t-val", planHash: planHash(PLAN), now }).ok, false, "wrong session");
  assert.equal(validateApproval({ sessionId: "s-val", taskId: "t-val", planHash: "0".repeat(32), now }).ok, false, "wrong plan");
  assert.equal(validateApproval({ sessionId: "s-val", taskId: "t-val", planHash: planHash(PLAN), now: now + 11 * 60 * 1000 }).ok, false, "expired");
});

/* ── no network transmission ────────────────────────────────────────────── */

test("the task ledger adds no network transmission", async () => {
  const source = readFileSync(new URL("../src/agent/ledger.js", import.meta.url), "utf8");
  // No fetch, no http client, no socket: the ledger is a local file.
  assert.doesNotMatch(source, /\bfetch\s*\(/, "ledger must not call fetch");
  assert.doesNotMatch(source, /from\s+["']node:http/, "ledger must not import http");
  assert.doesNotMatch(source, /from\s+["']node:https/, "ledger must not import https");
  assert.doesNotMatch(source, /from\s+["']node:net/, "ledger must not import net");
  // And the existing run-ledger helpers still work (drift events share the file).
  assert.equal(typeof ledger.recordLedgerEvent, "function");
  assert.equal(typeof ledger.ledgerEvents, "function");
});
