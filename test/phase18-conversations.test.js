import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { extractTarget, toolFamily } from "../src/agent/referents.js";
import { selectToolsForTurn } from "../src/tool-router.js";
import {
  CONTRADICTED,
  EXECUTION_STATUS,
  UNVERIFIED,
  VERIFIED,
  resolveExecutionStatus,
} from "../src/verify.js";

function runInIsolatedData(code) {
  const dataDir = mkdtempSync(join(os.tmpdir(), "qz-p18-conv-"));
  try {
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, PINCH_DATA: dataDir, QUASNOOZE_ENCRYPT_AT_REST: "off" },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(res.status, 0, `${res.stderr}\n${res.stdout}`);
    return JSON.parse(res.stdout.trim().split("\n").pop());
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

test("Phase 18 referents: lifecycle tools stay in their object families and retain targets", () => {
  assert.equal(toolFamily("reopen_task"), "task");
  assert.equal(toolFamily("reschedule_reminder"), "reminder");
  assert.equal(toolFamily("workflow_control"), "workflow");
  assert.equal(toolFamily("workflow_inspect"), "workflow");

  assert.deepEqual(
    extractTarget("reopen_task", { id: "t-1" }, { ok: true, data: { title: "Prepare presentation" } }),
    { target: "Prepare presentation", summary: "reopen_task: Prepare presentation" },
  );
  assert.deepEqual(
    extractTarget("reschedule_reminder", { id: "r-1", when: "2026-12-29T09:30:00+05:30" }, { ok: true, data: { text: "Call Ranjith" } }),
    { target: "Call Ranjith", summary: "reschedule_reminder: Call Ranjith" },
  );
  assert.deepEqual(
    extractTarget("workflow_control", { workflowId: "wf-1", action: "pause" }, { ok: true, data: { workflowId: "wf-1" } }),
    { target: "wf-1", summary: "workflow_control (pause): wf-1" },
  );
  assert.equal(
    extractTarget("workflow_inspect", { workflowId: "wf-1" }, { ok: true }),
    null,
    "read-only workflow_inspect must not overwrite the active referent",
  );
});

test("Phase 18 tool-router: short natural follow-ups keep required lifecycle & inspect tools", () => {
  const makeIt = selectToolsForTurn({ text: "Actually make it Friday." });
  assert.ok(makeIt.names.has("update_task"), '"Actually make it Friday." must route update_task');
  assert.ok(makeIt.names.has("reschedule_reminder"), '"Actually make it Friday." must route reschedule_reminder');

  const undoTask = selectToolsForTurn({ text: "Undo that." });
  assert.ok(undoTask.names.has("reopen_task"), '"Undo that." must route reopen_task');

  const nextRun = selectToolsForTurn({ text: "When will it run next?" });
  assert.ok(nextRun.names.has("workflow_inspect"), '"When will it run next?" must route workflow_inspect');
});

test("Phase 18 Conversation A: task add -> reschedule -> reschedule -> complete -> reopen -> list pending (same ID, zero duplicates)", () => {
  const out = runInIsolatedData(`
    import { TOOL_MAP } from "./src/tools.js";
    import { loadTasks } from "./src/store.js";
    import { verifyAction } from "./src/verify.js";

    const ctx = { sessionId: "conv-a" };
    const t1 = "2027-01-10T17:00:00+05:30";
    const t2 = "2027-01-10T18:00:00+05:30";
    const t3 = "2027-01-15T18:00:00+05:30";

    const added = await TOOL_MAP.get("add_task").run({ title: "Prepare presentation", due: t1 }, ctx);
    const idAfterAdd = loadTasks()[0]?.id;

    const u1 = await TOOL_MAP.get("update_task").run({ match: "Prepare presentation", due: t2 }, ctx);
    const v1 = await verifyAction("update_task", { match: "Prepare presentation", due: t2 }, ctx, u1);

    const u2 = await TOOL_MAP.get("update_task").run({ match: "Prepare presentation", due: t3 }, ctx);
    const v2 = await verifyAction("update_task", { match: "Prepare presentation", due: t3 }, ctx, u2);

    const done = await TOOL_MAP.get("complete_task").run({ title: "Prepare presentation" }, ctx);
    const afterDone = loadTasks()[0];

    const reopened = await TOOL_MAP.get("reopen_task").run({ id: idAfterAdd }, ctx);
    const vReopen = await verifyAction("reopen_task", { id: idAfterAdd }, ctx, reopened);
    const afterReopen = loadTasks();

    const pending = await TOOL_MAP.get("list_tasks").run({ view: "open" }, ctx);
    console.log(JSON.stringify({
      addedOk: added.ok,
      idAfterAdd,
      u1Ok: u1.ok, v1: v1.status,
      u2Ok: u2.ok, v2: v2.status,
      doneOk: done.ok, doneState: afterDone?.status || afterDone?.done,
      reopenedOk: reopened.ok, vReopen: vReopen.status,
      finalCount: afterReopen.length,
      finalId: afterReopen[0]?.id,
      finalDue: afterReopen[0]?.due || afterReopen[0]?.dueAt,
      pendingOut: pending.output,
    }));
  `);

  assert.equal(out.addedOk, true);
  assert.ok(out.idAfterAdd);
  assert.equal(out.u1Ok, true);
  assert.equal(out.v1, VERIFIED);
  assert.equal(out.u2Ok, true);
  assert.equal(out.v2, VERIFIED);
  assert.equal(out.doneOk, true);
  assert.equal(out.reopenedOk, true);
  assert.equal(out.vReopen, VERIFIED);
  assert.equal(out.finalCount, 1, "must never create duplicate tasks across edits/reopen");
  assert.equal(out.finalId, out.idAfterAdd, "must maintain the exact same task ID");
  assert.match(out.pendingOut, /Prepare presentation/);
});

test("Phase 18 Conversation B: reminder add -> reschedule 9:30 -> reschedule Monday -> list -> cancel", () => {
  const out = runInIsolatedData(`
    import { TOOL_MAP } from "./src/tools.js";
    import { pendingReminders } from "./src/store.js";
    import { verifyAction } from "./src/verify.js";

    const ctx = { sessionId: "conv-b" };
    const w1 = "2027-01-11T09:00:00+05:30";
    const w2 = "2027-01-11T09:30:00+05:30";
    const w3 = "2027-01-18T09:30:00+05:30";

    const rAdd = await TOOL_MAP.get("remind").run({ text: "Call Ranjith", when: w1 }, ctx);
    const id = pendingReminders()[0]?.id;

    const r1 = await TOOL_MAP.get("reschedule_reminder").run({ id, when: w2 }, ctx);
    const v1 = await verifyAction("reschedule_reminder", { id, when: w2 }, ctx, r1);

    const r2 = await TOOL_MAP.get("reschedule_reminder").run({ id, when: w3 }, ctx);
    const v2 = await verifyAction("reschedule_reminder", { id, when: w3 }, ctx, r2);

    const listed = await TOOL_MAP.get("list_reminders").run({}, ctx);
    const countBeforeCancel = pendingReminders().length;

    const cancelled = await TOOL_MAP.get("cancel_reminder").run({ id }, ctx);
    const countAfterCancel = pendingReminders().length;

    console.log(JSON.stringify({
      rAddOk: rAdd.ok,
      r1Ok: r1.ok, v1: v1.status,
      r2Ok: r2.ok, v2: v2.status,
      listedOut: listed.output,
      countBeforeCancel,
      cancelledOk: cancelled.ok,
      countAfterCancel,
    }));
  `);

  assert.equal(out.rAddOk, true);
  assert.equal(out.r1Ok, true);
  assert.equal(out.v1, VERIFIED);
  assert.equal(out.r2Ok, true);
  assert.equal(out.v2, VERIFIED);
  assert.match(out.listedOut, /Call Ranjith/);
  assert.equal(out.countBeforeCancel, 1);
  assert.equal(out.cancelledOk, true);
  assert.equal(out.countAfterCancel, 0);
});

test("Phase 18 Conversation G: ambiguity refuses mutation and asks for clarification", () => {
  const out = runInIsolatedData(`
    import { TOOL_MAP } from "./src/tools.js";
    import { loadTasks, pendingReminders } from "./src/store.js";

    const ctx = { sessionId: "conv-g" };
    await TOOL_MAP.get("add_task").run({ title: "Review invoice Alpha", due: "2027-01-12T10:00:00+05:30" }, ctx);
    await TOOL_MAP.get("add_task").run({ title: "Review invoice Beta", due: "2027-01-13T10:00:00+05:30" }, ctx);
    const taskRes = await TOOL_MAP.get("update_task").run({ match: "Review invoice", due: "2027-01-20T10:00:00+05:30" }, ctx);

    await TOOL_MAP.get("remind").run({ text: "Call Alex North", when: "2027-01-12T09:00:00+05:30" }, ctx);
    await TOOL_MAP.get("remind").run({ text: "Call Alex South", when: "2027-01-13T09:00:00+05:30" }, ctx);
    const remRes = await TOOL_MAP.get("cancel_reminder").run({ query: "Call Alex" }, ctx);

    console.log(JSON.stringify({
      taskOk: taskRes.ok,
      taskClarify: Boolean(taskRes.needsClarification),
      taskOut: taskRes.output,
      tasksRemaining: loadTasks().length,
      remOk: remRes.ok,
      remOut: remRes.output,
      remsRemaining: pendingReminders().length,
    }));
  `);

  assert.equal(out.taskOk, false, "ambiguous update_task must refuse mutation");
  assert.equal(out.taskClarify, true);
  assert.equal(out.tasksRemaining, 2);
  assert.equal(out.remOk, false, "ambiguous cancel_reminder must refuse blind multi-cancel");
  assert.equal(out.remsRemaining, 2);
});

test("Phase 18 trustworthy completion status mapping never promotes unverified or contradicted results", () => {
  assert.equal(resolveExecutionStatus({ ok: true, verification: VERIFIED }), EXECUTION_STATUS.VERIFIED);
  assert.equal(resolveExecutionStatus({ ok: true, verification: CONTRADICTED }), EXECUTION_STATUS.FAILED);
  assert.equal(resolveExecutionStatus({ ok: true, verification: UNVERIFIED }), EXECUTION_STATUS.UNVERIFIED);
  assert.equal(resolveExecutionStatus({ ok: true, partial: true, verification: VERIFIED }), EXECUTION_STATUS.PARTIALLY_COMPLETED);
  assert.equal(resolveExecutionStatus({ ok: false, awaitingApproval: true }), EXECUTION_STATUS.AWAITING_APPROVAL);
  assert.equal(resolveExecutionStatus({ ok: false, cancelled: true }), EXECUTION_STATUS.CANCELLED);
  assert.equal(resolveExecutionStatus({ ok: true, rolledBack: true }), EXECUTION_STATUS.ROLLED_BACK);
});
