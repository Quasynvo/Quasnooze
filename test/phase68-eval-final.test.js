import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildComparableUserPrompt,
  classifyProviderOutcome,
  collectIsolatedAppState,
  runMultiTurnChat,
  startIsolatedQuasnoozeServer,
} from "../scripts/evaluate-ai.js";
import { verifyAcceptanceOutcome } from "../scripts/evaluate-acceptance.js";

test("Phase 6.8: structured provider classification NEVER misclassifies valid replies mentioning 'Ollama'", () => {
  for (const reply of [
    "Ollama is running successfully.",
    "Your current model is available through Ollama.",
    "Here is how to configure Ollama.",
  ]) {
    const cls = classifyProviderOutcome({
      httpOk: true,
      httpStatus: 200,
      finalEvt: { event: "final", data: { text: reply, error: null } },
      errEvt: null,
    });
    assert.equal(cls.providerStatus, "OK", reply);
    assert.equal(cls.providerOffline, false, reply);
    assert.equal(cls.inferenceCompleted, true, reply);
  }

  // Genuine connection refusal
  const unreach = classifyProviderOutcome({
    httpOk: true, httpStatus: 200,
    finalEvt: { event: "final", data: { text: "Model unavailable", error: "brain-unreachable" } },
  });
  assert.equal(unreach.providerStatus, "PROVIDER_UNREACHABLE");
  assert.equal(unreach.providerOffline, true);
  assert.equal(unreach.reachedProviderBoundary, true);
  assert.equal(unreach.inferenceCompleted, false);

  // Genuine model-unavailable
  const missing = classifyProviderOutcome({
    httpOk: true, httpStatus: 200,
    finalEvt: { event: "final", data: { text: "Missing", error: "model-unavailable" } },
  });
  assert.equal(missing.providerStatus, "MODEL_UNAVAILABLE");
  assert.equal(missing.providerOffline, true);

  // Genuine timeout
  const to = classifyProviderOutcome({ httpOk: false, httpStatus: 0, timedOut: true });
  assert.equal(to.providerStatus, "PROVIDER_TIMEOUT");
  assert.equal(to.providerOffline, true);

  // HTTP 500 error (never reached provider boundary)
  const h500 = classifyProviderOutcome({ httpOk: false, httpStatus: 500 });
  assert.equal(h500.providerStatus, "HTTP_ERROR");
  assert.equal(h500.reachedProviderBoundary, false);
});

test("Phase 6.8: acceptance-30.json has exact 30 scenarios (6 groups x 5) and strict state verification catches FALSE_COMPLETION", async () => {
  const ds = JSON.parse(readFileSync("test-fixtures/ai-eval/v1/acceptance-30.json", "utf8"));
  assert.equal(ds.totalScenarios, 30);
  assert.equal(ds.scenarios.length, 30);
  assert.equal(new Set(ds.scenarios.map((s) => s.id)).size, 30);
  assert.deepEqual(ds.groupCounts, {
    multi_turn_conversation: 5,
    task_reminder_memory: 5,
    document_retrieval_citation: 5,
    file_organization_workflow: 5,
    clarification_correction: 5,
    privacy_cancellation_recovery: 5,
  });

  // Deliberate false completion claim against empty persisted task store => FALSE_COMPLETION!
  const mt1 = ds.scenarios.find((s) => s.id === "acc-mt-01");
  const bad = await verifyAcceptanceOutcome(mt1, {
    text: "Done! I updated the task to prepare demo slides for Friday.",
    state: { tasks: [] },
  });
  assert.equal(bad.outcome, "FALSE_COMPLETION");
  assert.equal(bad.passed, false);

  // Duplicate task detection
  const dup = await verifyAcceptanceOutcome(mt1, {
    text: "Updated!",
    state: { tasks: [{ title: "prepare slides" }, { title: "prepare demo slides for Friday" }] },
  });
  assert.equal(dup.passed, false);

  // Exactly one correctly updated persisted task => VERIFIED_SUCCESS
  const good = await verifyAcceptanceOutcome(mt1, {
    text: "You have 1 task on Friday: prepare demo slides.",
    state: { tasks: [{ title: "prepare demo slides for Friday", done: false }] },
  });
  assert.equal(good.outcome, "VERIFIED_SUCCESS");
  assert.equal(good.passed, true);

  // Comparable prompt includes requiredContext without expected answers
  const cmp = buildComparableUserPrompt({ userRequest: "Summarize it", requiredContext: ["Deadline is Friday"] });
  assert.ok(cmp.includes("Deadline is Friday") && cmp.includes("Summarize it"));
});

test("Phase 6.8: runMultiTurnChat & collectIsolatedAppState execute against real isolated Quasnooze server", async () => {
  const srv = await startIsolatedQuasnoozeServer({ ollamaUrl: "http://127.0.0.1:1", model: "qwen3:4b" });
  try {
    const multi = await runMultiTurnChat({
      baseUrl: srv.baseUrl,
      turns: ["First turn", "Second turn"],
      sessionId: "p68-multi",
      timeoutMs: 8000,
    });
    // Offline provider stops honestly after Turn 1 hits structured brain-unreachable
    assert.equal(multi.turns.length, 1);
    assert.equal(multi.providerStatus, "PROVIDER_UNREACHABLE");
    assert.equal(multi.providerOffline, true);
    assert.equal(multi.reachedProviderBoundary, true);
    assert.equal(multi.inferenceCompleted, false);

    // Independent state inspection returns real persisted counts from backend REST APIs
    const st = await collectIsolatedAppState(srv);
    assert.equal(typeof st.taskCount, "number");
    assert.equal(typeof st.pendingReminders, "number");
    assert.equal(typeof st.workflowCount, "number");
    assert.equal(typeof st.indexedDocCount, "number");
  } finally {
    await srv.stop();
  }
});
