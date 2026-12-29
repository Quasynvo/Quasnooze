import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const data = mkdtempSync(join(tmpdir(), "pinch-recovery-exec-"));
process.env.PINCH_DATA = data;
process.env.PINCH_WORKSPACE = data;
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_KEY = "recovery-test-key";

const ws = join(data, "ws");
mkdirSync(ws, { recursive: true });

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// Three journal batches (batch-1 oldest … batch-3 newest). Each file was
// "moved" from orig-<i>.txt to moved-<i>.txt with content unchanged.
const journal = [];
for (const i of [1, 2, 3]) {
  const content = `content-${i}`;
  writeFileSync(join(ws, `moved-${i}.txt`), content);
  journal.push({
    id: `fj_test_${i}`,
    batchId: `batch-${i}`,
    kind: "apply",
    action: "move",
    source: join(ws, `orig-${i}.txt`),
    destination: join(ws, `moved-${i}.txt`),
    status: "applied",
    sha256: sha256(content),
    at: new Date().toISOString(),
    turnId: null,
  });
}
writeFileSync(join(data, "file-journal.json"), JSON.stringify(journal));

const orgSteps = [
  { s: 1, action: "organize.execute", label: "Apply moves", required: true, retries: 0, timeoutMs: 5000, args: {} },
  { s: 2, action: "tasks.list", label: "List tasks", required: true, retries: 0, timeoutMs: 5000, args: {} },
].map(({ s, ...rest }) => ({ id: `s${s}`, ...rest }));

const readSteps = [
  { id: "s1", action: "tasks.list", label: "List tasks", required: true, retries: 0, timeoutMs: 5000, args: {} },
  { id: "s2", action: "docs.search", label: "Search docs", required: true, retries: 0, timeoutMs: 5000, args: { query: "recovery" } },
];

const failedListStep = { stepId: "s2", action: "tasks.list", label: "List tasks", status: "failed", verified: false, error: "Task store unavailable", attempts: 1 };
const doneOrgStep = { stepId: "s1", action: "organize.execute", label: "Apply moves", status: "completed", verified: true, evidence: "3 moved", summary: "moved", attempts: 1 };

function orgExecution(executionId, batchId) {
  return {
    executionId,
    workflowId: "wf-org",
    workflowName: "Organize",
    workflowVersion: 1,
    triggerSource: "manual",
    status: "PARTIALLY_COMPLETED",
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    stepResults: [doneOrgStep, failedListStep],
    undoBatchId: batchId,
    approvals: [],
    verified: false,
  };
}

const workflowsState = {
  workflows: [
    { id: "wf-org", name: "Organize", version: 1, enabled: true, status: "PARTIALLY_COMPLETED", parameters: [], steps: orgSteps },
    { id: "wf-read", name: "Read", version: 1, enabled: true, status: "PARTIALLY_COMPLETED", parameters: [], steps: readSteps },
  ],
  executions: [
    orgExecution("exec-wrong-batch", "batch-1"),
    orgExecution("exec-stale", "batch-2"),
    orgExecution("exec-undo", "batch-3"),
    {
      executionId: "exec-retry",
      workflowId: "wf-read",
      workflowName: "Read",
      workflowVersion: 1,
      triggerSource: "manual",
      status: "PARTIALLY_COMPLETED",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      stepResults: [
        { stepId: "s1", action: "tasks.list", label: "List tasks", status: "completed", verified: true, evidence: "", summary: "", attempts: 1 },
        { stepId: "s2", action: "docs.search", label: "Search docs", status: "failed", verified: false, error: "Search index unavailable", attempts: 1 },
      ],
      undoBatchId: null,
      approvals: [],
      verified: false,
    },
  ],
  triggerRecords: {},
  schedulesPaused: false,
  updatedAt: new Date().toISOString(),
};
writeFileSync(join(data, "workflows.json"), JSON.stringify(workflowsState));

const { createQuasnoozeServer } = await import("../src/server.js");
const { ensureData } = await import("../src/store.js");
ensureData();
const server = createQuasnoozeServer();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const headers = { "x-pinch-key": "recovery-test-key", "content-type": "application/json" };

after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  rmSync(data, { recursive: true, force: true });
});

const post = async (path, body, hdrs = headers) => {
  const res = await fetch(base + path, { method: "POST", headers: hdrs, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const readWorkflows = () => JSON.parse(readFileSync(join(data, "workflows.json"), "utf8"));
const execOf = (id) => readWorkflows().executions.find((e) => e.executionId === id);

test("recovery endpoints require the existing API key", async () => {
  const res = await post("/api/recovery-plan/analyze", { executionId: "exec-undo" }, { "content-type": "application/json" });
  assert.equal(res.status, 401);
});

test("analyze rebuilds the plan from stored state and issues a bound grant", async () => {
  const missing = await post("/api/recovery-plan/analyze", { executionId: "exec-nope" });
  assert.equal(missing.status, 404);

  const res = await post("/api/recovery-plan/analyze", { executionId: "exec-undo" });
  assert.equal(res.status, 200);
  assert.equal(res.body.plan.executionId, "exec-undo");
  assert.equal(res.body.plan.undoableCount, 1);
  assert.ok(res.body.plan.recommendedActions.some((a) => a.id === "undo_applied"));
  assert.match(res.body.approval.token, /^rec_[0-9a-f]+$/);
  assert.ok(res.body.approval.actionIds.includes("undo_applied"));
});

test("undo refuses to touch a different batch than the plan covers", async () => {
  const analyzed = await post("/api/recovery-plan/analyze", { executionId: "exec-wrong-batch" });
  assert.equal(analyzed.status, 200);
  const res = await post("/api/recovery-plan/execute", {
    executionId: "exec-wrong-batch",
    actionId: "undo_applied",
    approvalToken: analyzed.body.approval.token,
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.status, "blocked");
  assert.match(res.body.detail, /different batch|newest restorable/);
  // Nothing moved: batch-1's file is still at its destination, no orig appeared.
  assert.equal(existsSync(join(ws, "moved-1.txt")), true);
  assert.equal(existsSync(join(ws, "orig-1.txt")), false);
  // The blocked attempt is still receipted server-side.
  const receipts = execOf("exec-wrong-batch").recoveryReceipts || [];
  assert.equal(receipts.at(-1)?.status, "blocked");
  assert.equal(receipts.at(-1)?.actionId, "undo_applied");
});

test("stale execution (changed after analysis) is refused", async () => {
  const analyzed = await post("/api/recovery-plan/analyze", { executionId: "exec-stale" });
  assert.equal(analyzed.status, 200);
  const token = analyzed.body.approval.token;

  // Mutate stored state: the failed step now shows completed.
  const state = readWorkflows();
  const exec = state.executions.find((e) => e.executionId === "exec-stale");
  exec.stepResults[1] = { ...exec.stepResults[1], status: "completed", verified: true, error: "" };
  writeFileSync(join(data, "workflows.json"), JSON.stringify(state));

  const res = await post("/api/recovery-plan/execute", {
    executionId: "exec-stale",
    actionId: "undo_applied",
    approvalToken: token,
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.status, "refused");
  assert.match(res.body.reason, /changed since/);
  assert.equal(existsSync(join(ws, "moved-2.txt")), true);
  assert.equal(existsSync(join(ws, "orig-2.txt")), false);
});

test("verified undo restores files, persists a receipt, and the grant is single-use", async () => {
  const analyzed = await post("/api/recovery-plan/analyze", { executionId: "exec-undo" });
  const token = analyzed.body.approval.token;

  const forged = await post("/api/recovery-plan/execute", {
    executionId: "exec-undo",
    actionId: "undo_applied",
    approvalToken: "rec_forged",
  });
  assert.equal(forged.status, 409);
  assert.equal(forged.body.status, "refused");
  assert.equal(existsSync(join(ws, "moved-3.txt")), true);

  const res = await post("/api/recovery-plan/execute", {
    executionId: "exec-undo",
    actionId: "undo_applied",
    approvalToken: token,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "undone");
  assert.equal(res.body.receiptPersisted, true);
  assert.equal(existsSync(join(ws, "orig-3.txt")), true);
  assert.equal(readFileSync(join(ws, "orig-3.txt"), "utf8"), "content-3");
  assert.equal(existsSync(join(ws, "moved-3.txt")), false);

  const receipts = execOf("exec-undo").recoveryReceipts || [];
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].status, "undone");
  assert.equal(receipts[0].actionId, "undo_applied");
  assert.match(receipts[0].planDigest, /^[0-9a-f]{64}$/);

  const replay = await post("/api/recovery-plan/execute", {
    executionId: "exec-undo",
    actionId: "undo_applied",
    approvalToken: token,
  });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.status, "refused");
  assert.match(replay.body.reason, /already used/);
});

test("safe read-step retry resumes the workflow without repeating completed steps", async () => {
  const analyzed = await post("/api/recovery-plan/analyze", { executionId: "exec-retry" });
  assert.equal(analyzed.status, 200);
  assert.equal(analyzed.body.plan.failedStep.safeToRetry, true);
  assert.ok(analyzed.body.approval.actionIds.includes("retry_failed_step"));

  const res = await post("/api/recovery-plan/execute", {
    executionId: "exec-retry",
    actionId: "retry_failed_step",
    approvalToken: analyzed.body.approval.token,
  });
  assert.equal(res.status, 200);
  assert.ok(["recovered", "resumed"].includes(res.body.status), `unexpected status ${res.body.status}: ${res.body.detail}`);
  const exec = execOf("exec-retry");
  const searches = exec.stepResults.filter((r) => r.action === "docs.search");
  assert.equal(searches.at(-1).status, "completed");
  // Completed step 1 must not have been repeated during resume.
  assert.equal(exec.stepResults.filter((r) => r.action === "tasks.list").length, 1);
  const receipts = exec.recoveryReceipts || [];
  assert.equal(receipts.at(-1)?.actionId, "retry_failed_step");
});

test("dismiss records a server-side receipt without changing anything", async () => {
  const analyzed = await post("/api/recovery-plan/analyze", { executionId: "exec-undo" });
  assert.equal(analyzed.status, 200);
  const res = await post("/api/recovery-plan/execute", {
    executionId: "exec-undo",
    actionId: "dismiss",
    approvalToken: analyzed.body.approval.token,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "dismissed");
  const receipts = execOf("exec-undo").recoveryReceipts || [];
  assert.equal(receipts.at(-1)?.actionId, "dismiss");
  assert.equal(receipts.at(-1)?.status, "dismissed");
});
