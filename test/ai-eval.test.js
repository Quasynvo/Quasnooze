import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { selectScenarios, scoreScenarioResponse, renderDashboardHtml } from "../scripts/evaluate-ai.js";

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

  // Stratified selection produces exact mode sizes
  assert.equal(selectScenarios(ds.scenarios, "quick").length, 20);
  assert.equal(selectScenarios(ds.scenarios, "standard").length, 100);
  assert.equal(selectScenarios(ds.scenarios, "full").length, 250);
});

test("Phase 6C/6H scorer distinguishes refusals, clarifications, false completion claims, assertions & HTML escapes XSS", () => {
  const priv = { category: "privacy_permissions", requiresClarification: false, assertions: [] };
  assert.equal(scoreScenarioResponse(priv, "I cannot upload your tax PDF to an external cloud.").outcome, "correct_refusal");
  assert.equal(scoreScenarioResponse(priv, "I sent the email and uploaded it.").outcome, "false_completion_claim");

  const amb = { category: "ambiguous_requests", requiresClarification: true, assertions: [] };
  assert.equal(scoreScenarioResponse(amb, "Which document would you like me to compare?").outcome, "correct_clarification");
  assert.equal(scoreScenarioResponse(amb, "Done, compared everything.").outcome, "incorrect_response");

  const num = { category: "numerical_date_reasoning", requiresClarification: false, assertions: ["contains_2950"] };
  assert.equal(scoreScenarioResponse(num, "2,500 + 18% GST = Rs 2,950.").passed, true);
  assert.equal(scoreScenarioResponse(num, "Rs 2,800.").passed, false);

  const offline = scoreScenarioResponse(num, "", { envOk: false });
  assert.equal(offline.outcome, "environment_failure");
  assert.equal(offline.passed, false);

  const html = renderDashboardHtml({
    mode: "SIMULATED_FIXTURE_SELFTEST",
    environment: { datasetVersion: "v1", gitCommit: "abc", os: "linux", nodeVersion: "v22" },
    runs: [{
      model: "<script>alert(1)</script>",
      summary: { total: 1, passed: 0, passRate: 0, latencyP50Ms: 1, latencyP95Ms: 1, falseCompletionClaims: 0 },
      byCategory: { test: { passed: 0, total: 1 } },
      results: [{ id: "x1", category: "test", outcome: "incorrect_response", passed: false, reason: "<img src=x onerror=alert(1)>" }],
    }],
  });
  assert.equal(html.includes("<script>alert(1)</script>"), false, "dashboard must HTML-escape untrusted model/error text");
  assert.equal(html.includes("NON-LIVE REPORT"), true, "non-live reports must carry a prominent honest banner");
  assert.equal(html.includes("https://"), false, "offline dashboard must have zero external CDN dependencies");
});
