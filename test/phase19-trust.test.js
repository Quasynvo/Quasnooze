import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("Phase 19 Step 1: central verifyAction() independently verifies workflow_control, workflow_create, task lifecycle & reminder reschedule (positive + negative)", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p19-ver-"));
  process.env.QUASNOOZE_DATA = dataDir;
  process.env.QUASNOOZE_KEY = "";
  const store = await import(`../src/store.js?p19=${Date.now()}`);
  const verify = await import(`../src/verify.js?p19=${Date.now()}`);

  try {
    // Seed workflow state on disk
    const wfA = {
      id: "wf-p19-a",
      name: "Weekly Digest",
      enabled: true,
      version: 2,
      trigger: { kind: "weekly", day: 2, minuteOfDay: 570, timezone: "UTC", label: "weekly on tue at 09:30" },
    };
    const wfB = {
      id: "wf-p19-b",
      name: "Unrelated Routine",
      enabled: true,
      version: 1,
      trigger: { kind: "manual", label: "manual" },
    };
    store.saveWorkflowsState({ workflows: [wfA, wfB], executions: [], triggerRecords: {} });

    // workflow_create positive & negative
    const vCreateOk = await verify.verifyAction("workflow_create", {}, {}, { ok: true, data: { workflowId: wfA.id, trigger: { kind: "weekly" } } });
    assert.equal(vCreateOk.status, "verified");
    const vCreateBad = await verify.verifyAction("workflow_create", {}, {}, { ok: true, data: { workflowId: "wf-missing" } });
    assert.equal(vCreateBad.status, "contradicted");

    // workflow_control reschedule positive
    const vReschedOk = await verify.verifyAction("workflow_control", { action: "reschedule" }, {}, {
      ok: true,
      data: {
        workflowId: wfA.id,
        previousVersion: 1,
        version: 2,
        enabled: true,
        nextRunAt: "2026-12-29T09:30:00.000Z",
        trigger: wfA.trigger,
      },
    });
    assert.equal(vReschedOk.status, "verified");

    // workflow_control reschedule negative: wrong weekday, missing nextRunAt, stalled version
    const vWrongDay = await verify.verifyAction("workflow_control", { action: "reschedule" }, {}, {
      ok: true,
      data: { workflowId: wfA.id, previousVersion: 1, version: 2, enabled: true, nextRunAt: "2026-12-28T09:30:00.000Z", trigger: { ...wfA.trigger, day: 1 } },
    });
    assert.equal(vWrongDay.status, "contradicted");
    const vStalledVer = await verify.verifyAction("workflow_control", { action: "reschedule" }, {}, {
      ok: true,
      data: { workflowId: wfA.id, previousVersion: 2, version: 2, enabled: true, nextRunAt: "2026-12-29T09:30:00.000Z", trigger: wfA.trigger },
    });
    assert.equal(vStalledVer.status, "contradicted");
    const vNoNext = await verify.verifyAction("workflow_control", { action: "reschedule" }, {}, {
      ok: true,
      data: { workflowId: wfA.id, previousVersion: 1, version: 2, enabled: true, nextRunAt: null, trigger: wfA.trigger },
    });
    assert.equal(vNoNext.status, "contradicted");

    // workflow_control pause negative (still enabled on disk) & resume positive
    const vPauseBad = await verify.verifyAction("workflow_control", { action: "pause" }, {}, { ok: true, data: { workflowId: wfA.id } });
    assert.equal(vPauseBad.status, "contradicted");
    const vResumeOk = await verify.verifyAction("workflow_control", { action: "resume" }, {}, { ok: true, data: { workflowId: wfA.id } });
    assert.equal(vResumeOk.status, "verified");

    // workflow_control delete negative (still on disk) & positive (removed while unrelated preserved)
    const vDelStill = await verify.verifyAction("workflow_control", { action: "delete" }, {}, { ok: true, data: { workflowId: wfA.id, otherWorkflowIds: [wfB.id] } });
    assert.equal(vDelStill.status, "contradicted");
    store.saveWorkflowsState({ workflows: [wfB], executions: [], triggerRecords: {} });
    const vDelOk = await verify.verifyAction("workflow_control", { action: "delete" }, {}, { ok: true, data: { workflowId: wfA.id, otherWorkflowIds: [wfB.id] } });
    assert.equal(vDelOk.status, "verified");
    const vDelMissingOther = await verify.verifyAction("workflow_control", { action: "delete" }, {}, { ok: true, data: { workflowId: wfA.id, otherWorkflowIds: ["wf-gone"] } });
    assert.equal(vDelMissingOther.status, "contradicted");

    // Task lifecycle verifiers (reopen_task, cancel_task, update_task)
    store.saveTask({ id: "task-p19-open", title: "Draft Q1 notes", done: false, cancelled: false, dueAt: "2030-05-01T10:00:00.000Z" });
    store.saveTask({ id: "task-p19-canc", title: "Old draft", done: false, cancelled: true });
    assert.equal((await verify.verifyAction("reopen_task", {}, {}, { ok: true, recordId: "task-p19-open" })).status, "verified");
    assert.equal((await verify.verifyAction("reopen_task", {}, {}, { ok: true, recordId: "task-p19-canc" })).status, "contradicted");
    assert.equal((await verify.verifyAction("cancel_task", {}, {}, { ok: true, recordId: "task-p19-canc" })).status, "verified");
    assert.equal((await verify.verifyAction("cancel_task", {}, {}, { ok: true, recordId: "task-p19-open" })).status, "contradicted");
    assert.equal((await verify.verifyAction("update_task", {}, {}, { ok: true, recordId: "task-p19-open", data: { id: "task-p19-open", title: "Draft Q1 notes", dueAt: "2030-05-01T10:00:00.000Z" } })).status, "verified");
    assert.equal((await verify.verifyAction("update_task", {}, {}, { ok: true, recordId: "task-p19-open", data: { id: "task-p19-open", title: "Wrong title" } })).status, "contradicted");

    // reschedule_reminder positive & negative
    const rem = store.addReminder({ id: "rem-p19-1", text: "Check reports", at: "2030-06-01T09:00:00.000Z", channel: "web", fired: false, cancelled: false });
    assert.equal((await verify.verifyAction("reschedule_reminder", {}, {}, { ok: true, recordId: rem.id, data: { id: rem.id, at: "2030-06-01T09:00:00.000Z" } })).status, "verified");
    assert.equal((await verify.verifyAction("reschedule_reminder", {}, {}, { ok: true, recordId: rem.id, data: { id: rem.id, at: "2030-06-02T09:00:00.000Z" } })).status, "contradicted");
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Phase 19 Step 2: auditReply flags contradictory completion claims after permission denial, failure, or contradicted verification", async () => {
  const { auditReply } = await import("../src/guard.js");

  const afterDeny = auditReply({
    reply: "Done: The user denied permission for this action.",
    userText: "Please delete Weekly Digest.",
    trace: [{ tool: "workflow_control", ok: false, denied: true }],
  });
  assert.ok(afterDeny.flags.some((f) => f.code === "contradictory-completion"), "Must flag Done: after permission denial");

  const afterFail = auditReply({
    reply: "All set! Your workflow was updated.",
    userText: "Move Weekly Digest to Monday.",
    trace: [{ tool: "workflow_control", ok: false, denied: false }],
  });
  assert.ok(afterFail.flags.some((f) => f.code === "contradictory-completion"), "Must flag All set! after failed action");

  const honestCancel = auditReply({
    reply: "Cancelled. Your schedule remains unchanged.",
    userText: "Move Weekly Digest to Monday.",
    trace: [{ tool: "workflow_control", ok: false, denied: true }],
  });
  assert.equal(honestCancel.flags.some((f) => f.code === "contradictory-completion"), false);
});
