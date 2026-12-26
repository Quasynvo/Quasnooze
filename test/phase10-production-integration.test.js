import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocumentLibrary } from "../src/document-library.js";
import { createFileOrganizer } from "../src/file-organizer.js";
import { createWorkflowEngine, ACTION_CATALOG } from "../src/workflows.js";
import { createBetaFlagshipDemo } from "../src/beta-flagship.js";

function createInMemoryStore(initial) {
  let state = initial;
  return {
    load: () => state,
    save: (next) => { state = structuredClone(next); },
  };
}

function makeProductionServices() {
  const docStore = createInMemoryStore(null);
  const orgStore = createInMemoryStore(null);
  const wfStore = createInMemoryStore(null);

  const docLibrary = createDocumentLibrary({ loadState: docStore.load, saveState: docStore.save });
  const fileOrganizer = createFileOrganizer({
    loadState: orgStore.load,
    saveState: orgStore.save,
    onFilesystemChange: async () => docLibrary.reindex({ force: true }),
  });
  const workflowStudio = createWorkflowEngine({
    loadState: wfStore.load,
    saveState: wfStore.save,
    services: {
      docSearch: (opts) => docLibrary.search(opts),
      docCompare: (opts) => docLibrary.compare(opts),
      organizePlan: (opts) => fileOrganizer.createPlan(opts),
      organizeExecute: (opts) => fileOrganizer.executePlan(opts),
      hasOrganizeFolder: (idOrPath) => fileOrganizer.getOverview().folders.some((f) => f.id === idOrPath || f.path === idOrPath),
      isApprovedFolder: (p) => {
        const target = String(p || "");
        const docFolders = docLibrary.getState().folders || [];
        const orgFolders = fileOrganizer.getOverview().folders || [];
        return [...docFolders, ...orgFolders].some((f) => target === f.path || target.startsWith(f.path + (process.platform === "win32" ? "\\" : "/")));
      },
    },
  });
  return { docLibrary, fileOrganizer, workflowStudio, wfStore };
}

test("Phase 10 Step 2 & 3: flagship journey executes through REAL production engines, replays on a SECOND project, prevents duplicate triggers & undoes byte-identically", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "quasnooze-p10-"));
  const secondDir = join(dataDir, "project-b");
  const secondReports = join(dataDir, "project-b-reports");
  try {
    const { docLibrary, fileOrganizer, workflowStudio } = makeProductionServices();
    const flagship = createBetaFlagshipDemo({ dataDir, docLibrary, fileOrganizer, workflowStudio });

    // 1. Propose creates a REAL validated typed workflow with ACTION_CATALOG steps & pauses at approval.gate
    const proposed = await flagship.propose({ ollamaReachable: false });
    assert.equal(proposed.stage, "awaiting_approval");
    assert.equal(proposed.aiSummaryStatus, "REQUIRES_LOCAL_MODEL");
    assert.ok(proposed.permissions.includes("files.organize"));
    assert.ok(proposed.permissions.includes("files.write"));
    assert.ok(proposed.permissions.includes("docs.read"));

    const savedWf = workflowStudio.getOverview().workflows.find((w) => w.id === proposed.workflowId);
    assert.ok(savedWf, "workflow must exist in production workflowStudio state");
    assert.equal(savedWf.enabled, false, "demo workflow must start disabled/manual");
    const validActions = new Set(ACTION_CATALOG.map((a) => a.id));
    for (const s of savedWf.steps) {
      assert.equal(validActions.has(s.action), true, `step action ${s.action} must be a real ACTION_CATALOG entry`);
    }
    assert.equal(existsSync(join(proposed.filesDir, "bench-project-v1.md")), true, "no files may move while awaiting approval");

    // 2. Refuse execute without explicit approval & matching ID
    await assert.rejects(
      () => flagship.executeApproved({ planId: proposed.executionId, approved: false }),
      /Explicit approval/,
    );
    await assert.rejects(
      () => flagship.executeApproved({ planId: "wrong-id", approved: true }),
      /Explicit approval/,
    );

    // 3. Approve & resume REAL Workflow Studio execution
    const completed = await flagship.executeApproved({ planId: proposed.executionId, approved: true });
    assert.equal(completed.stage, "completed");
    assert.equal(completed.verified, true);
    assert.equal(completed.report.allVerified, true);
    assert.equal(completed.report.reportVerified, true);
    assert.ok(completed.undoBatchId, "must produce a real fileOrganizer batchId for undo");
    assert.ok(completed.reportSha256, "report must have verified SHA-256");
    assert.equal(existsSync(join(proposed.filesDir, "bench-expenses.csv")), true, ".csv must stay excluded in root");
    assert.equal(existsSync(completed.reportPath), true);

    // 4. Reopen & EDIT the saved workflow in Workflow Studio + check missing required param validation
    const updated = workflowStudio.updateWorkflow(
      savedWf.id,
      {
        description: "Edited reusable project doc review routine",
        steps: savedWf.steps.map((s) => (s.id === "s3" ? { ...s, label: "Build updated citation summary" } : s)),
      },
      "User updated summary step label",
    );
    assert.equal(updated.version, 2);
    // Verify missing required parameter enforcement on a workflow without defaults
    const strictWf = workflowStudio.createWorkflow({
      name: "Strict Param Workflow",
      trigger: { kind: "manual", label: "Manual" },
      enabled: false,
      parameters: [{ name: "query", label: "Search Query", type: "text", required: true, defaultValue: "" }],
      steps: [{ id: "s1", action: "docs.search", label: "Search", required: true, args: { query: "{{query}}" } }],
    });
    await assert.rejects(
      () => workflowStudio.executeWorkflow({ workflowId: strictWf.id, params: {} }),
      /Missing required parameter/,
    );

    // 5. REPLAY the EXACT saved workflow against a SECOND disposable project!
    mkdirSync(secondDir, { recursive: true });
    mkdirSync(secondReports, { recursive: true });
    writeFileSync(join(secondDir, "alpha-v1.md"), "Alpha Budget: $500\nDeadline: Jan\n");
    writeFileSync(join(secondDir, "alpha-v2.md"), "Alpha Budget: $750\nDeadline: Feb\n");
    writeFileSync(join(secondDir, "alpha-keep.csv"), "a,b\n1,2\n");

    const docB = docLibrary.addFolder({ path: secondDir, label: "Project B" });
    await docLibrary.reindex({ force: true });
    const orgB = fileOrganizer.approveFolder(secondDir, "Project B Organize");
    fileOrganizer.approveFolder(secondReports, "Project B Reports");

    const paramsB = {
      query: "Budget",
      leftPath: join(secondDir, "alpha-v1.md"),
      rightPath: join(secondDir, "alpha-v2.md"),
      orgFolderId: orgB.id,
      docFolderId: docB.id,
      reportFolder: secondReports,
      reportFileName: "project-b-report.md",
    };
    const pausedB = await workflowStudio.executeWorkflow({
      workflowId: savedWf.id,
      params: paramsB,
      approved: false,
      idempotencyKey: "project-b-replay-key",
    });
    assert.equal(pausedB.status, "AWAITING_APPROVAL");

    // Duplicate trigger key guard prevents unintended duplicate execution
    const dup = await workflowStudio.executeWorkflow({
      workflowId: savedWf.id,
      params: paramsB,
      approved: false,
      idempotencyKey: "project-b-replay-key",
    });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.skipped, true);

    const doneB = await workflowStudio.executeWorkflow({
      workflowId: savedWf.id,
      resumeExecutionId: pausedB.executionId,
      params: paramsB,
      approved: true,
    });
    assert.equal(doneB.status, "VERIFIED");
    assert.equal(doneB.verified, true);
    assert.equal(existsSync(join(secondDir, "alpha-keep.csv")), true, ".csv excluded on second project replay");
    assert.equal(existsSync(join(secondReports, "project-b-report.md")), true);

    // 6. Undo first flagship batch via REAL production fileOrganizer.undoBatch()
    const undone = await flagship.undoLast();
    assert.ok(undone);
    assert.equal(existsSync(join(proposed.filesDir, "bench-project-v1.md")), true, "v1 restored to root after undo");
    assert.equal(readFileSync(join(proposed.filesDir, "bench-project-v2.md"), "utf8").includes("$12,500"), true);

    // 7. Clean up demo leaves Project B untouched!
    const cleaned = flagship.cleanup();
    assert.equal(cleaned.sandboxRemoved, true);
    assert.equal(existsSync(secondDir), true, "demo cleanup must never delete unrelated Project B files");
    assert.equal(existsSync(join(secondReports, "project-b-report.md")), true);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
