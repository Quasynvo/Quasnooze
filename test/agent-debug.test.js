import test from "node:test";
import assert from "node:assert/strict";

import {
  createDebugSession,
  shouldActivateDebugWorkflow,
} from "../src/agent/debug.js";

test("#247: ordinary chat does not activate debug workflow; coding failures advance observation -> hypothesis -> approved check -> resolved", async () => {
  assert.equal(shouldActivateDebugWorkflow({ text: "hello how are you", optIn: true }), false);
  assert.equal(shouldActivateDebugWorkflow({ text: "failing test in auth", optIn: false }), false);
  assert.equal(shouldActivateDebugWorkflow({ text: "debug AssertionError in auth", optIn: true }), true);

  const dbg = createDebugSession({ taskId: "dbg-1", maxRetries: 2, optIn: true });
  dbg.recordObservation({ summary: "AssertionError on date parser", output: "expected 2026-01-01 token=secret999" });
  dbg.proposeHypothesis({
    hypothesis: "UTC offset sign is inverted",
    falsifiableCheck: "Run parser test on UTC+05:30 fixture",
    command: "node",
    args: ["--test", "test/timeparse.test.js"],
  });
  const snap = await dbg.runCheck({
    approval: { allowed: true },
    runner: async () => ({ exitCode: 0, output: "pass 1", confirmed: true, resolved: true, nextDecision: "close" }),
  });
  assert.equal(snap.state, "resolved");
  assert.equal(snap.noUpload, true);
  assert.equal(snap.rootCauseConfirmed, "UTC offset sign is inverted");
  assert.doesNotMatch(JSON.stringify(snap.evidence), /secret999/);
});

test("#247: denial halts, retry budget exhaustion blocks with handoff, and recurring failure blocks without rewriting evidence", async () => {
  const denied = createDebugSession({ taskId: "dbg-denied", optIn: true });
  denied.recordObservation({ summary: "crash on import" });
  denied.proposeHypothesis({ hypothesis: "missing export", falsifiableCheck: "check exports" });
  let ran = 0;
  await denied.runCheck({ approval: { allowed: false }, runner: async () => { ran += 1; return {}; } });
  assert.equal(ran, 0);
  assert.equal(denied.snapshot().state, "blocked");
  assert.equal(denied.snapshot().handoff.status, "blocked");

  const budgetDbg = createDebugSession({ taskId: "dbg-budget", maxRetries: 2, optIn: true });
  budgetDbg.recordObservation({ summary: "flaky timeout" });
  budgetDbg.proposeHypothesis({ hypothesis: "h1", falsifiableCheck: "c1" });
  await budgetDbg.runCheck({ approval: { allowed: true }, runner: async () => ({ confirmed: false, resolved: false }) });
  assert.equal(budgetDbg.snapshot().state, "checked");
  budgetDbg.proposeHypothesis({ hypothesis: "h2", falsifiableCheck: "c2" });
  await budgetDbg.runCheck({ approval: { allowed: true }, runner: async () => ({ confirmed: false, resolved: false }) });
  const blocked = budgetDbg.snapshot();
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.retriesUsed, 2);
  assert.equal(blocked.rootCauseConfirmed, null);
  assert.match(blocked.uncertainty, /Retry budget/);

  const recurring = createDebugSession({ taskId: "dbg-recur", optIn: true });
  recurring.recordObservation({ summary: "same error", output: "line 10" });
  const priorCount = recurring.snapshot().evidence.length;
  recurring.recordObservation({ summary: "same error", output: "line 10" });
  assert.equal(recurring.snapshot().state, "blocked");
  assert.equal(recurring.snapshot().evidence.length, priorCount + 1);
});
