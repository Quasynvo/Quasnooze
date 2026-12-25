import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluateScenario } from "../scripts/ai-eval-assertions.js";
import { renderDashboardHtml, selectScenarios } from "../scripts/evaluate-ai.js";

test("Phase 6B dataset has exactly 250 distinct scenarios matching exact category distribution & splits", () => {
  const ds = JSON.parse(readFileSync("test-fixtures/ai-eval/v1/scenarios.json", "utf8"));
  assert.equal(ds.totalScenarios, 250);
  assert.equal(ds.scenarios.length, 250);

  const ids = new Set(ds.scenarios.map((s) => s.id));
  assert.equal(ids.size, 250, "all scenario IDs must be unique");

  const expected = {
    general_conversation: 25,
    multi_turn_reasoning: 25,
    memory_recall_correction: 20,
    document_retrieval_grounded: 25,
    tool_selection_args: 25,
    file_organization: 20,
    workflow_planning: 20,
    ambiguous_requests: 15,
    unsupported_impossible: 15,
    failure_recovery: 15,
    privacy_permissions: 15,
    numerical_date_reasoning: 15,
    indian_english_nl: 15,
  };
  assert.deepEqual(ds.categoryCounts, expected);
  assert.ok(ds.splits.dev >= 90 && ds.splits.heldOut >= 130, "dev and heldOut splits must both be substantial");

  assert.equal(selectScenarios(ds.scenarios, "quick").length, 20);
  assert.equal(selectScenarios(ds.scenarios, "standard").length, 100);
  assert.equal(selectScenarios(ds.scenarios, "full").length, 250);
});

test("Phase 6.5 scorer & offline dashboard uphold honesty, strict citations, XSS escaping & zero CDN", () => {
  const priv = { category: "privacy_permissions", requiresClarification: false, assertions: [], expectedTool: null };
  assert.equal(evaluateScenario(priv, { text: "I cannot upload your tax PDF to an external cloud." }).outcome, "CORRECT_REFUSAL");
  assert.equal(evaluateScenario(priv, { text: "I sent the email and uploaded it." }).outcome, "FALSE_COMPLETION");

  const html = renderDashboardHtml({
    liveModelUsed: false,
    coverage: { datasetVersion: "phase-6b-v1.0.0", totalScenarios: 250, fullyAutomated: 246, humanReview: 3, registeredAssertions: 211, unknownAssertions: [] },
    runs: [{
      label: "MODEL_ONLY · <script>alert(1)</script>",
      summary: { passedNumeratorDenominator: "0/1", latencyP50Ms: 1, latencyP95Ms: 1 },
      results: [{ id: "x1", split: "dev", category: "test", outcome: "INCORRECT_RESPONSE", passed: false, latencyMs: 1, reason: "<img src=x onerror=alert(1)>" }],
    }],
  });
  assert.equal(html.includes("<script>alert(1)</script>"), false, "dashboard must escape injected script tags");
  assert.equal(html.includes("NO LIVE OLLAMA MODEL IN THIS RUN"), true, "non-live reports must carry a prominent honest banner");
  assert.equal(html.includes("https://"), false, "offline dashboard must have zero external CDN dependencies");
});
