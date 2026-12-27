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

const { TOOL_MAP } = await import("../src/tools.js");
const { loadTasks, saveTask, loadReminders, pendingReminders, removeReminder, deleteTask } = await import("../src/store.js");
const { selectToolsForTurn } = await import("../src/tool-router.js");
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

test("Phase 16: tasks support duplicate prevention, complete/reopen lifecycle, and ambiguity clarification", async () => {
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

  // Complete -> reopen preserves task without deleting
  const done = await TOOL_MAP.get("complete_task").run({ title: "proposal" });
  assert.equal(done.ok, true);
  assert.equal(loadTasks()[0].done, true);

  const reopened = await TOOL_MAP.get("reopen_task").run({ title: "proposal" });
  assert.equal(reopened.ok, true);
  assert.equal(loadTasks()[0].done, false);
  assert.equal(loadTasks()[0].id, first.recordId);

  // Ambiguous reopen asks clarification
  await TOOL_MAP.get("add_task").run({ title: "Send proposal deck" });
  await TOOL_MAP.get("complete_task").run({ title: "Review project proposal" });
  await TOOL_MAP.get("complete_task").run({ title: "Send proposal deck" });
  const ambig = await TOOL_MAP.get("reopen_task").run({ title: "proposal" });
  assert.equal(ambig.ok, false);
  assert.equal(ambig.needsClarification, true);
});

test("Phase 16: reminders prevent duplicates, support DST-aware reschedule_reminder, and refuse blind multi-cancel", async () => {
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

  // Clock-only reschedule preserves intended day (2030-06-15 -> 11:00 IST = 05:30 UTC)
  const moved = await TOOL_MAP.get("reschedule_reminder").run({ id: r1.recordId, when: "11am" });
  assert.equal(moved.ok, true);
  const updated = pendingReminders().find((r) => r.id === r1.recordId);
  assert.equal(updated.at, "2030-06-15T05:30:00.000Z");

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

test("Phase 16: HTTP /api/tasks & /api/reminders enforce strict ISO dates, dedup, dueAt edits & views", async () => {
  clearTasksAndReminders();
  const srv = createQuasnoozeServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    // Reject invalid Gregorian rollover in /api/tasks & /api/reminders
    const badTask = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Bad date task", dueAt: "2030-02-29T10:00Z" }),
    });
    assert.equal(badTask.status, 400);

    const badRem = await fetch(`${base}/api/reminders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Bad date rem", at: "2030-04-31T09:00+05:30" }),
    });
    assert.equal(badRem.status, 400);

    // Valid task with future dueAt + dedup check
    const createdRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Quarterly tax check", dueAt: "2030-06-20T10:00+05:30" }),
    });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.dueAt, "2030-06-20T04:30:00.000Z");

    const dupRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "quarterly tax check" }),
    });
    assert.equal(dupRes.status, 200);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.duplicate, true);
    assert.equal(dupBody.id, created.id);

    // Seed one overdue task directly to verify ?view=overdue vs ?view=upcoming
    saveTask({ id: "t-overdue-1", title: "Old overdue item", done: false, cancelled: false, dueAt: "2020-01-01T00:00:00.000Z" });
    const overdue = await (await fetch(`${base}/api/tasks?view=overdue`)).json();
    assert.equal(overdue.length, 1);
    assert.equal(overdue[0].id, "t-overdue-1");
    const upcoming = await (await fetch(`${base}/api/tasks?view=upcoming`)).json();
    assert.equal(upcoming.some((t) => t.id === created.id), true);

    // Cancel & clearDueAt update
    const cancelRes = await fetch(`${base}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: created.id, cancelled: true, clearDueAt: true }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelled = await cancelRes.json();
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.dueAt, undefined);
    const cancelledView = await (await fetch(`${base}/api/tasks?view=cancelled`)).json();
    assert.equal(cancelledView.some((t) => t.id === created.id), true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test("Phase 16: workflow_control supports pause, resume, reschedule, last_run, why_failed, delete & routing", async () => {
  let state = null;
  const wfEngine = createWorkflowEngine({
    loadState: () => state,
    saveState: (s) => { state = s; },
    services: { listTasks: () => [], listReminders: () => [] },
  });
  const tools = buildFlagshipTools({ workflowStudio: wfEngine });
  const wfTool = tools.find((t) => t.name === "workflow_control");
  assert.ok(wfTool);

  const created = wfEngine.createWorkflow({
    name: "Weekly Status Digest",
    description: "Summarizes pending tasks every Friday.",
    trigger: "every Friday at 17:00",
    enabled: true,
    steps: [{ id: "s1", action: "tasks.list", params: {} }],
  });

  // Pause & resume
  const paused = await wfTool.run({ action: "pause", name: "Status Digest" });
  assert.equal(paused.ok, true);
  assert.equal(wfEngine.getOverview().workflows.find((w) => w.id === created.id).enabled, false);

  const resumed = await wfTool.run({ action: "resume", workflowId: created.id });
  assert.equal(resumed.ok, true);
  assert.equal(wfEngine.getOverview().workflows.find((w) => w.id === created.id).enabled, true);

  // Reschedule to Monday
  const moved = await wfTool.run({ action: "reschedule", workflowId: created.id, schedule: "every Monday at 09:00" });
  assert.equal(moved.ok, true);
  assert.match(moved.output, /\bmon(?:day)?\b/i);

  // Run once & inspect last verified run
  const run = await wfEngine.executeWorkflow({ workflowId: created.id, approved: true });
  assert.equal(run.status, "VERIFIED");
  const lastOk = await wfTool.run({ action: "last_run", workflowId: created.id });
  assert.equal(lastOk.ok, true);
  assert.ok(lastOk.output.includes(run.executionId));

  // No failures recorded yet
  const whyFail = await wfTool.run({ action: "why_failed", workflowId: created.id });
  assert.equal(whyFail.ok, true);
  assert.match(whyFail.output, /no failed/i);

  // Routing check for everyday follow-ups
  assert.ok(selectToolsForTurn({ text: "Pause that routine" }).names.has("workflow_control"));
  assert.ok(selectToolsForTurn({ text: "Move it to Monday" }).names.has("workflow_control"));
  assert.ok(selectToolsForTurn({ text: "Why did it fail?" }).names.has("workflow_control"));
  assert.ok(selectToolsForTurn({ text: "Actually make that 11am" }).names.has("reschedule_reminder"));
  assert.ok(selectToolsForTurn({ text: "Reopen my proposal task" }).names.has("reopen_task"));

  // Delete cleanly
  const del = await wfTool.run({ action: "delete", workflowId: created.id });
  assert.equal(del.ok, true);
  assert.equal(wfEngine.getOverview().workflows.length, 0);
});
