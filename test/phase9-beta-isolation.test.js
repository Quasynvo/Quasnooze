import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBetaFlagshipDemo } from "../src/beta-flagship.js";

test("Phase 9G hygiene: public/beta.js uses zero innerHTML and zero external URLs", () => {
  const src = readFileSync(new URL("../public/beta.js", import.meta.url), "utf8");
  assert.equal(/\.innerHTML\s*=|\.outerHTML\s*=|document\.write\s*\(/.test(src), false, "beta.js must not assign innerHTML/outerHTML or call document.write");
  assert.equal(/https?:\/\//.test(src), false, "beta.js must not call external URLs");
});

test("Phase 9G fix: src/server.js /api/beta/demo never records into user betaMetrics", () => {
  const src = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const start = src.indexOf('if (path === "/api/beta/demo")');
  const end = src.indexOf('if (path === "/api/beta/flagship-demo")');
  assert.ok(start > 0 && end > start, "expected /api/beta/demo route block");
  const demoBlock = src.slice(start, end);
  assert.equal(demoBlock.includes("betaMetrics.recordEvent"), false, "demo activity must never contaminate user engagement metrics");
});

test("Phase 9H flagship demo: waits for approval, cites diffs, excludes .csv, verifies SHA-256, saves paused routine & cleans up", () => {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-flagship-"));
  const workflows = [];
  try {
    const flagship = createBetaFlagshipDemo({
      dataDir: dir,
      addWorkflow: (w) => workflows.push(w),
      deleteWorkflow: (id) => { const i = workflows.findIndex((w) => w.id === id); if (i >= 0) workflows.splice(i, 1); },
    });

    // Step 1: Propose (Ollama offline → honest REQUIRES_LOCAL_MODEL status)
    const proposed = flagship.propose({ ollamaReachable: false });
    assert.equal(proposed.stage, "awaiting_approval");
    assert.equal(proposed.aiSummaryStatus, "REQUIRES_LOCAL_MODEL");
    assert.ok(proposed.citations.length >= 3, "expected cited diff lines between v1 and v2");
    assert.equal(existsSync(join(flagship.sandboxDir, "files", "bench-project-v1.md")), true, "propose must not move files");

    // Step 2: Refuse execution without explicit approval
    assert.throws(() => flagship.executeApproved({ planId: proposed.planId, approved: false }), /Explicit approval/);
    assert.throws(() => flagship.executeApproved({ planId: "wrong-id", approved: true }), /Explicit approval/);
    assert.equal(existsSync(join(flagship.sandboxDir, "files", "bench-project-v1.md")), true, "refused execution must not move files");

    // Step 3: Approve & execute
    const done = flagship.executeApproved({ planId: proposed.planId, approved: true });
    assert.equal(done.stage, "completed");
    assert.equal(done.report.allVerified, true);
    assert.equal(done.report.filesMoved, 3);
    assert.equal(done.report.filesExcluded, 1);
    assert.equal(existsSync(join(flagship.sandboxDir, "files", "bench-expenses.csv")), true, ".csv must stay in root");
    assert.equal(existsSync(join(flagship.sandboxDir, "files", "project-docs", "bench-project-v2.md")), true);
    assert.equal(existsSync(join(flagship.sandboxDir, "flagship-report.json")), true);
    assert.equal(workflows.length, 1);
    assert.equal(workflows[0].enabled, false, "saved routine must start paused/manual");

    // Step 4: Cleanup removes sandbox and tracked [DEMO] workflow
    const cleaned = flagship.cleanup();
    assert.equal(cleaned.sandboxRemoved, true);
    assert.equal(existsSync(flagship.sandboxDir), false);
    assert.equal(workflows.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
