/**
 * src/beta-flagship.js — Phase 10 Real Production-Integrated Flagship Journey.
 *
 * Replaces the Phase 9 direct renameSync/descriptive-string prototype with the
 * ACTUAL production services:
 *   - docLibrary (addFolder, reindex, search, compare, removeFolder)
 *   - fileOrganizer (approveFolder, createPlan, executePlan, undoBatch, removeFolder)
 *   - workflowStudio (createWorkflow with typed ACTION_CATALOG steps,
 *                     runWorkflow with pauseForApproval + resumeExecutionId,
 *                     updateWorkflow, deleteWorkflow)
 *
 * Zero direct file moves inside this module. Zero direct writes to
 * workflows.json. Zero contamination of genuine user engagement metrics.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_FIXTURE_FILES = Object.freeze({
  "bench-project-v1.md": [
    "# Project Plan v1 (Disposable Demo Fixture)",
    "Updated: 2026-12-01",
    "Budget: $10,000",
    "Target Deadline: 2027-01-15",
    "Launch Blocker: None logged yet.",
  ].join("\n") + "\n",
  "bench-project-v2.md": [
    "# Project Plan v2 (Disposable Demo Fixture)",
    "Updated: 2026-12-20",
    "Budget: $12,500",
    "Target Deadline: 2027-02-01",
    "Launch Blocker: Verify live Ollama qwen3:4b evaluation and beta feedback export.",
  ].join("\n") + "\n",
  "bench-invoice.txt": [
    "SYNTHETIC INVOICE — DISPOSABLE DEMO",
    "Invoice ID: INV-2026-9001",
    "Date: 2026-12-18",
    "Total Due: $2,480.50",
  ].join("\n") + "\n",
  "bench-expenses.csv": [
    "category,item,amount_usd",
    "hardware,Test laptop rental,1500.00",
    "storage,Disposable backup drives,980.50",
  ].join("\n") + "\n",
});

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function writeStateAtomic(filePath, obj) {
  const tmp = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  renameSync(tmp, filePath);
}

export function buildFlagshipWorkflowInput({
  name = "[DEMO] Project Doc Review & Safe Organize",
  searchQuery = "Budget",
  leftPath = "",
  rightPath = "",
  orgFolderId = "",
  docFolderId = "",
  reportFolder = "",
  reportFileName = "flagship-workflow-report.md",
  excludeExts = [".csv"],
} = {}) {
  return {
    name,
    description: "Executable Workflow Studio routine: search updated project docs, compare v1 vs v2 with citations, build grounded summary, preview file organization, pause for explicit approval, apply via transaction journal with SHA-256 verification, and save a verified report.",
    trigger: { kind: "manual", label: "Manual" },
    enabled: false,
    parameters: [
      { name: "query", label: "Search Query", type: "text", required: true, defaultValue: searchQuery },
      { name: "leftPath", label: "Baseline Document Path", type: "text", required: true, defaultValue: leftPath },
      { name: "rightPath", label: "Updated Document Path", type: "text", required: true, defaultValue: rightPath },
      { name: "orgFolderId", label: "Approved Folder ID", type: "text", required: true, defaultValue: orgFolderId },
      { name: "docFolderId", label: "Document Folder ID", type: "text", required: false, defaultValue: docFolderId },
      { name: "reportFolder", label: "Report Output Folder", type: "text", required: true, defaultValue: reportFolder },
      { name: "reportFileName", label: "Report File Name", type: "text", required: true, defaultValue: reportFileName },
    ],
    steps: [
      {
        id: "s1",
        action: "docs.search",
        label: "Search updated project documents",
        required: true,
        args: { query: "{{query}}", folderId: "{{docFolderId}}", limit: 5 },
      },
      {
        id: "s2",
        action: "docs.compare",
        label: "Compare baseline vs updated document",
        required: true,
        args: { leftPath: "{{leftPath}}", rightPath: "{{rightPath}}" },
      },
      {
        id: "s3",
        action: "summary.build",
        label: "Build citation-backed summary",
        required: true,
        args: { title: "Project Document Change Summary" },
      },
      {
        id: "s4",
        action: "organize.plan",
        label: "Preview file organization (exclude .csv)",
        required: true,
        args: { folderId: "{{orgFolderId}}", strategy: "category", excludeExts },
      },
      {
        id: "s5",
        action: "approval.gate",
        label: "Wait for explicit owner approval",
        required: true,
        args: { message: "Approve applying the previewed file organization plan?" },
      },
      {
        id: "s6",
        action: "organize.execute",
        label: "Apply approved organization plan (SHA-256 journaled)",
        required: true,
        args: { conflictMode: "skip" },
      },
      {
        id: "s7",
        action: "report.save",
        label: "Save independently verified report",
        required: true,
        args: { folder: "{{reportFolder}}", fileName: "{{reportFileName}}" },
      },
    ],
  };
}

export function createBetaFlagshipDemo({ dataDir, docLibrary, fileOrganizer, workflowStudio } = {}) {
  const sandboxDir = join(dataDir, "beta-flagship-sandbox");
  const filesDir = join(sandboxDir, "files");
  const reportsDir = join(sandboxDir, "reports");
  const statePath = join(sandboxDir, "flagship-state.json");

  function loadState() {
    try {
      return existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { stage: "idle" };
    } catch {
      return { stage: "idle" };
    }
  }

  function saveState(st) {
    mkdirSync(sandboxDir, { recursive: true });
    writeStateAtomic(statePath, st);
  }

  function requireServices() {
    if (!docLibrary || !fileOrganizer || !workflowStudio) {
      throw new Error("Production docLibrary, fileOrganizer, and workflowStudio services are required.");
    }
  }

  async function propose({ ollamaReachable = false, fixtureFiles = null } = {}) {
    requireServices();
    const prev = loadState();
    // Clean any previous sandbox folder registrations cleanly before creating fresh sandbox
    if (prev.docFolderId) { try { docLibrary.removeFolder(prev.docFolderId); } catch {} }
    if (prev.orgFolderId) { try { fileOrganizer.removeFolder(prev.orgFolderId); } catch {} }
    if (prev.reportOrgFolderId) { try { fileOrganizer.removeFolder(prev.reportOrgFolderId); } catch {} }
    if (prev.workflowId) { try { workflowStudio.deleteWorkflow(prev.workflowId); } catch {} }

    rmSync(sandboxDir, { recursive: true, force: true });
    mkdirSync(filesDir, { recursive: true });
    mkdirSync(reportsDir, { recursive: true });

    const files = fixtureFiles || DEFAULT_FIXTURE_FILES;
    const beforeHashes = {};
    for (const [name, content] of Object.entries(files)) {
      const buf = Buffer.from(content, "utf8");
      writeFileSync(join(filesDir, name), buf, { mode: 0o600 });
      beforeHashes[name] = sha256(buf);
    }

    // Register through REAL production services
    const docFolder = docLibrary.addFolder({ path: filesDir, label: "[DEMO] Flagship Project Docs" });
    await docLibrary.reindex({ force: true });
    const orgFolder = fileOrganizer.approveFolder(filesDir, "[DEMO] Flagship Organize Root");
    const reportOrgFolder = fileOrganizer.approveFolder(reportsDir, "[DEMO] Flagship Reports Root");

    const fileNames = Object.keys(files);
    const leftName = fileNames.find((n) => n.includes("v1")) || fileNames[0];
    const rightName = fileNames.find((n) => n.includes("v2")) || fileNames[1] || fileNames[0];
    const leftPath = join(filesDir, leftName);
    const rightPath = join(filesDir, rightName);

    const reportFileName = `flagship-report-${Date.now().toString(36)}.md`;
    const wf = workflowStudio.createWorkflow(
      buildFlagshipWorkflowInput({
        leftPath,
        rightPath,
        orgFolderId: orgFolder.id,
        docFolderId: docFolder.id,
        reportFolder: reportsDir,
        reportFileName,
        excludeExts: [".csv"],
      }),
    );

    // Execute through the REAL production Workflow Studio engine — MUST pause at approval.gate!
    const pausedExec = await workflowStudio.executeWorkflow({
      workflowId: wf.id,
      approved: false,
      triggerSource: "beta_flagship_demo",
    });

    const compareStep = pausedExec.stepResults.find((s) => s.action === "docs.compare");
    const planStep = pausedExec.stepResults.find((s) => s.action === "organize.plan");
    const state = {
      stage: pausedExec.status === "AWAITING_APPROVAL" ? "awaiting_approval" : pausedExec.status.toLowerCase(),
      planId: pausedExec.executionId,
      executionId: pausedExec.executionId,
      workflowId: wf.id,
      workflowVersion: wf.version,
      permissions: wf.permissions,
      docFolderId: docFolder.id,
      orgFolderId: orgFolder.id,
      reportOrgFolderId: reportOrgFolder.id,
      filesDir,
      reportsDir,
      reportFileName,
      beforeHashes,
      ollamaReachable: Boolean(ollamaReachable),
      aiSummaryStatus: ollamaReachable ? "MODEL_AVAILABLE_DETERMINISTIC_DIFF_USED" : "REQUIRES_LOCAL_MODEL",
      documentsFound: fileNames,
      compareEvidence: compareStep?.evidence || "",
      planEvidence: planStep?.evidence || "",
      stepResults: pausedExec.stepResults,
      undoBatchId: null,
      reportPath: null,
      productionServicesUsed: [
        "document-library",
        "file-organizer",
        "workflow-engine",
        "approval-gate",
        "transaction-journal",
        "sha256-verifier",
        "report-writer",
      ],
      createdAt: new Date().toISOString(),
    };
    saveState(state);
    return state;
  }

  async function executeApproved({ planId, approved } = {}) {
    requireServices();
    const st = loadState();
    if (st.stage !== "awaiting_approval") {
      throw new Error("No pending flagship workflow awaiting approval. Run propose first.");
    }
    const targetId = st.executionId || st.planId;
    if (approved !== true || planId !== targetId) {
      throw new Error("Explicit approval (approved: true) with matching planId is required before moving files.");
    }

    // Resume the REAL paused workflow execution through Workflow Studio!
    const exec = await workflowStudio.executeWorkflow({
      workflowId: st.workflowId,
      resumeExecutionId: st.executionId,
      approved: true,
      triggerSource: "beta_flagship_approved",
    });

    const reportPath = join(st.reportsDir, st.reportFileName);
    const reportExists = existsSync(reportPath);
    const reportText = reportExists ? readFileSync(reportPath, "utf8") : "";
    const execStep = exec.stepResults.find((s) => s.action === "organize.execute" && s.status === "completed");
    const reportStep = exec.stepResults.find((s) => s.action === "report.save" && s.status === "completed");

    const next = {
      ...st,
      stage: exec.status === "VERIFIED" ? "completed" : exec.status.toLowerCase(),
      executionStatus: exec.status,
      verified: Boolean(exec.verified),
      undoBatchId: exec.undoBatchId || null,
      reportPath: reportExists ? reportPath : null,
      reportVerified: Boolean(reportStep?.verified && reportExists),
      reportSha256: reportExists ? sha256(Buffer.from(reportText, "utf8")) : null,
      executeEvidence: execStep?.evidence || "",
      stepResults: exec.stepResults,
      report: {
        schemaVersion: 2,
        executionId: exec.executionId,
        workflowId: st.workflowId,
        workflowVersion: st.workflowVersion,
        status: exec.status,
        allVerified: Boolean(exec.verified),
        aiSummaryStatus: st.aiSummaryStatus,
        undoBatchId: exec.undoBatchId || null,
        reportFile: reportExists ? st.reportFileName : null,
        reportVerified: Boolean(reportStep?.verified && reportExists),
        reportSha256: reportExists ? sha256(Buffer.from(reportText, "utf8")) : null,
        productionServicesUsed: st.productionServicesUsed,
        stepSummary: exec.stepResults.map((s) => ({
          stepId: s.stepId,
          action: s.action,
          status: s.status,
          verified: Boolean(s.verified),
          evidence: s.evidence || s.message || s.error || "",
        })),
      },
    };
    saveState(next);
    return next;
  }

  async function undoLast() {
    requireServices();
    const st = loadState();
    if (!st.undoBatchId) throw new Error("No executed flagship organization batch to undo.");
    const undone = await fileOrganizer.undoBatch({ batchId: st.undoBatchId });
    const next = { ...st, stage: "undone", lastUndo: undone };
    saveState(next);
    return undone;
  }

  function cleanup() {
    const st = loadState();
    if (st.docFolderId && docLibrary) { try { docLibrary.removeFolder(st.docFolderId); } catch {} }
    if (st.orgFolderId && fileOrganizer) { try { fileOrganizer.removeFolder(st.orgFolderId); } catch {} }
    if (st.reportOrgFolderId && fileOrganizer) { try { fileOrganizer.removeFolder(st.reportOrgFolderId); } catch {} }
    if (st.workflowId && workflowStudio) { try { workflowStudio.deleteWorkflow(st.workflowId); } catch {} }
    rmSync(sandboxDir, { recursive: true, force: true });
    return { removed: true, sandboxRemoved: !existsSync(sandboxDir) };
  }

  return {
    sandboxDir,
    status: loadState,
    propose,
    executeApproved,
    undoLast,
    cleanup,
  };
}
