import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

const tmpData = mkdtempSync(join(os.tmpdir(), "qz-p17-data-"));
const tmpWs = mkdtempSync(join(os.tmpdir(), "qz-p17-ws-"));
process.env.PINCH_DATA = tmpData;
process.env.PINCH_WORKSPACE = tmpWs;
process.env.OWNER_TIMEZONE = "Asia/Kolkata";
process.env.PINCH_KEY = "";
process.env.PINCH_NO_OPEN = "1";

const { TOOL_MAP } = await import("../src/tools.js");
const { loadTasks, deleteTask } = await import("../src/store.js");
const { createWorkflowEngine, parseScheduleStrict } = await import("../src/workflows.js");
const { buildFlagshipTools } = await import("../src/flagship-tools.js");
const { createQuasnoozeServer } = await import("../src/server.js");

test.after(() => {
  rmSync(tmpData, { recursive: true, force: true });
  rmSync(tmpWs, { recursive: true, force: true });
});

function clearTasks() {
  for (const t of loadTasks()) deleteTask(t.id);
}

test("Phase 17 Step 0: parseScheduleStrict handles all 8 review phrases without silent fallback to manual", () => {
  const fixedNow = new Date("2026-12-27T08:00:00.000Z"); // Sunday
  const tz = "America/New_York";

  const mon = parseScheduleStrict("Move this to Monday at 5 PM.", { fallbackTimezone: tz, now: fixedNow });
  assert.equal(mon.ok, true);
  assert.equal(mon.trigger.kind, "weekly");
  assert.equal(mon.trigger.day, 1);
  assert.equal(mon.trigger.minuteOfDay, 17 * 60);
  assert.equal(mon.trigger.timezone, tz, "must preserve existing timezone");

  const ambigWeekday = parseScheduleStrict("Change it to every weekday at 9.", { fallbackTimezone: tz, now: fixedNow });
  assert.equal(ambigWeekday.ok, false);
  assert.equal(ambigWeekday.needsClarification, true);
  assert.equal(ambigWeekday.reason, "ambiguous_time");

  for (const vague of ["Run it sometime later.", "Schedule it whenever useful."]) {
    const res = parseScheduleStrict(vague, { fallbackTimezone: tz, now: fixedNow });
    assert.equal(res.ok, false, `must reject vague phrase: ${vague}`);
    assert.equal(res.needsClarification, true);
    assert.equal(res.reason, "unrecognized_schedule");
  }

  const ordinal = parseScheduleStrict("Every second Tuesday.", { fallbackTimezone: tz, now: fixedNow });
  assert.equal(ordinal.ok, false);
  assert.equal(ordinal.reason, "unsupported_recurrence");

  const explicitManual = parseScheduleStrict("Change this to manual.", { fallbackTimezone: tz, now: fixedNow });
  assert.equal(explicitManual.ok, true);
  assert.equal(explicitManual.explicitManual, true);
  assert.equal(explicitManual.trigger.kind, "manual");

  const tomorrowEve = parseScheduleStrict("Run it tomorrow evening.", { fallbackTimezone: tz, now: fixedNow });
  assert.equal(tomorrowEve.ok, true);
  assert.equal(tomorrowEve.trigger.kind, "once");
  assert.equal(tomorrowEve.trigger.timezone, tz);
  assert.ok(Date.parse(tomorrowEve.trigger.at) > fixedNow.getTime());

  const badTz = parseScheduleStrict("Move the schedule to an invalid timezone.", { fallbackTimezone: tz, now: fixedNow });
  assert.equal(badTz.ok, false);
  assert.equal(badTz.reason, "invalid_timezone");

  const badIana = parseScheduleStrict("every Monday at 5 PM Mars/Olympus", { fallbackTimezone: tz, now: fixedNow });
  assert.equal(badIana.ok, false);
  assert.equal(badIana.reason, "invalid_timezone");
});

test("Phase 17 Step 0: workflow_control reschedule preserves existing schedule on failure, preserves timezone/paused state & verifies nextRunAt", async () => {
  let state = null;
  const wfEngine = createWorkflowEngine({
    loadState: () => state,
    saveState: (s) => { state = s; },
    services: { listTasks: () => [], listReminders: () => [] },
  });
  const wfControl = buildFlagshipTools({ workflowStudio: wfEngine }).find((t) => t.name === "workflow_control");
  const wf = wfEngine.createWorkflow({
    name: "Evening Summary",
    trigger: { kind: "weekly", day: 5, minuteOfDay: 1020, timezone: "Europe/London", label: "weekly on fri at 17:00 Europe/London" },
    enabled: true,
    steps: [{ id: "s1", action: "tasks.list", params: {} }],
  });
  const origVersion = wf.version;
  const origNext = wf.nextRunAt;

  for (const bad of [
    "Run it sometime later.",
    "Every second Tuesday.",
    "Change it to every weekday at 9.",
    "Move the schedule to an invalid timezone.",
    "every Monday at 5 PM Fake/Zone",
  ]) {
    const res = await wfControl.run({ action: "reschedule", workflowId: wf.id, schedule: bad });
    assert.equal(res.ok, false, `must refuse: ${bad}`);
    assert.equal(res.needsClarification, true);
    const after = wfEngine.getOverview().workflows.find((w) => w.id === wf.id);
    assert.equal(after.trigger.kind, "weekly");
    assert.equal(after.trigger.day, 5);
    assert.equal(after.trigger.timezone, "Europe/London");
    assert.equal(after.version, origVersion);
    assert.equal(after.nextRunAt, origNext);
  }

  // Valid natural move preserves Europe/London timezone & enabled state & recomputes nextRunAt
  const moved = await wfControl.run({ action: "reschedule", workflowId: wf.id, schedule: "Move this to Monday at 5 PM." });
  assert.equal(moved.ok, true);
  assert.equal(moved.data.trigger.kind, "weekly");
  assert.equal(moved.data.trigger.day, 1);
  assert.equal(moved.data.trigger.timezone, "Europe/London");
  assert.equal(moved.data.enabled, true);
  assert.ok(moved.data.nextRunAt);

  // Paused workflow stays paused when rescheduled
  await wfControl.run({ action: "pause", workflowId: wf.id });
  const movedPaused = await wfControl.run({ action: "reschedule", workflowId: wf.id, schedule: "every Wednesday at 10 AM" });
  assert.equal(movedPaused.ok, true);
  assert.equal(movedPaused.data.enabled, false);
  assert.equal(movedPaused.data.nextRunAt, null);
  assert.equal(movedPaused.data.trigger.timezone, "Europe/London");

  // Explicit manual conversion allowed when user asks for it
  const manual = await wfControl.run({ action: "reschedule", workflowId: wf.id, schedule: "Change this to manual." });
  assert.equal(manual.ok, true);
  assert.equal(manual.data.trigger.kind, "manual");
  assert.equal(manual.data.nextRunAt, null);
});

test("Phase 17 Step 0: HTTP PATCH /api/workflows/:id rejects invalid/ambiguous schedule strings with 400", async () => {
  const srv = createQuasnoozeServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const createRes = await fetch(`${base}/api/workflows`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "HTTP Reschedule Guard Test",
        trigger: "every Friday at 17:00",
        enabled: true,
        steps: [{ id: "s1", action: "tasks.list", params: {} }],
      }),
    });
    assert.equal(createRes.status, 201);
    const wf = (await createRes.json()).workflow;

    const bad = await fetch(`${base}/api/workflows/${encodeURIComponent(wf.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trigger: "Run it sometime later." }),
    });
    assert.equal(bad.status, 400);

    const check = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === wf.id);
    assert.equal(check.trigger.kind, "weekly");
    assert.equal(check.trigger.day, 5);
    assert.equal(check.version, wf.version);

    await fetch(`${base}/api/workflows/${encodeURIComponent(wf.id)}`, { method: "DELETE" });
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test("Phase 17 Step 1: conversational add_task supports dated tasks, distinct-date separation, minute-bucket dedup, allowDuplicate & invalid/past rejection", async () => {
  clearTasks();
  const addTask = TOOL_MAP.get("add_task");
  const cancelTask = TOOL_MAP.get("cancel_task");
  const reopenTask = TOOL_MAP.get("reopen_task");

  // Create dated task via strict ISO-offset (7-digit PowerShell compatible)
  const t1 = await addTask.run({ title: "Prepare my presentation", due: "2030-07-10T10:00:00.1234567+05:30" });
  assert.equal(t1.ok, true);
  assert.equal(t1.data.dueAt, "2030-07-10T04:30:00.123Z");

  // Same title + SAME due minute deduplicates
  const t1Dup = await addTask.run({ title: "  prepare my presentation  ", due: "2030-07-10T10:00+05:30" });
  assert.equal(t1Dup.ok, true);
  assert.equal(t1Dup.duplicate, true);
  assert.equal(t1Dup.recordId, t1.recordId);

  // Same title + DIFFERENT due date is NOT merged
  const t2 = await addTask.run({ title: "Prepare my presentation", due: "2030-07-17T10:00+05:30" });
  assert.equal(t2.ok, true);
  assert.equal(t2.duplicate, undefined);
  assert.notEqual(t2.recordId, t1.recordId);

  // Explicit allowDuplicate creates a separate intentional copy even with identical due date
  const t3 = await addTask.run({ title: "Prepare my presentation", due: "2030-07-10T10:00+05:30", allowDuplicate: true });
  assert.equal(t3.ok, true);
  assert.equal(t3.duplicate, undefined);
  assert.equal(loadTasks().length, 3);
  deleteTask(t3.recordId);

  // Natural-language due date works ("tomorrow at 10 AM")
  const nat = await addTask.run({ title: "Call vendor", due: "tomorrow at 10 AM" });
  assert.equal(nat.ok, true);
  assert.ok(nat.data.dueAt);

  // Invalid Gregorian date & past date refused with zero persistence
  const beforeCount = loadTasks().length;
  const bad = await addTask.run({ title: "Bad task", due: "2030-02-29T10:00Z" });
  assert.equal(bad.ok, false);
  assert.equal(bad.needsClarification, true);
  const past = await addTask.run({ title: "Past task", due: "2020-01-01T10:00Z" });
  assert.equal(past.ok, false);
  assert.equal(past.needsClarification, true);
  assert.equal(loadTasks().length, beforeCount);

  // Cancel t2 -> retained in cancelled history -> restore t2 preserves dueAt
  const c = await cancelTask.run({ title: t2.recordId });
  assert.equal(c.ok, true);
  const cRec = loadTasks().find((t) => t.id === t2.recordId);
  assert.equal(cRec.cancelled, true);
  assert.equal(cRec.dueAt, "2030-07-17T04:30:00.000Z");

  const r = await reopenTask.run({ id: t2.recordId });
  assert.equal(r.ok, true);
  const rRec = loadTasks().find((t) => t.id === t2.recordId);
  assert.equal(rRec.cancelled, false);
  assert.equal(rRec.done, false);
  assert.equal(rRec.dueAt, "2030-07-17T04:30:00.000Z");
});
