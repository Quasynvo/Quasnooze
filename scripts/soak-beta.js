#!/usr/bin/env node
/**
 * scripts/soak-beta.js — Phase 8 bounded component stress test with isolated data.
 *
 * NOTE: This is a fast component-level stress test (NOT an application-level
 * wall-clock endurance test). For sustained real-backend endurance testing
 * (5m / 30m / 2h / 8h), use `scripts/endurance-app.js` (`npm run endurance`).
 *
 * Usage:
 *   node scripts/soak-beta.js             # fast bounded CI soak (~20 cycles)
 *   node scripts/soak-beta.js --extended  # longer local Windows soak (~120 cycles)
 *
 * Never modifies user data. Never claims long-duration soak unless actually completed.
 */
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createBetaFeedbackStore } from "../src/beta-feedback.js";
import { createBetaMetricsStore } from "../src/beta-metrics.js";
import { createBetaDemoManager, DEMO_STEPS } from "../src/beta-demo.js";

const extended = process.argv.includes("--extended");
const CYCLES = extended ? 120 : 20;
const CONCURRENCY = extended ? 12 : 6;
const startedAt = new Date().toISOString();
const tStart = performance.now();

function pct(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * (s.length - 1)))] * 100) / 100;
}

const workDir = mkdtempSync(join(tmpdir(), "quasnooze-soak-"));
const memSamplesMb = [];
const cycleLatenciesMs = [];
let errors = 0;

try {
  const feedback = createBetaFeedbackStore(workDir);
  const metrics = createBetaMetricsStore(workDir);
  metrics.setEnabled(true);

  const tasks = [];
  const reminders = [];
  const memories = [];
  const workflows = [];
  const demo = createBetaDemoManager({
    dataDir: workDir,
    saveTask: (t) => tasks.push(t),
    listTasks: () => tasks,
    forgetTask: (id) => { const i = tasks.findIndex((t) => t.id === id); if (i >= 0) tasks.splice(i, 1); },
    addReminder: (r) => reminders.push(r),
    removeReminder: (id) => { const i = reminders.findIndex((r) => r.id === id); if (i >= 0) reminders.splice(i, 1); },
    remember: (f) => memories.push(f),
    forgetMemory: (f) => { const i = memories.indexOf(f); if (i >= 0) memories.splice(i, 1); },
    addWorkflow: (w) => workflows.push(w),
    deleteWorkflow: (id) => { const i = workflows.findIndex((w) => w.id === id); if (i >= 0) workflows.splice(i, 1); },
  });

  const baselineRssMb = Math.round((process.memoryUsage().rss / 1048576) * 100) / 100;

  for (let i = 0; i < CYCLES; i += 1) {
    const c0 = performance.now();
    try {
      // 1. Guided demo full 8-step cycle + cleanup
      demo.start();
      for (const step of DEMO_STEPS) {
        const res = demo.runStep(step.id);
        if (!res.ok) throw new Error(`Demo step ${step.id} failed at cycle ${i}`);
      }
      const cleaned = demo.cleanup();
      if (!cleaned.sandboxRemoved || existsSync(demo.sandboxDir)) {
        throw new Error(`Demo sandbox leaked at cycle ${i}`);
      }

      // 2. Concurrent feedback add/redact/export/remove bursts
      const burst = await Promise.all(
        Array.from({ length: CONCURRENCY }, async (_, j) => {
          const e = feedback.add({
            category: "slow_performance",
            steps: `Soak cycle ${i}.${j} at C:\\Users\\SoakUser\\file-${j}.txt sk-FAKE1234567890abcdef`,
          }, { model: "none", appVersion: "1.0.0" });
          const pkg = feedback.buildExportPackage({ entryIds: [e.id], appVersion: "1.0.0", model: "none" });
          const serialized = JSON.stringify(pkg);
          if (serialized.includes("SoakUser") || serialized.includes("sk-FAKE1234567890abcdef")) {
            throw new Error("Redaction leaked sensitive test string!");
          }
          feedback.remove(e.id);
          return true;
        }),
      );
      if (burst.length !== CONCURRENCY) throw new Error("Burst mismatch");

      // 3. Metrics recording + percentile read
      const dt = performance.now() - c0;
      metrics.recordEvent("response_latency", { ms: Math.round(dt) });
      metrics.recordEvent("operation_verified");
      cycleLatenciesMs.push(dt);
      memSamplesMb.push(Math.round((process.memoryUsage().rss / 1048576) * 100) / 100);
    } catch (err) {
      errors += 1;
      console.error(`[soak] cycle ${i} error:`, err.message);
    }
  }

  const mid = Math.floor(cycleLatenciesMs.length / 2);
  const firstHalf = cycleLatenciesMs.slice(0, mid);
  const secondHalf = cycleLatenciesMs.slice(mid);
  const finalRssMb = memSamplesMb[memSamplesMb.length - 1] ?? baselineRssMb;
  const durationMs = Math.round(performance.now() - tStart);

  const report = {
    schemaVersion: 1,
    mode: extended ? "extended_local_soak" : "bounded_ci_soak",
    startedAt,
    durationMs,
    cyclesCompleted: cycleLatenciesMs.length,
    concurrencyBurst: CONCURRENCY,
    errors,
    leftoverTrackedItems: tasks.length + reminders.length + memories.length + workflows.length,
    memory: {
      baselineRssMb,
      finalRssMb,
      rssGrowthMb: Math.round((finalRssMb - baselineRssMb) * 100) / 100,
      peakRssMb: memSamplesMb.length ? Math.max(...memSamplesMb) : baselineRssMb,
    },
    latencyMs: {
      overallMedian: pct(cycleLatenciesMs, 50),
      overallP95: pct(cycleLatenciesMs, 95),
      firstHalfMedian: pct(firstHalf, 50),
      secondHalfMedian: pct(secondHalf, 50),
    },
    limitations: extended
      ? "Component-level stress test only (beta stores + demo sandbox) — NOT a multi-hour app endurance test. Use `npm run endurance -- --duration=30m` for real backend wall-clock testing."
      : "Bounded component stress test only — NOT a multi-hour or application-level endurance test. Use `npm run endurance -- --duration=5m` (or 30m / 2h / 8h) for real wall-clock testing.",
    status: errors === 0 && (tasks.length + reminders.length + memories.length + workflows.length === 0) ? "pass" : "fail",
  };

  const outDir = resolve("reports");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "phase8-soak-report.json");
  writeFileSync(outPath, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.status === "pass" ? 0 : 1;
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
