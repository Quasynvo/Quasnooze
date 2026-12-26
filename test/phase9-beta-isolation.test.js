import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocumentLibrary } from "../src/document-library.js";
import { createFileOrganizer } from "../src/file-organizer.js";
import { createWorkflowEngine } from "../src/workflows.js";
import { createBetaFlagshipDemo } from "../src/beta-flagship.js";

function makeStore() {
  let state = null;
  return { load: () => state, save: (s) => { state = structuredClone(s); } };
}

test("Phase 9G hygiene: public/beta.js uses zero innerHTML assignment and zero external URLs", () => {
  const src = readFileSync(new URL("../public/beta.js", import.meta.url), "utf8");
  assert.equal(/\.innerHTML\s*=|\.outerHTML\s*=|document\.write\s*\(/.test(src), false, "beta.js must not assign innerHTML/outerHTML or call document.write");
  assert.equal(/https?:\/\//.test(src), false, "beta.js must not call external URLs");
});

test("Phase 9G fix: src/server.js /api/beta/demo never records into user betaMetrics", () => {
  const src = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const start = src.indexOf('if (path === "/api/beta/demo")');
  const end = src.indexOf('if (path === "/api/beta/runtime-stats"');
  assert.ok(start > 0 && end > start, "expected /api/beta/demo route block");
  const demoBlock = src.slice(start, end);
  assert.equal(demoBlock.includes("betaMetrics.recordEvent"), false, "demo activity must never contaminate user engagement metrics");
});

test("Phase 9H / 10 flagship demo: waits for approval, excludes .csv, verifies SHA-256 via production engines, saves paused routine & cleans up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-flagship-"));
  const ds = makeStore();
  const os = makeStore();
  const ws = makeStore();
  try {
    const docLibrary = createDocumentLibrary({ loadState: ds.load, saveState: ds.save });
    const fileOrganizer = createFileOrganizer({ loadState: os.load, saveState: os.save });
    const workflowStudio = createWorkflowEngine({
      loadState: ws.load,
      saveState: ws.save,
      services: {
        docSearch: (o) => docLibrary.search(o),
        docCompare: (o) => docLibrary.compare(o),
        organizePlan: (o) => fileOrganizer.createPlan(o),
        organizeExecute: (o) => fileOrganizer.executePlan(o),
        hasOrganizeFolder: (id) => fileOrganizer.getOverview().folders.some((f) => f.id === id),
        isApprovedFolder: (p) => fileOrganizer.getOverview().folders.some((f) => String(p).startsWith(f.path)),
      },
    });
    const flagship = createBetaFlagshipDemo({ dataDir: dir, docLibrary, fileOrganizer, workflowStudio });

    // Step 1: Propose (Ollama offline → honest REQUIRES_LOCAL_MODEL status)
    const proposed = await flagship.propose({ ollamaReachable: false });
    assert.equal(proposed.stage, "awaiting_approval");
    assert.equal(proposed.aiSummaryStatus, "REQUIRES_LOCAL_MODEL");
    assert.equal(existsSync(join(flagship.sandboxDir, "files", "bench-project-v1.md")), true, "propose must not move files");

    // Step 2: Refuse execution without explicit approval
    await assert.rejects(() => flagship.executeApproved({ planId: proposed.executionId, approved: false }), /Explicit approval/);
    await assert.rejects(() => flagship.executeApproved({ planId: "wrong-id", approved: true }), /Explicit approval/);

    // Step 3: Approve & execute through production engines
    const done = await flagship.executeApproved({ planId: proposed.executionId, approved: true });
    assert.equal(done.stage, "completed");
    assert.equal(done.report.allVerified, true);
    assert.equal(done.report.reportVerified, true);
    assert.equal(existsSync(join(flagship.sandboxDir, "files", "bench-expenses.csv")), true, ".csv must stay in root");
    assert.equal(existsSync(done.reportPath), true);

    const wfs = workflowStudio.getOverview().workflows;
    assert.equal(wfs.length, 1);
    assert.equal(wfs[0].enabled, false, "saved routine must start paused/manual");

    // Step 4: Cleanup removes sandbox, folder registrations & workflow
    const cleaned = flagship.cleanup();
    assert.equal(cleaned.sandboxRemoved, true);
    assert.equal(existsSync(flagship.sandboxDir), false);
    assert.equal(workflowStudio.getOverview().workflows.length, 0);
    assert.equal(docLibrary.getState().folders.length, 0);
    assert.equal(fileOrganizer.getOverview().folders.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
