import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBetaFeedbackStore, FEEDBACK_CATEGORIES, EXCLUDED_BY_DEFAULT, redactBetaText } from "../src/beta-feedback.js";
import { createBetaMetricsStore } from "../src/beta-metrics.js";
import { createBetaDemoManager, DEMO_STEPS } from "../src/beta-demo.js";

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-phase8-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("beta feedback: 10 categories, secret/path redaction, local persistence & allowlisted export", () => {
  withTempDir((dir) => {
    assert.equal(FEEDBACK_CATEGORIES.length, 10);
    assert.ok(EXCLUDED_BY_DEFAULT.length >= 6);

    const redacted = redactBetaText("Failed at C:\\Users\\Alice\\Docs\\secret.txt with sk-1234567890abcdef PINCH_KEY=topsecret and /home/bob/notes");
    assert.equal(redacted.includes("Alice"), false);
    assert.equal(redacted.includes("bob"), false);
    assert.equal(redacted.includes("sk-1234567890abcdef"), false);
    assert.equal(redacted.includes("topsecret"), false);
    assert.ok(redacted.includes("<USER_PATH>"));
    assert.ok(redacted.includes("[REDACTED"));

    const store = createBetaFeedbackStore(dir);
    assert.throws(() => store.add({ category: "invalid", steps: "abc" }), /valid feedback category/);
    assert.throws(() => store.add({ category: "confusing_ui", steps: "x" }), /3–2,000/);

    const e = store.add(
      { category: "confusing_ui", steps: "Opened C:\\Users\\Jane\\file.txt with PINCH_KEY=abc123", expected: "Clear label", includeDiagnostics: true },
      { model: "qwen3:4b", appVersion: "1.0.0" },
    );
    assert.equal(store.list().length, 1);

    const pkg = store.buildExportPackage({
      entryIds: [e.id],
      includeDiagnostics: true,
      diagnostics: { ollama: { reachable: false }, system: { totalMemoryGb: 16 }, voiceProviders: [{ id: "windows-native", available: true }] },
      appVersion: "1.0.0",
      model: "qwen3:4b",
    });
    assert.equal(pkg.entries.length, 1);
    assert.equal(pkg.entries[0].reproductionSteps.includes("Jane"), false);
    assert.equal(pkg.entries[0].reproductionSteps.includes("abc123"), false);
    assert.equal(pkg.diagnostics.ollamaReachable, false);
    assert.deepEqual(pkg.diagnostics.voiceProvidersAvailable, ["windows-native"]);
    assert.equal("conversations" in pkg, false);
    assert.equal("memories" in pkg, false);

    assert.equal(store.remove(e.id), 1);
    assert.equal(store.list().length, 0);
  });
});

test("beta metrics: retain the newest 200 samples in order across a reload", () => {
  withTempDir((dir) => {
    const store = createBetaMetricsStore(dir);
    store.setEnabled(true);

    function recordPair(target, i) {
      target.recordEvent("response_latency", { ms: i });
      target.recordEvent("startup_duration", { ms: 1000 - i });
    }

    function checkHistory(target, last) {
      const state = target.load();
      const newest = Array.from({ length: 200 }, (_, i) => last - 199 + i);
      assert.deepEqual(state.responseLatenciesMs, newest);
      assert.deepEqual(state.startupDurationsMs, newest.map((i) => 1000 - i));
    }

    for (let i = 1; i <= 205; i++) recordPair(store, i);
    checkHistory(store, 205);

    const reloaded = createBetaMetricsStore(dir);
    checkHistory(reloaded, 205);
    for (let i = 206; i <= 208; i++) recordPair(reloaded, i);
    checkHistory(reloaded, 208);

    reloaded.setEnabled(false);
    recordPair(reloaded, 209);
    checkHistory(reloaded, 208);
  });
});

test("beta metrics: opt-in by default, transparent percentiles, repeat days & clean clear", () => {
  withTempDir((dir) => {
    const store = createBetaMetricsStore(dir);
    const initial = store.summary();
    assert.equal(initial.enabled, false);
    assert.equal(initial.tasksCompleted, 0);
    assert.equal(initial.taskCompletionRate, null);

    // Must not record while disabled
    store.recordEvent("task_completed");
    store.recordEvent("response_latency", { ms: 120 });
    assert.equal(store.summary().tasksCompleted, 0);
    assert.equal(store.summary().responseLatency.samples, 0);

    // Enable and record real events
    store.setEnabled(true);
    store.recordEvent("task_completed");
    store.recordEvent("task_completed");
    store.recordEvent("operation_failed");
    store.recordEvent("operation_verified");
    store.recordEvent("operation_cancelled");
    store.recordEvent("recovery_success");
    store.recordEvent("onboarding_completed");
    store.recordEvent("feature_used", { feature: "beta_demo" });
    for (const ms of [100, 200, 300, 400, 500]) store.recordEvent("response_latency", { ms });
    store.recordEvent("startup_duration", { ms: 620 });

    const s = store.summary();
    assert.equal(s.enabled, true);
    assert.equal(s.localOnly, true);
    assert.equal(s.noConversationContents, true);
    assert.equal(s.tasksCompleted, 2);
    assert.equal(s.operationsFailed, 1);
    assert.equal(s.taskCompletionRate, 66.7);
    assert.equal(s.operationsVerified, 1);
    assert.equal(s.operationsCancelled, 1);
    assert.equal(s.recoverySuccesses, 1);
    assert.equal(s.onboardingCompleted, true);
    assert.equal(s.featureUsage.beta_demo, 1);
    assert.equal(s.responseLatency.medianMs, 300);
    assert.equal(s.responseLatency.p95Ms, 500);
    assert.equal(s.startupDuration.medianMs, 620);
    assert.equal(s.repeatUsageDays, 1);

    // Clear resets counters while preserving enabled flag
    const cleared = store.clear();
    assert.equal(cleared.enabled, true);
    assert.equal(cleared.tasksCompleted, 0);
    assert.equal(cleared.responseLatenciesMs.length, 0);
  });
});

test("beta demo: isolated disposable sandbox runs all 8 real steps with SHA-256 receipts & clean removal", () => {
  withTempDir((dir) => {
    const tasks = [];
    const reminders = [];
    const memories = [];
    const workflows = [];

    const demo = createBetaDemoManager({
      dataDir: dir,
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

    assert.equal(DEMO_STEPS.length, 8);
    demo.start();
    assert.equal(existsSync(demo.sandboxDir), true);

    for (const step of DEMO_STEPS) {
      const res = demo.runStep(step.id);
      assert.equal(res.ok, true, `step ${step.id} should succeed`);
      assert.ok(res.receipt, `step ${step.id} should return a receipt`);
    }

    assert.equal(tasks.length, 1);
    assert.equal(reminders.length, 1);
    assert.equal(memories.length, 1);
    assert.equal(workflows.length, 1);
    assert.equal(workflows[0].enabled, false);

    // Cleanup removes sandbox AND tracked [DEMO] entries
    const cleaned = demo.cleanup();
    assert.equal(cleaned.sandboxRemoved, true);
    assert.equal(existsSync(demo.sandboxDir), false);
    assert.equal(tasks.length, 0);
    assert.equal(reminders.length, 0);
    assert.equal(memories.length, 0);
    assert.equal(workflows.length, 0);
  });
});
