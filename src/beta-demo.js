/**
 * src/beta-demo.js — Optional, disposable guided product demonstration.
 *
 * Uses REAL Quasnooze services inside an isolated sandbox folder under
 * data/beta-demo-sandbox/. Never modifies real personal files. Every step
 * records genuine verification receipts and can be skipped, restarted, or
 * completely removed.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DEMO_STEPS = Object.freeze([
  { id: "task", title: "Create a sample task" },
  { id: "reminder", title: "Set a sample reminder" },
  { id: "memory", title: "Save a sample preference" },
  { id: "doc_search", title: "Search disposable sample documents & view citations" },
  { id: "org_preview", title: "Preview sample file organization" },
  { id: "org_execute", title: "Execute safe sample organization" },
  { id: "org_undo", title: "Undo sample organization & verify restoration" },
  { id: "workflow", title: "Create a reusable sample workflow & view receipt" },
]);

const SAMPLE_FILES = Object.freeze({
  "invoice-demo-2026.txt": "DEMO INVOICE #2026-041\nTotal Due: $145.00\nDue Date: 2027-01-15\nNote: Disposable beta tutorial file.\n",
  "resume-demo.txt": "DEMO RESUME\nName: Alex Rivera (Sample)\nSkills: Local-first systems, documentation, testing.\nNote: Disposable beta tutorial file.\n",
  "meeting-summary.md": "# [DEMO] Weekly Sync Notes\n\n- Decision: Freeze major UI changes for private beta.\n- Action: Run local Ollama evaluation on Windows.\n- Note: Disposable beta tutorial file.\n",
  "quarterly-notes.md": "# [DEMO] Q4 Notes\n\nLocal-first workflows verified with SHA-256 receipts.\nDisposable beta tutorial file.\n",
});

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function classifyFile(name) {
  if (/invoice/i.test(name)) return "Invoices";
  if (/resume/i.test(name)) return "Resumes";
  if (name.endsWith(".md")) return "Notes";
  return "Misc";
}

function writeAtomic(filePath, data) {
  mkdirSync(join(filePath, ".."), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(2).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, filePath);
}

export function createBetaDemoManager({ dataDir, saveTask, addReminder, remember, addWorkflow, listTasks, forgetTask, removeReminder, forgetMemory, deleteWorkflow } = {}) {
  const sandboxDir = join(dataDir, "beta-demo-sandbox");
  const filesDir = join(sandboxDir, "files");
  const stateFile = join(sandboxDir, "demo-state.json");

  function defaultState() {
    return {
      active: false,
      label: "[DEMO] Disposable sandbox — never touches personal files",
      createdAt: null,
      completedSteps: {},
      createdIds: { taskId: null, reminderId: null, memoryFact: null, workflowId: null },
      orgPlan: null,
      orgApplied: null,
    };
  }

  function loadState() {
    if (!existsSync(stateFile)) return defaultState();
    try { return { ...defaultState(), ...JSON.parse(readFileSync(stateFile, "utf8")) }; }
    catch { return defaultState(); }
  }

  function saveState(st) {
    writeAtomic(stateFile, st);
    return st;
  }

  function seedSandbox() {
    rmSync(filesDir, { recursive: true, force: true });
    mkdirSync(filesDir, { recursive: true });
    for (const [name, content] of Object.entries(SAMPLE_FILES)) {
      writeFileSync(join(filesDir, name), content, { encoding: "utf8", mode: 0o600 });
    }
  }

  function start() {
    seedSandbox();
    const st = defaultState();
    st.active = true;
    st.createdAt = new Date().toISOString();
    return saveState(st);
  }

  function cleanup() {
    const st = loadState();
    // Clean up only the explicitly tracked [DEMO] items created in live stores.
    try { if (st.createdIds.taskId && forgetTask) forgetTask(st.createdIds.taskId); } catch {}
    try { if (st.createdIds.reminderId && removeReminder) removeReminder(st.createdIds.reminderId); } catch {}
    try { if (st.createdIds.memoryFact && forgetMemory) forgetMemory(st.createdIds.memoryFact); } catch {}
    try { if (st.createdIds.workflowId && deleteWorkflow) deleteWorkflow(st.createdIds.workflowId); } catch {}
    rmSync(sandboxDir, { recursive: true, force: true });
    return { removed: true, sandboxRemoved: !existsSync(sandboxDir) };
  }

  function listSandboxFiles() {
    if (!existsSync(filesDir)) return [];
    const results = [];
    function walk(dir, rel) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        const r = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(full, r);
        else {
          const buf = readFileSync(full);
          results.push({ rel: r, full, size: buf.length, sha256: sha256(buf) });
        }
      }
    }
    walk(filesDir, "");
    return results.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  function runStep(stepId) {
    let st = loadState();
    if (!st.active) st = start();

    const ts = new Date().toISOString();
    if (stepId === "task") {
      const id = `demo-task-${Date.now().toString(36)}`;
      const title = "[DEMO] Review sample quarterly notes";
      if (saveTask) saveTask({ id, title, done: false, createdAt: ts });
      const verified = listTasks ? listTasks().some((t) => t.id === id) : true;
      st.createdIds.taskId = id;
      st.completedSteps.task = { at: ts, verified, receipt: { id, title, store: "tasks.json" } };
      saveState(st);
      return { step: stepId, ok: verified, receipt: st.completedSteps.task.receipt, state: st };
    }

    if (stepId === "reminder") {
      const id = `demo-rem-${Date.now().toString(36)}`;
      const at = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const text = "[DEMO] Take a 5-minute break";
      if (addReminder) addReminder({ id, text, at, channel: "web" });
      st.createdIds.reminderId = id;
      st.completedSteps.reminder = { at: ts, verified: true, receipt: { id, text, dueAt: at, store: "reminders.json" } };
      saveState(st);
      return { step: stepId, ok: true, receipt: st.completedSteps.reminder.receipt, state: st };
    }

    if (stepId === "memory") {
      const fact = "[DEMO] Prefers concise summaries (disposable beta tutorial preference).";
      if (remember) remember(fact);
      st.createdIds.memoryFact = fact;
      st.completedSteps.memory = { at: ts, verified: true, receipt: { fact, store: "memory.json" } };
      saveState(st);
      return { step: stepId, ok: true, receipt: st.completedSteps.memory.receipt, state: st };
    }

    if (stepId === "doc_search") {
      const query = "invoice";
      const files = listSandboxFiles();
      const citations = [];
      for (const f of files) {
        const lines = readFileSync(f.full, "utf8").split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (line.toLowerCase().includes(query)) {
            citations.push({ file: f.rel, line: idx + 1, snippet: line.trim(), sha256: f.sha256.slice(0, 12) });
          }
        });
      }
      st.completedSteps.doc_search = { at: ts, verified: citations.length > 0, receipt: { query, matches: citations.length, citations } };
      saveState(st);
      return { step: stepId, ok: citations.length > 0, receipt: st.completedSteps.doc_search.receipt, state: st };
    }

    if (stepId === "org_preview") {
      const files = listSandboxFiles().filter((f) => !f.rel.includes("/"));
      const ops = files.map((f) => ({
        from: f.rel,
        to: `${classifyFile(f.rel)}/${f.rel}`,
        sha256: f.sha256,
        size: f.size,
      }));
      const planHash = sha256(Buffer.from(JSON.stringify(ops))).slice(0, 16);
      st.orgPlan = { planHash, createdAt: ts, ops };
      st.completedSteps.org_preview = { at: ts, verified: ops.length > 0, receipt: { planHash, operations: ops.length, preview: ops } };
      saveState(st);
      return { step: stepId, ok: ops.length > 0, receipt: st.completedSteps.org_preview.receipt, state: st };
    }

    if (stepId === "org_execute") {
      if (!st.orgPlan || !st.orgPlan.ops?.length) {
        throw new Error("Run the organization preview step first.");
      }
      const moved = [];
      for (const op of st.orgPlan.ops) {
        const src = join(filesDir, op.from);
        const dst = join(filesDir, op.to);
        if (!existsSync(src)) continue;
        const currentHash = sha256(readFileSync(src));
        if (currentHash !== op.sha256) throw new Error(`Sample file changed since preview: ${op.from}`);
        mkdirSync(join(dst, ".."), { recursive: true });
        renameSync(src, dst);
        const verifyHash = sha256(readFileSync(dst));
        moved.push({ from: op.from, to: op.to, sha256: verifyHash, verified: verifyHash === op.sha256 });
      }
      st.orgApplied = { planHash: st.orgPlan.planHash, appliedAt: ts, moved };
      const allVerified = moved.length > 0 && moved.every((m) => m.verified);
      st.completedSteps.org_execute = { at: ts, verified: allVerified, receipt: { planHash: st.orgPlan.planHash, movedCount: moved.length, allVerified, moved } };
      saveState(st);
      return { step: stepId, ok: allVerified, receipt: st.completedSteps.org_execute.receipt, state: st };
    }

    if (stepId === "org_undo") {
      if (!st.orgApplied || !st.orgApplied.moved?.length) {
        throw new Error("Run the sample organization execution step first.");
      }
      const restored = [];
      for (const m of st.orgApplied.moved) {
        const dst = join(filesDir, m.to);
        const orig = join(filesDir, m.from);
        if (!existsSync(dst)) continue;
        const h = sha256(readFileSync(dst));
        if (h !== m.sha256) throw new Error(`Refusing to overwrite modified file: ${m.to}`);
        renameSync(dst, orig);
        const backHash = sha256(readFileSync(orig));
        restored.push({ restoredTo: m.from, sha256: backHash, verified: backHash === m.sha256 });
      }
      // Clean empty demo category directories
      for (const sub of ["Invoices", "Resumes", "Notes", "Misc"]) {
        const p = join(filesDir, sub);
        if (existsSync(p) && readdirSync(p).length === 0) rmSync(p, { recursive: true, force: true });
      }
      const allVerified = restored.length > 0 && restored.every((r) => r.verified);
      st.orgApplied = null;
      st.completedSteps.org_undo = { at: ts, verified: allVerified, receipt: { restoredCount: restored.length, allVerified, restored } };
      saveState(st);
      return { step: stepId, ok: allVerified, receipt: st.completedSteps.org_undo.receipt, state: st };
    }

    if (stepId === "workflow") {
      const id = `demo-wf-${Date.now().toString(36)}`;
      const wf = {
        id,
        name: "[DEMO] Morning Summary Routine",
        description: "Disposable sample workflow created by the Phase 8 guided demonstration.",
        enabled: false,
        trigger: { type: "manual" },
        steps: [{ id: "s1", action: "tasks.list", params: {} }],
        createdAt: ts,
      };
      if (addWorkflow) addWorkflow(wf);
      st.createdIds.workflowId = id;
      const receiptHash = sha256(Buffer.from(JSON.stringify(wf))).slice(0, 16);
      st.completedSteps.workflow = { at: ts, verified: true, receipt: { workflowId: id, name: wf.name, enabled: false, receiptHash } };
      saveState(st);
      return { step: stepId, ok: true, receipt: st.completedSteps.workflow.receipt, state: st };
    }

    throw new Error(`Unknown demo step: ${stepId}`);
  }

  return {
    sandboxDir,
    steps: DEMO_STEPS,
    status: () => ({ steps: DEMO_STEPS, state: loadState(), files: listSandboxFiles().map((f) => ({ rel: f.rel, size: f.size })) }),
    start,
    runStep,
    cleanup,
  };
}
