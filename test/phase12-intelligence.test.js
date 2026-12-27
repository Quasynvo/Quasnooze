import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { createDocumentLibrary } from "../src/document-library.js";
import { createFileOrganizer } from "../src/file-organizer.js";
import { createWorkflowEngine } from "../src/workflows.js";
import { buildFlagshipTools, registerFlagshipTools } from "../src/flagship-tools.js";
import { TOOL_MAP, DANGEROUS } from "../src/tools.js";
import { summarizeTurnReferents } from "../src/agent/referents.js";
import { parseWhen, parseClock } from "../src/timeparse.js";
import { matchFastIntent } from "../src/fast-path.js";
import { parseIndianAmount, formatInr, indianFinancialYearRange } from "../src/indian-context.js";

test("Phase 12: flagship tools register safely with approval gates on consequential actions", () => {
  const docLibrary = createDocumentLibrary({ loadState: () => null, saveState: () => {} });
  const fileOrganizer = createFileOrganizer({ loadState: () => null, saveState: () => {} });
  const workflowStudio = createWorkflowEngine({ loadState: () => null, saveState: () => {}, services: {} });

  const names = registerFlagshipTools({ docLibrary, fileOrganizer, workflowStudio });
  for (const name of [
    "docs_search", "docs_compare", "docs_ask",
    "organize_list_folders", "organize_plan", "organize_execute", "organize_undo",
    "workflow_list", "workflow_create", "workflow_run",
  ]) {
    assert.ok(names.includes(name), `${name} must be registered`);
    assert.ok(TOOL_MAP.has(name), `${name} must exist in production TOOL_MAP`);
  }
  // Consequential mutations MUST require owner approval
  assert.equal(DANGEROUS.has("organize_execute"), true);
  assert.equal(DANGEROUS.has("organize_undo"), true);
  assert.equal(DANGEROUS.has("workflow_run"), true);
  // Read-only discovery/planning tools stay prompt-free
  assert.equal(DANGEROUS.has("docs_search"), false);
  assert.equal(DANGEROUS.has("docs_compare"), false);
  assert.equal(DANGEROUS.has("docs_ask"), false);
  assert.equal(DANGEROUS.has("organize_plan"), false);
  assert.equal(DANGEROUS.has("workflow_create"), false);
});

test("Phase 12: connected multi-step flow across documents, file organizer + undo, and workflows", async () => {
  const root = mkdtempSync(join(tmpdir(), "qz-p12-flow-"));
  try {
    const docsDir = join(root, "project");
    mkdirSync(docsDir, { recursive: true });
    const v1 = join(docsDir, "proposal-v1.md");
    const v2 = join(docsDir, "proposal-v2.md");
    const pdf = join(docsDir, "invoice-gst.pdf");
    writeFileSync(v1, "Project Phoenix Proposal v1\nTotal Budget: ₹1,00,000\nDeadline: Friday\n");
    writeFileSync(v2, "Project Phoenix Proposal v2\nTotal Budget: ₹1,20,000\nDeadline: Friday\n");
    writeFileSync(pdf, "Invoice GST amount 1,20,000 PDF untouched");

    let docState = null;
    let orgState = null;
    let wfState = null;
    const journal = [];

    const docLibrary = createDocumentLibrary({
      loadState: () => docState,
      saveState: (s) => { docState = structuredClone(s); },
    });
    docLibrary.addFolder({ path: docsDir, label: "Project" });
    await docLibrary.reindex({ force: false });

    const fileOrganizer = createFileOrganizer({
      loadState: () => orgState,
      saveState: (s) => { orgState = structuredClone(s); },
      journalApi: {
        loadFileJournal: () => journal,
        appendFileJournal: (e) => { journal.push(e); return journal; },
        updateFileJournalEntry: (id, patch) => Object.assign(journal.find((j) => j.id === id) || {}, patch),
        updateFileJournalEntries: (updates) => {
          const items = updates.map((u) => journal.find((j) => j.id === u.id));
          if (items.some((x) => !x)) return { ok: false };
          updates.forEach((u, i) => Object.assign(items[i], u.patch));
          return { ok: true };
        },
      },
    });
    const [approvedFolder] = fileOrganizer.approveFolders([{ path: docsDir, label: "Project" }]);

    const workflowStudio = createWorkflowEngine({
      loadState: () => wfState,
      saveState: (s) => { wfState = structuredClone(s); },
      services: {
        docSearch: (opts) => docLibrary.search(opts),
        docCompare: (opts) => docLibrary.compare(opts),
        organizePlan: (opts) => fileOrganizer.createPlan(opts),
        organizeExecute: (opts) => fileOrganizer.executePlan(opts),
        isApprovedFolder: (p) => String(p).startsWith(docsDir),
      },
    });

    const byName = new Map(buildFlagshipTools({ docLibrary, fileOrganizer, workflowStudio }).map((t) => [t.name, t]));

    // 1. Search documents with Indian amount phrase
    const searchRes = await byName.get("docs_search").run({ query: "budget 1,20,000" });
    assert.equal(searchRes.ok, true);
    assert.ok(searchRes.data.count >= 1);
    assert.equal(searchRes.data.parsedAmount, 120000);

    // 2. Compare two latest versions (read-only, cites actual change)
    const cmpRes = await byName.get("docs_compare").run({ leftPath: v1, rightPath: v2 });
    assert.equal(cmpRes.ok, true);
    assert.match(cmpRes.output, /1,00,000/);
    assert.match(cmpRes.output, /1,20,000/);

    // 3. Plan organization leaving PDFs untouched
    const planRes = await byName.get("organize_plan").run({
      folderId: approvedFolder.id,
      strategy: "category",
      excludeExts: [".pdf"],
    });
    assert.equal(planRes.ok, true);
    assert.ok(planRes.data.planId && planRes.data.planHash);

    // Reject tampered hash (zero false completion)
    const badExec = await byName.get("organize_execute").run({
      planId: planRes.data.planId,
      planHash: "badhash",
    });
    assert.equal(badExec.ok, false);
    assert.equal(existsSync(v1), true);

    // 4. Execute approved plan & verify PDF untouched
    const execRes = await byName.get("organize_execute").run({
      planId: planRes.data.planId,
      planHash: planRes.data.planHash,
    });
    assert.equal(execRes.ok, true);
    assert.equal(execRes.data.verified, true);
    assert.equal(existsSync(pdf), true, "excluded PDF must remain untouched");

    // 5. Undo batch & independently verify original bytes restored
    const undoRes = await byName.get("organize_undo").run({ batchId: execRes.data.batchId });
    assert.equal(undoRes.ok, true);
    assert.equal(existsSync(v1), true);
    assert.match(readFileSync(v1, "utf8"), /1,00,000/);

    // 6. Recurring Friday summary workflow: MUST ask for folder clarification when reportFolder is missing
    const wfNeedsFolder = await byName.get("workflow_create").run({
      request: "Every Friday at 5 PM prepare a summary of documents updated this week and save it",
      enable: true,
    });
    assert.equal(wfNeedsFolder.ok, false);
    assert.equal(wfNeedsFolder.data.needsClarification, true);
    assert.equal(wfNeedsFolder.data.missingParam, "reportFolder");
    assert.equal(workflowStudio.getOverview().workflows.length, 0, "must not persist while clarification is pending");

    // 7. Create with approved reportFolder -> MUST preserve Friday 17:00, docs.search (7d), summary.build, report.save, and stay disabled!
    const wfRes = await byName.get("workflow_create").run({
      request: "Every Friday at 5 PM prepare a summary of documents updated this week and save it",
      reportFolder: docsDir,
      timezone: "Asia/Kolkata",
      enable: true, // tool MUST still force enabled=false because report.save is consequential
    });
    assert.equal(wfRes.ok, true);
    assert.equal(wfRes.data.hasConsequential, true, "report.save must be classified consequential from ACTION_CATALOG");
    assert.equal(wfRes.data.enabled, false, "consequential scheduled workflow must stay disabled until explicit approval");
    assert.equal(wfRes.data.trigger.kind, "weekly");
    assert.equal(wfRes.data.trigger.day, 5, "must preserve Friday (day 5)");
    assert.equal(wfRes.data.trigger.minuteOfDay, 1020, "must preserve 17:00 (minuteOfDay 1020)");
    assert.equal(wfRes.data.trigger.timezone, "Asia/Kolkata");
    assert.deepEqual(
      wfRes.data.steps.map((s) => s.action),
      ["docs.search", "summary.build", "report.save"],
      "must preserve exact parsed steps including report.save",
    );
    assert.equal(wfRes.data.steps[0].args.days, 7);
    const listRes = await byName.get("workflow_list").run({});
    assert.equal(listRes.ok, true);
    assert.match(listRes.output, new RegExp(wfRes.data.workflowId));

    // 8. Verify unapproved folder returns honest ok=false
    const deniedPlan = await byName.get("organize_plan").run({ folderId: "not-approved" });
    assert.equal(deniedPlan.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Phase 12: multi-turn task lifecycle (add, update, clarify ambiguity, cancel) verified on disk", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "qz-p12-tasks-"));
  try {
    const run = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `import assert from "node:assert/strict";
       import { TOOL_MAP } from "./src/tools.js";
       import { loadTasks } from "./src/store.js";

       const add = await TOOL_MAP.get("add_task").run({ title: "prepare my project presentation" });
       assert.equal(add.ok, true);
       assert.equal(loadTasks().length, 1);

       // Update due date to Friday, then time to 4 PM
       const u1 = await TOOL_MAP.get("update_task").run({ match: "project presentation", due: "Friday" });
       assert.equal(u1.ok, true);
       const friDate = new Date(loadTasks()[0].dueAt);
       assert.equal(friDate.getDay(), 5);

       const u2 = await TOOL_MAP.get("update_task").run({ match: "project presentation", due: "4 PM" });
       assert.equal(u2.ok, true);
       const updatedDate = new Date(loadTasks()[0].dueAt);
       assert.equal(updatedDate.getDay(), 5, "clock-only follow-up must keep Friday");
       assert.equal(updatedDate.getHours(), 16);

       // Ambiguous second matching task -> complete_task & cancel_task must refuse to guess
       await TOOL_MAP.get("add_task").run({ title: "review project presentation slides" });
       const ambComplete = await TOOL_MAP.get("complete_task").run({ title: "project presentation" });
       assert.equal(ambComplete.ok, false);
       assert.match(ambComplete.output, /Multiple open tasks match/);

       const ambCancel = await TOOL_MAP.get("cancel_task").run({ title: "project presentation" });
       assert.equal(ambCancel.ok, false);
       assert.equal(loadTasks().length, 2);

       // Cancel specific task by ID -> independently verified marked cancelled (retained in history)
       const cancel = await TOOL_MAP.get("cancel_task").run({ title: add.recordId });
       assert.equal(cancel.ok, true);
       const openAfterCancel = loadTasks().filter((t) => !t.done && !t.cancelled);
       const cancelledAfter = loadTasks().filter((t) => Boolean(t.cancelled));
       assert.equal(openAfterCancel.length, 1);
       assert.equal(openAfterCancel[0].title, "review project presentation slides");
       assert.equal(cancelledAfter.length, 1);
       assert.equal(cancelledAfter[0].id, add.recordId);
       assert.equal(cancelledAfter[0].done, false);

       // Verify reminder persists and reads back cleanly
       const rem = await TOOL_MAP.get("remind").run({ text: "call Priya", when: "tomorrow evening at six" });
       assert.equal(rem.ok, true);
       assert.ok(rem.recordId);`,
    ], { env: { ...process.env, PINCH_DATA: dataDir, QUASNOOZE_DATA: dataDir }, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Phase 12: referent extraction covers remind (args.text), update_task, cancel_task & flagship tools", () => {
  const ref = summarizeTurnReferents({
    executed: [
      { name: "remind", args: { text: "Call Priya", when: "tomorrow evening at six" }, result: { ok: true, output: "ok" }, effectiveOk: true },
      { name: "cancel_task", args: { title: "t_1" }, result: { ok: true, output: "Cancelled task: Demo", data: { cancelledId: "t_1", cancelledTitle: "Demo" } }, effectiveOk: true },
      { name: "docs_compare", args: { leftPath: "/a.md", rightPath: "/b.md" }, result: { ok: true, output: "diff" }, effectiveOk: true },
      { name: "organize_execute", args: { planId: "p1", planHash: "h1" }, result: { ok: true, output: "ok", data: { batchId: "b99" } }, effectiveOk: true },
      { name: "workflow_create", args: { request: "Every Friday" }, result: { ok: true, output: "ok", data: { workflowId: "wf_7" } }, effectiveOk: true },
    ],
  });
  assert.equal(ref.targets.reminder.target, "Call Priya");
  assert.equal(ref.targets.task.target, "Demo");
  assert.equal(ref.targets.document.target, "/b.md");
  assert.equal(ref.targets.organize.target, "b99");
  assert.equal(ref.targets.workflow.target, "wf_7");
});

test("Phase 12: Indian English dates, times, lakh/crore/INR amounts & financial year range", () => {
  // Reference: Wednesday 2026-10-28 10:00 local
  const NOW = new Date("2026-10-28T10:00:00");

  // "tomorrow evening at six" -> Oct 29, 18:00
  const tomEve = parseWhen("tomorrow evening at six", NOW);
  assert.ok(tomEve);
  assert.equal(tomEve.at.getDate(), 29);
  assert.equal(tomEve.at.getHours(), 18);
  assert.equal(tomEve.at.getMinutes(), 0);

  // "day after tomorrow" -> Oct 30, 09:00 default
  const dat = parseWhen("day after tomorrow", NOW);
  assert.ok(dat);
  assert.equal(dat.at.getDate(), 30);
  assert.equal(dat.at.getHours(), 9);

  // "next Friday at 10 AM" -> Friday Oct 30 (or Nov 6 if within 2 days)
  const fri = parseWhen("next Friday at 10 AM", NOW);
  assert.ok(fri);
  assert.equal(fri.at.getDay(), 5);
  assert.equal(fri.at.getHours(), 10);

  // Word-clock edge cases
  assert.deepEqual(parseClock("half past six evening"), { h: 18, m: 30 });
  assert.deepEqual(parseClock("quarter to ten morning"), { h: 9, m: 45 });
  assert.equal(parseClock("13pm"), null);

  // Indian number parsing & INR formatting
  assert.equal(parseIndianAmount("one lakh twenty thousand"), 120_000);
  assert.equal(parseIndianAmount("2.5 lakh"), 250_000);
  assert.equal(parseIndianAmount("1 crore 25 lakh"), 12_500_000);
  assert.equal(parseIndianAmount("invoice for ₹1,20,000"), 120_000);
  assert.equal(parseIndianAmount("Rs. 45,000.50"), 45_000.5);
  assert.equal(parseIndianAmount("show the latest GST invoice"), null);
  assert.equal(formatInr(120_000), "₹1,20,000");

  // Indian financial year (April 1 – March 31)
  const lastFy = indianFinancialYearRange(new Date("2026-10-28T10:00:00Z"), { offsetYears: -1 });
  assert.equal(lastFy.startIso, "2025-04-01");
  assert.equal(lastFy.endIso, "2026-03-31");
  assert.equal(lastFy.label, "FY 2025-26");

  // Fast-path natural phrasing (both word orders + list queries)
  assert.equal(matchFastIntent("Remind me tomorrow evening at six to call Priya.")?.name, "remind");
  assert.equal(matchFastIntent("Remind me to call Priya next Friday at 10 AM")?.name, "remind");
  assert.equal(matchFastIntent("Show my tasks")?.name, "list_tasks");
  assert.equal(matchFastIntent("List my pending reminders")?.name, "list_reminders");
});
