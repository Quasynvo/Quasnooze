/**
 * src/beta-flagship.js — Phase 9H Connected Flagship Demonstration.
 *
 * Demonstrates Quasnooze's core connected value chain on isolated disposable
 * project files inside data/beta-flagship-sandbox/:
 *   1. Find updated project documents
 *   2. Summarize concrete differences with exact line citations
 *      (honestly flagging AI summary status when Ollama is offline)
 *   3. Propose a folder organization plan (CSV kept in root)
 *   4. Wait for explicit user approval (no files move during propose)
 *   5. Organize files cleanly after approval
 *   6. Verify every moved & excluded file via SHA-256
 *   7. Generate a real JSON & text report
 *   8. Save a paused/manual reusable routine for future use
 *
 * Never modifies real personal files. Never contaminates real user metrics.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FLAGSHIP_FILES = Object.freeze({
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

function writeAtomic(filePath, obj) {
  const tmp = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  renameSync(tmp, filePath);
}

function extractDiffCitations(v1Text, v2Text) {
  const lines1 = v1Text.split(/\r?\n/);
  const lines2 = v2Text.split(/\r?\n/);
  const changes = [];
  const max = Math.max(lines1.length, lines2.length);
  for (let i = 0; i < max; i += 1) {
    const a = (lines1[i] || "").trim();
    const b = (lines2[i] || "").trim();
    if (a !== b && (a || b)) {
      changes.push({
        line: i + 1,
        before: { file: "bench-project-v1.md", text: a },
        after: { file: "bench-project-v2.md", text: b },
      });
    }
  }
  return changes;
}

export function createBetaFlagshipDemo({ dataDir, addWorkflow, deleteWorkflow } = {}) {
  const sandboxDir = join(dataDir, "beta-flagship-sandbox");
  const filesDir = join(sandboxDir, "files");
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
    writeAtomic(statePath, st);
  }

  function snapshotFiles() {
    if (!existsSync(filesDir)) return [];
    const out = [];
    function walk(dir, rel) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        const r = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(full, r);
        else {
          const buf = readFileSync(full);
          out.push({ rel: r, size: buf.length, sha256: sha256(buf) });
        }
      }
    }
    walk(filesDir, "");
    return out.sort((a, b) => a.rel.localeCompare(b.rel));
  }

  function propose({ ollamaReachable = false } = {}) {
    rmSync(filesDir, { recursive: true, force: true });
    mkdirSync(filesDir, { recursive: true });
    for (const [name, content] of Object.entries(FLAGSHIP_FILES)) {
      writeFileSync(join(filesDir, name), content, { mode: 0o600 });
    }

    const before = snapshotFiles();
    const v1 = readFileSync(join(filesDir, "bench-project-v1.md"), "utf8");
    const v2 = readFileSync(join(filesDir, "bench-project-v2.md"), "utf8");
    const citations = extractDiffCitations(v1, v2);

    const plan = before.map((f) => {
      let to = f.rel;
      let action = "keep_in_root_excluded";
      if (f.rel.endsWith(".md")) { to = `project-docs/${f.rel}`; action = "move"; }
      else if (f.rel.endsWith(".txt")) { to = `invoices/${f.rel}`; action = "move"; }
      return { from: f.rel, to, action, sha256: f.sha256 };
    });

    const planId = `flagship-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
    const state = {
      stage: "awaiting_approval",
      planId,
      createdAt: new Date().toISOString(),
      ollamaReachable: Boolean(ollamaReachable),
      aiSummaryStatus: ollamaReachable ? "MODEL_AVAILABLE_DETERMINISTIC_DIFF_USED" : "REQUIRES_LOCAL_MODEL",
      documentsFound: before.map((f) => f.rel),
      citations,
      plan,
      beforeSnapshot: before,
      workflowId: null,
      reportPath: null,
    };
    saveState(state);
    return state;
  }

  function executeApproved({ planId, approved } = {}) {
    const st = loadState();
    if (st.stage !== "awaiting_approval") {
      throw new Error("No pending flagship plan awaiting approval. Run propose first.");
    }
    if (approved !== true || planId !== st.planId) {
      throw new Error("Explicit approval (approved: true) with matching planId is required before moving files.");
    }

    const moved = [];
    const excluded = [];
    for (const item of st.plan) {
      if (item.action !== "move") {
        excluded.push({ file: item.from, expectedSha256: item.sha256 });
        continue;
      }
      const src = join(filesDir, item.from);
      const dst = join(filesDir, item.to);
      mkdirSync(join(filesDir, item.to.split("/")[0]), { recursive: true });
      renameSync(src, dst);
      moved.push({ from: item.from, to: item.to, expectedSha256: item.sha256 });
    }

    const after = snapshotFiles();
    const afterByRel = new Map(after.map((f) => [f.rel, f.sha256]));
    const verification = [
      ...moved.map((m) => ({
        file: m.to,
        action: "moved",
        sha256Match: afterByRel.get(m.to) === m.expectedSha256,
      })),
      ...excluded.map((e) => ({
        file: e.file,
        action: "excluded_kept_in_root",
        sha256Match: afterByRel.get(e.file) === e.expectedSha256,
      })),
    ];
    const allVerified = verification.every((v) => v.sha256Match);

    const workflowId = `demo-wf-flagship-${Date.now().toString(36)}`;
    if (addWorkflow) {
      addWorkflow({
        id: workflowId,
        name: "[DEMO] Quarterly Project Doc Review & Organize",
        enabled: false,
        schedule: null,
        steps: [
          "Find updated project documents",
          "Extract line-level changes with citations",
          "Propose category organization (exclude .csv)",
          "Wait for explicit user approval",
          "Execute moves & verify SHA-256",
          "Write verification report",
        ],
        createdAt: new Date().toISOString(),
        demo: true,
      });
    }

    const report = {
      schemaVersion: 1,
      planId: st.planId,
      executedAt: new Date().toISOString(),
      allVerified,
      aiSummaryStatus: st.aiSummaryStatus,
      citationsCount: st.citations.length,
      filesMoved: moved.length,
      filesExcluded: excluded.length,
      verification,
      savedRoutine: { id: workflowId, enabled: false },
    };
    const reportPath = join(sandboxDir, "flagship-report.json");
    writeAtomic(reportPath, report);

    const next = {
      ...st,
      stage: "completed",
      workflowId,
      reportPath: "data/beta-flagship-sandbox/flagship-report.json",
      report,
    };
    saveState(next);
    return next;
  }

  function cleanup() {
    const st = loadState();
    try {
      if (st.workflowId && deleteWorkflow) deleteWorkflow(st.workflowId);
    } catch {}
    rmSync(sandboxDir, { recursive: true, force: true });
    return { removed: true, sandboxRemoved: !existsSync(sandboxDir) };
  }

  return {
    sandboxDir,
    status: loadState,
    propose,
    executeApproved,
    cleanup,
  };
}
