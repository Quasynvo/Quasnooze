#!/usr/bin/env node
// Honest Workflow Performance Benchmarks (Phase 6 Step 0).
// Clearly separates:
//   1. workflowEngineMicrobenchmark — lightweight in-memory orchestration overhead only
//   2. diskBackedWorkflowAndReport — real JSON persistence + fsync'd report write + SHA-256 read-back
//   3. realDocumentAndOrganizerWorkload — real isolated temp-folder document search + file move + undo
// Never blends these into a single misleading metric or compares them to real-model inference speed.
import { performance } from "node:perf_hooks";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkflowEngine } from "../src/workflows.js";
import { createDocumentLibrary } from "../src/document-library.js";
import { createFileOrganizer } from "../src/file-organizer.js";

const STEP_COUNTS = [1, 5, 10, 25, 50];
const microResults = [];

for (const count of STEP_COUNTS) {
  let state = null;
  const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, text: `Task ${i}`, done: i % 3 === 0 }));
  const engine = createWorkflowEngine({
    loadState: () => state,
    saveState: (s) => { state = s; },
    services: {
      loadTasks: () => tasks,
      pendingReminders: () => [{ id: "r1", text: "Check inbox", dueAt: new Date().toISOString() }],
      loadMemory: () => ({ facts: [{ text: "Concise mode" }] }),
      docSearch: async () => ({ hits: [{ title: "Spec.md", snippet: "ok" }] }),
    },
  });

  const actions = ["tasks.list", "reminders.list", "memory.list", "summary.build"];
  const steps = Array.from({ length: count }, (_, i) => ({
    id: `s${i + 1}`,
    action: actions[i % actions.length],
    label: `Step ${i + 1}`,
  }));

  const t0 = performance.now();
  const wf = engine.createWorkflow({ name: `Micro-${count}`, steps });
  const tCreate = performance.now() - t0;

  const t1 = performance.now();
  const exec = await engine.executeWorkflow({ workflowId: wf.id, approved: false });
  const tExec = performance.now() - t1;

  microResults.push({
    steps: count,
    createMs: Number(tCreate.toFixed(2)),
    execVerifyMs: Number(tExec.toFixed(2)),
    status: exec.status,
    verified: exec.verified,
    stateBytes: Buffer.byteLength(JSON.stringify(state), "utf8"),
  });
}

// 2. Real disk-backed workflow + fsync'd report + real document library + real file organizer
const tmp = mkdtempSync(join(tmpdir(), "quasnooze-wf-bench-"));
let diskWorkload = null;
try {
  const wfFile = join(tmp, "workflows.json");
  const docsDir = join(tmp, "docs");
  const reportDir = join(tmp, "reports");
  const orgDir = join(tmp, "inbox");
  const journalFile = join(tmp, "journal.json");
  for (const d of [docsDir, reportDir, orgDir]) {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(d, { recursive: true });
  }
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(docsDir, `note-${i}.md`), `# Project Alpha Note ${i}\nBudget allocation milestone ${i} status ready.\n`);
  }
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(orgDir, `invoice-${i}.pdf`), `PDF-PAYLOAD-${i}`);
  }

  let docState = null;
  const docLib = createDocumentLibrary({ loadState: () => docState, saveState: (s) => { docState = s; } });
  docLib.addFolder({ path: docsDir, label: "BenchDocs" });
  const tIdx0 = performance.now();
  await docLib.reindex({ force: true });
  const docIndexMs = Number((performance.now() - tIdx0).toFixed(2));

  let journalEntries = [];
  const journalApi = {
    loadFileJournal: () => {
      if (!existsSync(journalFile)) return journalEntries;
      return JSON.parse(readFileSync(journalFile, "utf8"));
    },
    appendFileJournal: (entry) => {
      journalEntries = journalApi.loadFileJournal();
      journalEntries.push(...(Array.isArray(entry) ? entry : [entry]));
      writeFileSync(journalFile, JSON.stringify(journalEntries));
      return journalEntries;
    },
    updateFileJournalEntry: (id, patch) => {
      journalEntries = journalApi.loadFileJournal();
      const rec = journalEntries.find((e) => e.id === id);
      if (rec) Object.assign(rec, patch);
      writeFileSync(journalFile, JSON.stringify(journalEntries));
      return rec || null;
    },
  };
  let orgState = null;
  const org = createFileOrganizer({ loadState: () => orgState, saveState: (s) => { orgState = s; }, journalApi });
  const orgFolder = org.approveFolder(orgDir, "BenchInbox");

  const diskEngine = createWorkflowEngine({
    loadState: () => (existsSync(wfFile) ? JSON.parse(readFileSync(wfFile, "utf8")) : null),
    saveState: (s) => writeFileSync(wfFile, JSON.stringify(s)),
    services: {
      loadTasks: () => [{ id: "t1", text: "Review invoices", done: false }],
      pendingReminders: () => [{ id: "r1", text: "Send summary", dueAt: new Date().toISOString() }],
      loadMemory: () => ({ facts: [{ text: "Prefers concise IST summaries" }] }),
      docSearch: (opts) => docLib.search(opts),
      organizePlan: (opts) => org.createPlan(opts),
      organizeExecute: (opts) => org.executePlan(opts),
      hasOrganizeFolder: (id) => id === orgFolder.id || id === orgDir,
      isApprovedFolder: (p) => p.startsWith(reportDir) || p.startsWith(docsDir) || p.startsWith(orgDir),
    },
  });

  const wf = diskEngine.createWorkflow({
    name: "Disk-backed E2E routine",
    steps: [
      { id: "s1", action: "docs.search", args: { query: "Budget allocation" }, label: "Search docs" },
      { id: "s2", action: "tasks.list", label: "List tasks" },
      { id: "s3", action: "summary.build", label: "Build summary" },
      { id: "s4", action: "report.save", args: { folder: reportDir, fileName: "daily.md" }, required: true, label: "Save verified report" },
      { id: "s5", action: "organize.plan", args: { folderId: orgFolder.id, strategy: "category" }, label: "Plan moves" },
      { id: "s6", action: "organize.execute", args: { conflictMode: "skip" }, label: "Move 20 files" },
    ],
  });

  const tDisk0 = performance.now();
  const exec = await diskEngine.executeWorkflow({ workflowId: wf.id, approved: true });
  const totalDiskWorkflowMs = Number((performance.now() - tDisk0).toFixed(2));
  const wfFileBytes = readFileSync(wfFile).byteLength;

  diskWorkload = {
    description: "6 real disk-backed steps: 20-doc search, tasks, summary, fsync+SHA-256 report write, 20-file move plan+execute",
    docIndexMs,
    totalDiskWorkflowMs,
    status: exec.status,
    verified: exec.verified,
    workflowStateFileBytes: wfFileBytes,
    reportVerified: exec.stepResults.find((r) => r.action === "report.save")?.verified === true,
    undoBatchId: exec.undoBatchId,
  };
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(JSON.stringify({
  benchmark: "phase-6-workflow-benchmarks",
  note: "Microbenchmark and disk-backed real-I/O measurements are kept strictly separate. Neither measures real LLM inference speed.",
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  rssMB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
  workflowEngineMicrobenchmark: {
    mode: "in-memory fixture orchestration only",
    results: microResults,
  },
  diskBackedRealIoWorkload: diskWorkload,
}, null, 2));
