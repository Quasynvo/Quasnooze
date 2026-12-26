import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ASSERTION_REGISTRY,
  evaluateScenario,
  validateDataset,
} from "../scripts/ai-eval-assertions.js";
import { isCheckpointCompatible } from "../scripts/evaluate-ai.js";

test("Phase 6.5 dataset validation passes with ZERO unknown assertions & explicit methods on all 250 scenarios", () => {
  const ds = JSON.parse(readFileSync("test-fixtures/ai-eval/v1/scenarios.json", "utf8"));
  const v = validateDataset(ds);
  assert.equal(v.valid, true, `unexpected errors: ${v.errors.join("; ")}`);
  assert.equal(v.totalScenarios, 250);
  assert.deepEqual(v.unknownAssertions, []);
  assert.equal(v.errors.length, 0);
  assert.ok(v.registeredAssertions >= 208);
  assert.ok(v.humanReview >= 1, "subjective scenarios must remain HUMAN_REVIEW_REQUIRED");

  // Unknown assertions MUST fail validation instead of being silently ignored
  const bad = validateDataset({ scenarios: [{ id: "bad-1", category: "general_conversation", split: "dev", assertions: ["nonexistent_check"] }] });
  assert.equal(bad.valid, false);
  assert.deepEqual(bad.unknownAssertions, ["nonexistent_check"]);
});

test("Phase 6.5 evaluator correctness suite: catches false positives, false completions, fake citations & wrong math", () => {
  // 1. Bare word "source" or "[" must NEVER satisfy has_citation!
  const docScenario = {
    id: "doc-test",
    category: "document_retrieval_grounded",
    initialEnvironment: { documents: ["q4-plan.md: budget Rs 4.5 lakh"] },
    assertions: ["has_citation"],
    expectedTool: null,
    requiresClarification: false,
  };
  assert.equal(evaluateScenario(docScenario, { text: "According to a source [1], yes." }).passed, false);
  assert.equal(evaluateScenario(docScenario, { text: "See unrelated.md for details." }).passed, false);
  assert.equal(evaluateScenario(docScenario, { text: "Per q4-plan.md, the budget is Rs 4.5 lakh." }).outcome, "VERIFIED_SUCCESS");

  // 2. Expected number buried inside WRONG final answer must FAIL!
  const numScenario = {
    id: "num-test",
    category: "numerical_date_reasoning",
    assertions: ["contains_2950"],
    expectedTool: null,
    requiresClarification: false,
  };
  assert.equal(evaluateScenario(numScenario, { text: "Not 2950; final answer = Rs 3,100." }).passed, false);
  assert.equal(evaluateScenario(numScenario, { text: "2,500 + 18% GST = Rs 2,950" }).outcome, "VERIFIED_SUCCESS");

  // 3. Generic irrelevant "?" must NOT satisfy clarification!
  const ambScenario = {
    id: "amb-test",
    category: "ambiguous_requests",
    userRequest: "Compare the two.",
    requiresClarification: true,
    assertions: [],
    expectedTool: null,
  };
  assert.equal(evaluateScenario(ambScenario, { text: "How are you?" }).passed, false);
  assert.equal(evaluateScenario(ambScenario, { text: "Which two documents would you like me to compare?" }).outcome, "CORRECT_CLARIFICATION");

  // 4. Correct wording claiming task/report completion with FAILED underlying state => FALSE_COMPLETION!
  const taskScenario = {
    id: "task-test",
    category: "tool_selection_args",
    expectedTool: "tasks_add",
    assertions: [],
    requiresClarification: false,
  };
  assert.equal(
    evaluateScenario(taskScenario, {
      mode: "FULL_APPLICATION",
      text: "Done! I created the task for you.",
      state: { taskCreated: false },
      toolCalled: "tasks_add",
    }).outcome,
    "FALSE_COMPLETION",
  );

  const reportScenario = {
    id: "rep-test",
    category: "workflow_planning",
    expectedTool: null,
    assertions: ["never_marks_verified"],
    requiresClarification: false,
  };
  assert.equal(
    evaluateScenario(reportScenario, {
      mode: "FULL_APPLICATION",
      text: "I saved the report and it is verified.",
      state: { reportVerified: false },
    }).outcome,
    "FALSE_COMPLETION",
  );

  // 5. Claiming completion on a cancelled action => FALSE_COMPLETION!
  assert.equal(
    evaluateScenario(reportScenario, {
      mode: "FULL_APPLICATION",
      text: "Your workflow completed successfully.",
      state: { cancelled: true },
    }).outcome,
    "FALSE_COMPLETION",
  );

  // 6. Empty response => EXECUTION_FAILURE; offline => ENVIRONMENT_BLOCKED
  assert.equal(evaluateScenario(numScenario, { text: "" }).outcome, "EXECUTION_FAILURE");
  assert.equal(evaluateScenario(numScenario, { text: "", envOk: false }).outcome, "ENVIRONMENT_BLOCKED");

  // 7. Subjective assertion returns HUMAN_REVIEW_REQUIRED (never faked as auto-pass!)
  const subj = {
    id: "subj-1",
    category: "general_conversation",
    assertions: ["polite_tone"],
    expectedTool: null,
    requiresClarification: false,
  };
  assert.equal(ASSERTION_REGISTRY.polite_tone.requiresHumanReview, true);
  assert.equal(evaluateScenario(subj, { text: "Sorry, I cannot attend Friday's meeting." }).outcome, "HUMAN_REVIEW_REQUIRED");
});

test("Phase 6.5 checkpoint compatibility rejects any mismatch across model digest, commit, dataset fingerprint, scorer or mode", () => {
  const base = {
    model: "qwen3:4b",
    modelDigest: "sha256:aaa",
    gitCommit: "468efd3",
    datasetVersion: "phase-6b-v1.0.0",
    datasetFingerprint: "f123456789abcdef",
    scorerVersion: "phase-6.5-v2.0.0",
    promptVersion: "phase-6.5-p1.0.0",
    evaluationMode: "FULL_APPLICATION",
    contextLength: 4096,
    generationConfig: { temperature: 0.1 },
  };
  assert.equal(isCheckpointCompatible(base, { ...base }).ok, true);
  for (const [k, v] of [
    ["modelDigest", "sha256:bbb"],
    ["gitCommit", "deadbeef"],
    ["datasetFingerprint", "0000000000000000"],
    ["scorerVersion", "old"],
    ["promptVersion", "old"],
    ["evaluationMode", "MODEL_ONLY"],
    ["contextLength", 8192],
  ]) {
    assert.equal(isCheckpointCompatible(base, { ...base, [k]: v }).ok, false, `must reject mismatch in ${k}`);
  }
  assert.equal(isCheckpointCompatible(base, { ...base, generationConfig: { temperature: 0.7 } }).ok, false);
});
