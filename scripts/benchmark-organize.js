#!/usr/bin/env node
/**
 * scripts/benchmark-organize.js — Reproducible Phase 5B file-organization benchmarks.
 * Tests 100, 1,000, and 10,000 file disposable datasets (never touches user folders).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileOrganizer } from "../src/file-organizer.js";

const EXTS = [".pdf", ".txt", ".md", ".png", ".jpg", ".csv", ".xlsx", ".js", ".py", ".zip", ".mp3", ".mp4"];
const PREFIXES = ["invoice", "receipt", "certificate", "resume", "projectalpha", "notes", "photo", "backup"];

function memoryJournal() {
  const entries = [];
  return {
    loadFileJournal: () => entries,
    appendFileJournal: (e) => { entries.push(...(Array.isArray(e) ? e : [e])); return entries; },
    updateFileJournalEntry: (id, patch) => {
      const idx = entries.findIndex((x) => x.id === id);
      if (idx === -1) return null;
      entries[idx] = { ...entries[idx], ...patch };
      return entries[idx];
    },
  };
}

async function benchSize(count) {
  const dir = mkdtempSync(join(tmpdir(), `qz-org-bench-${count}-`));
  try {
    for (let i = 0; i < count; i++) {
      const ext = EXTS[i % EXTS.length];
      const prefix = PREFIXES[i % PREFIXES.length];
      const content = i % 10 === 0
        ? "DUPLICATE-PAYLOAD-0001-SHARED-BYTES"
        : `File payload ${i} (${prefix}) ${ext} Unicode-தமிழ்`;
      writeFileSync(join(dir, `${prefix}-${i}${ext}`), content);
    }

    let state = null;
    const org = createFileOrganizer({
      loadState: () => state,
      saveState: (s) => { state = s; },
      journalApi: memoryJournal(),
    });
    const folder = org.approveFolder(dir, `Bench-${count}`);

    const cpu0 = process.cpuUsage();
    const rss0 = process.memoryUsage().rss;

    const scan = await org.scanFolder({ folderId: folder.id, includeDuplicates: true });
    const plan = await org.createPlan({ folderId: folder.id, strategy: "category" });

    let execMs = 0;
    let undoMs = 0;
    let verifiedCount = 0;
    let restoredCount = 0;
    // Execute + undo full batch for 100 and 1,000; sample 250 files for 10,000 to keep CI fast while measuring scan/dup/plan on all 10,000
    const selectedOpIds = count <= 1000 ? null : plan.operations.slice(0, 250).map((o) => o.opId);
    const tExec = performance.now();
    const execOut = await org.executePlan({
      planId: plan.planId,
      planHash: plan.planHash,
      approved: true,
      selectedOpIds,
    });
    execMs = Number((performance.now() - tExec).toFixed(2));
    verifiedCount = execOut.batch.counts.verified;

    const tUndo = performance.now();
    const undoOut = await org.undoBatch({ batchId: execOut.batch.batchId });
    undoMs = Number((performance.now() - tUndo).toFixed(2));
    restoredCount = undoOut.restored;

    const cpuDelta = process.cpuUsage(cpu0);
    const rssPeakMb = Number((Math.max(rss0, process.memoryUsage().rss) / 1024 / 1024).toFixed(1));
    const opsCount = execOut.batch.counts.applied || 1;

    return {
      files: count,
      scanMs: scan.timings.scanMs,
      duplicateDetectMs: scan.timings.duplicateMs,
      duplicateGroups: scan.duplicates.identicalGroups.length,
      planMs: plan.durationMs,
      proposedOps: plan.operations.length,
      executedOps: execOut.batch.counts.applied,
      verifiedOps: verifiedCount,
      executeMs: execMs,
      throughputFilesPerSec: Number(((opsCount / (execMs || 1)) * 1000).toFixed(1)),
      undoMs,
      restoredOps: restoredCount,
      rssMb: rssPeakMb,
      cpuUserMs: Number((cpuDelta.user / 1000).toFixed(1)),
      cpuSystemMs: Number((cpuDelta.system / 1000).toFixed(1)),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const requested = process.argv.includes("--sizes")
  ? process.argv[process.argv.indexOf("--sizes") + 1].split(",").map(Number).filter(Boolean)
  : [100, 1000, 10000];

(async () => {
  const results = [];
  for (const size of requested) {
    results.push(await benchSize(size));
  }
  console.log(JSON.stringify({
    machine: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      cpus: os.cpus().length,
      ramGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    },
    results,
  }, null, 2));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
