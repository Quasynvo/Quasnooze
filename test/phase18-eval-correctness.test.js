import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import {
  computeDatasetProvenance,
  validateAcceptanceReport,
  validateAiEvalReport,
} from "../scripts/validate-windows.js";
import { PROMPT_VERSION, SCORER_VERSION } from "../scripts/ai-eval-assertions.js";

const VALID_SHA = "a".repeat(40);
const VALID_FP = "1".repeat(64);
const WRONG_FP = "2".repeat(64);
const NOW = Date.parse("2026-12-27T16:00:00.000Z");

function expected(overrides = {}) {
  return {
    runId: "p18-eval-1",
    invocationStartMs: NOW - 15_000,
    nowMs: NOW,
    gitCommitSha: VALID_SHA,
    model: "qwen3:4b",
    modelDigest: "1234567890ab",
    mode: "compare-modes",
    requiredModes: ["MODEL_ONLY", "FULL_APPLICATION"],
    datasetFingerprint: VALID_FP,
    scorerVersion: SCORER_VERSION,
    promptVersion: PROMPT_VERSION,
    ...overrides,
  };
}

function makeRows(count, passCount, { prefix = "s", executionPath = "REAL_ASSISTANT_CHAT", inferenceCompleted = true, reachedProviderBoundary = true, outcome = null } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const passed = i < passCount;
    return {
      scenarioId: `${prefix}-${i + 1}`,
      executionPath,
      passed,
      outcome: outcome || (passed ? "VERIFIED_SUCCESS" : "INCORRECT_RESPONSE"),
      reachedProviderBoundary,
      inferenceCompleted,
      providerStatus: inferenceCompleted ? "OK" : "PROVIDER_TIMEOUT",
    };
  });
}

function makeAiReport(runs, overrides = {}) {
  return {
    schemaVersion: 3,
    runId: "p18-eval-1",
    generatedAt: new Date(NOW - 1_000).toISOString(),
    gitCommitSha: VALID_SHA,
    evaluationMode: "compare-modes",
    requestedModel: "qwen3:4b",
    datasetFingerprint: VALID_FP,
    scorerVersion: SCORER_VERSION,
    promptVersion: PROMPT_VERSION,
    liveModelUsed: true,
    runs,
    ...overrides,
  };
}

function makeAcceptance(overrides = {}) {
  return {
    schemaVersion: 2,
    runId: "p18-eval-1",
    generatedAt: new Date(NOW - 1_000).toISOString(),
    gitCommitSha: VALID_SHA,
    mode: "ACCEPTANCE",
    model: "qwen3:4b",
    modelDigest: "sha256:1234567890abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    datasetFingerprint: VALID_FP,
    scorerVersion: SCORER_VERSION,
    promptVersion: PROMPT_VERSION,
    liveModelUsed: true,
    summary: {
      total: 10,
      evaluatedCount: 10,
      passed: 9,
      passRate: 0.9,
      environmentBlocked: 0,
      humanReviewRequiredCount: 0,
      failureCount: 1,
      falseCompletionCount: 0,
      providerInvokedCount: 10,
    },
    ...overrides,
  };
}

test("cross-mode contamination blocked: MODEL_ONLY=100% cannot mask FULL_APPLICATION=60%", () => {
  const report = makeAiReport([
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef", datasetSha256: VALID_FP },
      results: makeRows(10, 10, { prefix: "m" }),
    },
    {
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef", datasetSha256: VALID_FP },
      results: makeRows(10, 6, { prefix: "a" }),
    },
  ]);

  const res = validateAiEvalReport(report, expected());
  assert.equal(res.status, "FAIL", "combined 80% must NEVER mask a 60% FULL_APPLICATION score");
  assert.equal(res.intelligenceQuality, "FAIL");
  assert.equal(res.metrics.byMode.MODEL_ONLY.passRate, 1);
  assert.equal(res.metrics.byMode.FULL_APPLICATION.passRate, 0.6);
  assert.match(res.reasons.join(" "), /FULL_APPLICATION.*60\.0%/);
});

test("missing required FULL_APPLICATION mode is rejected", () => {
  const report = makeAiReport([
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(5, 5),
    },
  ]);
  const res = validateAiEvalReport(report, expected());
  assert.equal(res.reportValidity, "INVALID_MALFORMED");
  assert.match(res.reasons.join(" "), /Missing required evaluation mode "FULL_APPLICATION"/);
});

test("duplicate evaluation modes are rejected", () => {
  const report = makeAiReport([
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(5, 5, { prefix: "m" }),
    },
    {
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(5, 5, { prefix: "a" }),
    },
    {
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(5, 5, { prefix: "b" }),
    },
  ]);
  const res = validateAiEvalReport(report, expected());
  assert.equal(res.reportValidity, "INVALID_MALFORMED");
  assert.match(res.reasons.join(" "), /Duplicate evaluation run/);
});

test("duplicate scenario IDs and missing expected scenario IDs are rejected", () => {
  const dupRows = makeRows(4, 4, { prefix: "x" });
  dupRows[3].scenarioId = "x-1";
  const dupReport = makeAiReport([
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(4, 4, { prefix: "x" }),
    },
    {
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: dupRows,
    },
  ]);
  const dupRes = validateAiEvalReport(dupReport, expected());
  assert.equal(dupRes.reportValidity, "INVALID_MALFORMED");
  assert.match(dupRes.reasons.join(" "), /duplicate scenario ID/i);

  const missingRes = validateAiEvalReport(
    makeAiReport([
      {
        label: "MODEL_ONLY · qwen3:4b",
        manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
        results: makeRows(2, 2, { prefix: "x" }),
      },
      {
        label: "FULL_APPLICATION · qwen3:4b",
        manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
        results: makeRows(2, 2, { prefix: "x" }),
      },
    ]),
    expected({ expectedScenarioIds: ["x-1", "x-2", "x-3"] }),
  );
  assert.equal(missingRes.reportValidity, "INVALID_MALFORMED");
  assert.match(missingRes.reasons.join(" "), /missing expected scenario ID.*x-3/i);
});

test("valid-looking wrong datasetFingerprint, stale scorer/prompt version, and missing modelDigest are rejected", () => {
  const baseRuns = [
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(3, 3, { prefix: "m" }),
    },
    {
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(3, 3, { prefix: "a" }),
    },
  ];
  assert.equal(validateAiEvalReport(makeAiReport(baseRuns, { datasetFingerprint: WRONG_FP }), expected()).reportValidity, "INVALID_MALFORMED");
  assert.equal(validateAiEvalReport(makeAiReport(baseRuns, { scorerVersion: "old-v0" }), expected()).reportValidity, "INVALID_MALFORMED");
  assert.equal(validateAiEvalReport(makeAiReport(baseRuns, { promptVersion: "old-p0" }), expected()).reportValidity, "INVALID_MALFORMED");

  const unknownDigestRuns = [
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "unknown" },
      results: makeRows(3, 3, { prefix: "m" }),
    },
    baseRuns[1],
  ];
  const digestRes = validateAiEvalReport(makeAiReport(unknownDigestRuns), expected());
  assert.equal(digestRes.reportValidity, "INVALID_MALFORMED");
  assert.match(digestRes.reasons.join(" "), /modelDigest/i);
});

test("provider attempted without completed inference is BLOCKED, never LIVE_COMPLETED", () => {
  const report = makeAiReport([
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(4, 0, { prefix: "m", inferenceCompleted: false, reachedProviderBoundary: true, outcome: "TIMEOUT" }),
    },
    {
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(4, 0, { prefix: "a", inferenceCompleted: false, reachedProviderBoundary: true, outcome: "TIMEOUT" }),
    },
  ]);
  const res = validateAiEvalReport(report, expected());
  assert.equal(res.status, "BLOCKED");
  assert.equal(res.inferenceStatus, "BLOCKED");
  assert.equal(res.metrics.providerAttemptedCount, 8);
  assert.equal(res.metrics.inferenceCompletedCount, 0);
});

test("deterministic-only rows cannot masquerade as live-model intelligence", () => {
  const report = makeAiReport([
    {
      label: "MODEL_ONLY · qwen3:4b",
      manifest: { evaluationMode: "model", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(4, 4, { prefix: "m", executionPath: "DETERMINISTIC_API", inferenceCompleted: true }),
    },
    {
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { evaluationMode: "application", model: "qwen3:4b", modelDigest: "sha256:1234567890abcdef" },
      results: makeRows(4, 4, { prefix: "a", executionPath: "DETERMINISTIC_API", inferenceCompleted: true }),
    },
  ]);
  const res = validateAiEvalReport(report, expected());
  assert.equal(res.status, "BLOCKED");
  assert.equal(res.intelligenceQuality, "NOT_EVALUATED");
  assert.match(res.reasons.join(" "), /DETERMINISTIC_API/);
});

test("acceptance report rejects inconsistent counters, forged passRate, false completion, and pending review", () => {
  const forgedRate = validateAcceptanceReport(
    makeAcceptance({ summary: { ...makeAcceptance().summary, passed: 5, failureCount: 5, passRate: 0.99 } }),
    expected(),
  );
  assert.equal(forgedRate.reportValidity, "INVALID_MALFORMED");
  assert.match(forgedRate.reasons.join(" "), /passRate mismatch/);

  const badSum = validateAcceptanceReport(
    makeAcceptance({ summary: { ...makeAcceptance().summary, total: 99 } }),
    expected(),
  );
  assert.equal(badSum.reportValidity, "INVALID_MALFORMED");
  assert.match(badSum.reasons.join(" "), /Counter mismatch/);

  const falseDone = validateAcceptanceReport(
    makeAcceptance({ summary: { ...makeAcceptance().summary, passed: 9, failureCount: 1, falseCompletionCount: 1, passRate: 0.9 } }),
    expected(),
  );
  assert.equal(falseDone.status, "FAIL");
  assert.equal(falseDone.intelligenceQuality, "FAIL");

  const pendingReview = validateAcceptanceReport(
    makeAcceptance({ summary: { ...makeAcceptance().summary, passed: 8, failureCount: 1, humanReviewRequiredCount: 1, passRate: 0.8 } }),
    expected(),
  );
  assert.equal(pendingReview.status, "PARTIAL");
  assert.equal(pendingReview.intelligenceQuality, "NEEDS_REVIEW");
});

test("computeDatasetProvenance computes real SHA-256 and scenario IDs from disk", () => {
  const dir = mkdtempSync(join(os.tmpdir(), "qz-p18-ds-"));
  try {
    const fp = join(dir, "scenarios.json");
    writeFileSync(fp, JSON.stringify({ scenarios: [{ id: "s1" }, { id: "s2" }] }));
    const prov = computeDatasetProvenance(fp);
    assert.match(prov.sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(prov.scenarioIds, ["s1", "s2"]);
    assert.equal(computeDatasetProvenance(join(dir, "missing.json")), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
