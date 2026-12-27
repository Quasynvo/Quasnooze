import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

const tmpData = mkdtempSync(join(os.tmpdir(), "qz-p16-data-"));
const tmpWs = mkdtempSync(join(os.tmpdir(), "qz-p16-ws-"));
process.env.PINCH_DATA = tmpData;
process.env.PINCH_WORKSPACE = tmpWs;
process.env.OWNER_TIMEZONE = "Asia/Kolkata";
process.env.PINCH_KEY = "";
process.env.PINCH_NO_OPEN = "1";

const { TOOL_MAP, DANGEROUS } = await import("../src/tools.js");
const { loadTasks, saveTask, loadReminders, pendingReminders, removeReminder, deleteTask } = await import("../src/store.js");
const { selectToolsForTurn } = await import("../src/tool-router.js");
const { parseStrictIsoOffset } = await import("../src/timeparse.js");
const { createWorkflowEngine } = await import("../src/workflows.js");
const { buildFlagshipTools } = await import("../src/flagship-tools.js");
const { createQuasnoozeServer } = await import("../src/server.js");

test.after(() => {
  rmSync(tmpData, { recursive: true, force: true });
  rmSync(tmpWs, { recursive: true, force: true });
});

function clearTasksAndReminders() {
  for (const t of loadTasks()) deleteTask(t.id);
  for (const r of loadReminders()) removeReminder(r.id);
}

test("Phase 16.1 Step 1: strict ISO-offset parser supports 1–9 fractional digits (PowerShell 7-digit 'o') and rejects malformed/trailing text", () => {
  const validCases = [
    ["2030-01-10T10:00:00Z", 0],
    ["2030-01-10T10:00:00.1Z", 100],
    ["2030-01-10T10:00:00.12Z", 120],
    ["2030-01-10T10:00:00.123Z", 123],
    ["2030-01-10T10:00:00.123456Z", 123],
    ["2030-01-10T10:00:00.1234567Z", 123],
    ["2030-01-10T10:00:00.123456789Z", 123],
    ["2030-01-10T10:00:00.1234567+05:30", 123],
  ];
  for (const [iso, expectedMs] of validCases) {
    const parsed = parseStrictIsoOffset(iso, { exact: true });
    assert.equal(parsed?.valid, true, `expected valid for ${iso}`);
    assert.equal(parsed.ms, expectedMs, `ms mismatch for ${iso}`);
  }
  // Confirm exact UTC shift for IST offset
  const ist = parseStrictIsoOffset("2030-01-10T10:00:00.1234567+05:30", { exact: true });
  assert.equal(new Date(ist.utcMs).toISOString(), "2030-01-10T04:30:00.123Z");

  // Reject invalid dates, malformed fractional seconds, invalid offsets, and surrounding garbage
  const invalidCases = [
    "2030-02-29T10:00:00Z",          // non-leap year
    "2030-04-31T10:00:00Z",          // April has 30 days
    "2030-01-10T24:00:00Z",          // hour out of bounds
    "2030-01-10T10:60:00Z",          // minute out of bounds
    "2030-01-10T10:00:60Z",          // second out of bounds
    "2030-01-10T10:00:00.Z",         // empty fractional part
    "2030-01-10T10:00:00.1234567890Z", // 10 fractional digits
    "2030-01-10T10:00:00.12aZ",      // non-digit fractional part
    "2030-01-10T10:00:00+15:00",     // offset > +14:00
    "2030-01-10T10:00:00-13:00",     // offset < -12:00
    "2030-01-10T10:00:00",           // missing timezone offset
    "prefix 2030-01-10T10:00:00Z",   // leading text
    "2030-01-10T10:00:00Z trailing", // trailing text
  ];
  for (const bad of invalidCases) {
    const parsed = parseStrictIsoOffset(bad, { exact: true });
    assert.equal(parsed?.valid, false, `expected invalid for ${bad}, got ${JSON.stringify(parsed)}`);
  }
});

test("Phase 16.1 Step 2: unified OPEN/COMPLETED/CANCELLED task lifecycle (cancel preserves history, reopen restores, dedup & allowDuplicate)", async () => {
  clearTasksAndReminders();

  const first = await TOOL_MAP.get("add_task").run({ title: "Review project proposal" });
  assert.equal(first.ok, true);
  assert.ok(first.recordId);

  // Duplicate retry returns existing record instead of creating a second copy
  const dup = await TOOL_MAP.get("add_task").run({ title: "  review project proposal  " });
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.recordId, first.recordId);
  assert.equal(loadTasks().length, 1);

  // Explicit allowDuplicate creates a separate intentional copy
  const copy = await TOOL_MAP.get("add_task").run({ title: "Review project proposal", allowDuplicate: true });
  assert.equal(copy.ok, true);
  assert.equal(copy.duplicate, undefined);
  assert.notEqual(copy.recordId, first.recordId);
  assert.equal(loadTasks().length, 2);
  deleteTask(copy.recordId);

  // cancel_task MUST retain record with cancelled:true, cancelledAt, done:false (never delete!)
  const cancelled = await TOOL_MAP.get("cancel_task").run({ title: "proposal" });
  assert.equal(cancelled.ok, true);
  const retained = loadTasks().find((t) => t.id === first.recordId);
  assert.ok(retained, "cancelled task must remain persisted in task store");
  assert.equal(retained.cancelled, true);
  assert.equal(retained.done, false);
  assert.ok(retained.cancelledAt);

  // Repeated cancel is idempotent (duplicate: true) and keeps original cancelledAt
  const reCancel = await TOOL_MAP.get("cancel_task").run({ title: first.recordId });
  assert.equal(reCancel.ok, true);
  assert.equal(reCancel.duplicate, true);
  assert.equal(loadTasks().find((t) => t.id === first.recordId).cancelledAt, retained.cancelledAt);

  // list_tasks excludes cancelled by default & returns them for view="cancelled"
  const activeList = await TOOL_MAP.get("list_tasks").run({});
  assert.doesNotMatch(activeList.output, /Review project proposal/);
  const cancelledList = await TOOL_MAP.get("list_tasks").run({ view: "cancelled" });
  assert.match(cancelledList.output, /Review project proposal/);
  assert.match(cancelledList.output, /\[cancelled\]/);

  // Reopen cancelled task -> OPEN (clears cancelledAt)
  const restored = await TOOL_MAP.get("reopen_task").run({ id: first.recordId });
  assert.equal(restored.ok, true);
  const restoredRec = loadTasks().find((t) => t.id === first.recordId);
  assert.equal(restoredRec.done, false);
  assert.equal(restoredRec.cancelled, false);
  assert.equal(restoredRec.cancelledAt, undefined);

  // Complete -> reopen preserves task ID & clears completedAt
  const done = await TOOL_MAP.get("complete_task").run({ title: "proposal" });
  assert.equal(done.ok, true);
  const doneRec = loadTasks().find((t) => t.id === first.recordId);
  assert.equal(doneRec.done, true);
  assert.equal(doneRec.cancelled, false);
  assert.ok(doneRec.completedAt);

  const reopened = await TOOL_MAP.get("reopen_task").run({ title: "proposal" });
  assert.equal(reopened.ok, true);
  const finalRec = loadTasks().find((t) => t.id === first.recordId);
  assert.equal(finalRec.done, false);
  assert.equal(finalRec.cancelled, false);
  assert.equal(finalRec.completedAt, undefined);
  assert.equal(finalRec.id, first.recordId);

  // Ambiguous reopen asks clarification
  await TOOL_MAP.get("add_task").run({ title: "Send proposal deck" });
  await TOOL_MAP.get("complete_task").run({ title: "Review project proposal" });
  await TOOL_MAP.get("complete_task").run({ title: "Send proposal deck" });
  const ambig = await TOOL_MAP.get("reopen_task").run({ title: "proposal" });
  assert.equal(ambig.ok, false);
  assert.equal(ambig.needsClarification, true);
});

test("Phase 16.1: reminders prevent duplicates, allow distinct times, support DST-aware reschedule_reminder, and refuse blind multi-cancel", async () => {
  clearTasksAndReminders();

  const r1 = await TOOL_MAP.get("remind").run({ text: "Review proposal draft", when: "2030-06-15T10:00+05:30" });
  assert.equal(r1.ok, true);
  assert.ok(r1.recordId);

  // Same text + same minute bucket deduplicates cleanly
  const r1Dup = await TOOL_MAP.get("remind").run({ text: "review proposal draft", when: "2030-06-15T10:00+05:30" });
  assert.equal(r1Dup.ok, true);
  assert.equal(r1Dup.duplicate, true);
  assert.equal(r1Dup.recordId, r1.recordId);
  assert.equal(pendingReminders().length, 1);

  // Same text at a DISTINCT time is allowed
  const rDistinct = await TOOL_MAP.get("remind").run({ text: "Review proposal draft", when: "2030-06-15T14:00+05:30" });
  assert.equal(rDistinct.ok, true);
  assert.equal(rDistinct.duplicate, undefined);
  assert.equal(pendingReminders().length, 2);
  removeReminder(rDistinct.recordId);

  // Clock-only reschedule preserves intended day (2030-06-15 -> 11:00 IST = 05:30 UTC)
  const moved = await TOOL_MAP.get("reschedule_reminder").run({ id: r1.recordId, when: "11am" });
  assert.equal(moved.ok, true);
  assert.equal(pendingReminders().find((r) => r.id === r1.recordId).at, "2030-06-15T05:30:00.000Z");

  // Invalid Gregorian rollover date refused with zero persistence
  const bad = await TOOL_MAP.get("reschedule_reminder").run({ id: r1.recordId, when: "2030-02-29T10:00Z" });
  assert.equal(bad.ok, false);
  assert.equal(bad.needsClarification, true);
  assert.equal(pendingReminders().find((r) => r.id === r1.recordId).at, "2030-06-15T05:30:00.000Z");

  // Second reminder with overlapping keyword -> cancel_reminder refuses blind multi-delete
  const r2 = await TOOL_MAP.get("remind").run({ text: "Review budget sheet", when: "2030-06-16T09:00+05:30" });
  assert.equal(r2.ok, true);
  const ambigCancel = await TOOL_MAP.get("cancel_reminder").run({ query: "Review" });
  assert.equal(ambigCancel.ok, false);
  assert.equal(ambigCancel.needsClarification, true);
  assert.equal(pendingReminders().length, 2, "neither reminder may be deleted when ambiguous");

  // Exact ID cancel removes only target
  const exactCancel = await TOOL_MAP.get("cancel_reminder").run({ id: r2.recordId });
  assert.equal(exactCancel.ok, true);
  assert.equal(pendingReminders().length, 1);
  assert.equal(pendingReminders()[0].id, r1.recordId);
});

test("Phase 16.1 Step 1 & 2: HTTP /api/tasks & /api/reminders accept 7-digit PowerShell ISO timestamps, reject trailing text/contradictory states, and separate due dates", async () => {
  clearTasksAndReminders();
  const srv = createQuasnoozeServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    // Reject invalid Gregorian rollover, trailing text, and 10-digit fractional seconds
    for (const badAt of [
      "2030-02-29T10:00Z",
      "2030-04-31T09:00+05:30",
      "2030-06-20T10:00:00Z trailing",
      "2030-06-20T10:00:00.1234567890Z",
    ]) {
      const rTask = await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Bad date task", dueAt: badAt }),
      });
      assert.equal(rTask.status, 400, `task rejected ${badAt}`);
      const rRem = await fetch(`${base}/api/reminders`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Bad date rem", at: badAt }),
      });
      assert.equal(rRem.status, 400, `reminder rejected ${badAt}`);
    }

    // Accept PowerShell 7-digit round-trip timestamp ("o") on /api/reminders
    const psIso = "2030-06-21T10:00:00.1234567Z";
    const psRemRes = await fetch(`${base}/api/reminders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Installer probe", at: psIso }),
    });
    assert.equal(psRemRes.status, 201);
    const psRem = await psRemRes.json();
    assert.equal(psRem.at, "2030-06-21T10:00:00.123Z");

    // Same reminder with distinct time is NOT silently merged
    const psRemLater = await fetch(`${base}/api/reminders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Installer probe", at: "2030-06-21T12:00:00.1234567Z" }),
    });
    assert.equal(psRemLater.status, 201);

    // Valid task with future dueAt + exact duplicate check + distinct dueAt allowed
    const createdRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Quarterly tax check", dueAt: "2030-06-20T10:00:00.1234567+05:30" }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.dueAt, "2030-06-20T04:30:00.123Z");

    const dupRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "quarterly tax check", dueAt: "2030-06-20T10:00+05:30" }),
    });
    assert.equal(dupRes.status, 200);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.duplicate, true);
    assert.equal(dupBody.id, created.id);

    const diffDueRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Quarterly tax check", dueAt: "2030-07-20T10:00+05:30" }),
    });
    assert.equal(diffDueRes.status, 201);

    // Reject contradictory { done: true, cancelled: true }
    const contra = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: created.id, done: true, cancelled: true }),
    });
    assert.equal(contra.status, 400);

    // Seed one overdue task directly to verify ?view=overdue vs ?view=upcoming
    saveTask({ id: "t-overdue-1", title: "Old overdue item", done: false, cancelled: false, dueAt: "2020-01-01T00:00:00.000Z" });
    const overdue = await (await fetch(`${base}/api/tasks?view=overdue`)).json();
    assert.equal(overdue.length, 1);
    assert.equal(overdue[0].id, "t-overdue-1");
    const upcoming = await (await fetch(`${base}/api/tasks?view=upcoming`)).json();
    assert.equal(upcoming.some((t) => t.id === created.id), true);

    // Cancel & clearDueAt update -> shows in ?view=cancelled with cancelledAt
    const cancelRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: created.id, cancelled: true, clearDueAt: true }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelled = await cancelRes.json();
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.done, false);
    assert.ok(cancelled.cancelledAt);
    assert.equal(cancelled.dueAt, undefined);
    const cancelledView = await (await fetch(`${base}/api/tasks?view=cancelled`)).json();
    assert.equal(cancelledView.some((t) => t.id === created.id), true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test("Phase 16.1 Step 3: workflow_inspect (read-only) vs workflow_control (dangerous:true approval), needsReview guard & routing", async () => {
  // Verify production tool registry enforces dangerous:true on workflow_control and NOT on workflow_inspect
  assert.equal(DANGEROUS.has("workflow_control"), true, "workflow_control must require explicit owner approval");
  assert.equal(DANGEROUS.has("workflow_inspect"), false, "workflow_inspect must remain read-only without unnecessary prompts");

  let state = null;
  const wfEngine = createWorkflowEngine({
    loadState: () => state,
    saveState: (s) => { state = s; },
    services: { listTasks: () => [], listReminders: () => [] },
  });
  const tools = buildFlagshipTools({ workflowStudio: wfEngine });
  const wfControl = tools.find((t) => t.name === "workflow_control");
  const wfInspect = tools.find((t) => t.name === "workflow_inspect");
  assert.ok(wfControl && wfControl.dangerous === true);
  assert.ok(wfInspect && wfInspect.dangerous === false);

  const created = wfEngine.createWorkflow({
    name: "Weekly Status Digest",
    description: "Summarizes pending tasks every Friday.",
    trigger: "every Friday at 17:00",
    enabled: true,
    steps: [{ id: "s1", action: "tasks.list", params: {} }],
  });

  // Pause & resume with disk verification
  const paused = await wfControl.run({ action: "pause", name: "Status Digest" });
  assert.equal(paused.ok, true);
  assert.equal(wfEngine.getOverview().workflows.find((w) => w.id === created.id).enabled, false);

  const resumed = await wfControl.run({ action: "resume", workflowId: created.id });
  assert.equal(resumed.ok, true);
  assert.equal(wfEngine.getOverview().workflows.find((w) => w.id === created.id).enabled, true);

  // Imported workflow needing review cannot be resumed via conversation
  const imported = wfEngine.createWorkflow({
    name: "Imported Digest",
    trigger: "every Friday at 18:00",
    enabled: false,
    steps: [{ id: "s1", action: "tasks.list", params: {} }],
  }, { imported: true });
  const blockedResume = await wfControl.run({ action: "resume", workflowId: imported.id });
  assert.equal(blockedResume.ok, false);
  assert.equal(blockedResume.needsClarification, true);
  assert.equal(wfEngine.getOverview().workflows.find((w) => w.id === imported.id).enabled, false);

  // Reschedule reports previous & new schedule
  const moved = await wfControl.run({ action: "reschedule", workflowId: created.id, schedule: "every Monday at 09:00" });
  assert.equal(moved.ok, true);
  assert.match(moved.output, /\bmon(?:day)?\b/i);
  assert.ok(moved.data.previousSchedule);

  // Run once & inspect last verified run via read-only workflow_inspect
  const run = await wfEngine.executeWorkflow({ workflowId: created.id, approved: true });
  assert.equal(run.status, "VERIFIED");
  const lastOk = await wfInspect.run({ action: "last_run", workflowId: created.id });
  assert.equal(lastOk.ok, true);
  assert.ok(lastOk.output.includes(run.executionId));

  // No failures recorded yet
  const whyFail = await wfInspect.run({ action: "why_failed", workflowId: created.id });
  assert.equal(whyFail.ok, true);
  assert.match(whyFail.output, /no failed/i);

  // Routing cleanly separates read-only inspection vs approval-gated mutations
  assert.ok(selectToolsForTurn({ text: "Pause that routine" }).names.has("workflow_control"));
  assert.ok(selectToolsForTurn({ text: "Move it to Monday" }).names.has("workflow_control"));
  assert.ok(selectToolsForTurn({ text: "Why did it fail?" }).names.has("workflow_inspect"));
  assert.ok(!selectToolsForTurn({ text: "Why did it fail?" }).names.has("workflow_control"));
  assert.ok(selectToolsForTurn({ text: "Actually make that 11am" }).names.has("reschedule_reminder"));
  assert.ok(selectToolsForTurn({ text: "Reopen my proposal task" }).names.has("reopen_task"));

  // Delete cleanly with verification
  const del = await wfControl.run({ action: "delete", workflowId: created.id });
  assert.equal(del.ok, true);
  assert.equal(wfEngine.getOverview().workflows.some((w) => w.id === created.id), false);
});
