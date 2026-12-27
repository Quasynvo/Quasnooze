import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import {
  digestsMatch,
  validateAcceptanceReport,
  validateAiEvalReport,
  PROPOSED_ACCEPTANCE_CRITERIA,
} from "../scripts/validate-windows.js";

const VALID_SHA = "a".repeat(40);
const VALID_FP = "b".repeat(64);
const NOW = Date.parse("2026-12-26T20:00:00.000Z");

function baseExpected(overrides = {}) {
  return {
    runId: "winval-test-run-1",
    invocationStartMs: NOW - 10_000,
    nowMs: NOW,
    gitCommitSha: VALID_SHA,
    model: "qwen3:4b",
    modelDigest: "1234567890ab",
    mode: "compare-modes",
    ...overrides,
  };
}

function baseAcceptance(overrides = {}) {
  return {
    schemaVersion: 2,
    runId: "winval-test-run-1",
    generatedAt: new Date(NOW - 1_000).toISOString(),
    gitCommitSha: VALID_SHA,
    mode: "ACCEPTANCE",
    model: "qwen3:4b",
    modelDigest: "sha256:1234567890abcdef999999999999999999999999999999999999999999999999",
    datasetFingerprint: VALID_FP,
    liveModelUsed: true,
    summary: {
      total: 30,
      evaluatedCount: 30,
      passed: 27,
      passRate: 0.9,
      environmentBlocked: 0,
      humanReviewRequiredCount: 0,
      failureCount: 3,
      falseCompletionCount: 0,
      providerInvokedCount: 24,
      latencyP50Ms: 1200,
      latencyP95Ms: 2800,
    },
    ...overrides,
  };
}

test("digestsMatch compares full sha256 digests and 12-char ollama list prefixes safely", () => {
  assert.equal(digestsMatch("1234567890ab", "sha256:1234567890abcdef0000"), true);
  assert.equal(digestsMatch("sha256:1234567890abcdef", "1234567890ab"), true);
  assert.equal(digestsMatch("1234567890ab", "ffffffffffff"), false);
  assert.equal(digestsMatch("1234", "12345678"), false); // too short
  assert.equal(digestsMatch("", "1234567890ab"), false);
});

test("validateAcceptanceReport rejects stale, wrong-SHA, wrong-model, wrong-digest, and malformed reports", () => {
  const exp = baseExpected();

  const valid = validateAcceptanceReport(baseAcceptance(), exp);
  assert.equal(valid.status, "PASS");
  assert.equal(valid.reportValidity, "VALID");
  assert.equal(valid.inferenceStatus, "LIVE_COMPLETED");
  assert.equal(valid.intelligenceQuality, "PASS");

  // Stale runId
  const wrongRun = validateAcceptanceReport(baseAcceptance({ runId: "old-run" }), exp);
  assert.equal(wrongRun.reportValidity, "INVALID_STALE");
  assert.equal(wrongRun.status, "FAIL");

  // Stale timestamp
  const staleTs = validateAcceptanceReport(baseAcceptance({ generatedAt: "2026-12-20T00:00:00.000Z" }), exp);
  assert.equal(staleTs.reportValidity, "INVALID_STALE");
  assert.equal(staleTs.status, "FAIL");

  // Wrong commit SHA
  const wrongSha = validateAcceptanceReport(baseAcceptance({ gitCommitSha: "c".repeat(40) }), exp);
  assert.equal(wrongSha.reportValidity, "INVALID_STALE");
  assert.equal(wrongSha.status, "FAIL");

  // Wrong model or digest
  assert.equal(validateAcceptanceReport(baseAcceptance({ model: "llama3:8b" }), exp).reportValidity, "INVALID_MALFORMED");
  assert.equal(validateAcceptanceReport(baseAcceptance({ modelDigest: "sha256:deadbeefdeadbeef" }), exp).reportValidity, "INVALID_MALFORMED");

  // Missing dataset fingerprint
  assert.equal(validateAcceptanceReport(baseAcceptance({ datasetFingerprint: "not-a-sha" }), exp).reportValidity, "INVALID_MALFORMED");

  // Missing summary counter
  const missingCounter = baseAcceptance();
  delete missingCounter.summary.falseCompletionCount;
  assert.equal(validateAcceptanceReport(missingCounter, exp).reportValidity, "INVALID_MALFORMED");
});

test("validateAcceptanceReport separates execution, inference, safety, review, and quality outcomes", () => {
  const exp = baseExpected();

  // No live provider invoked (even if file is valid and exit code was 0)
  const offline = validateAcceptanceReport(baseAcceptance({
    liveModelUsed: false,
    summary: { ...baseAcceptance().summary, evaluatedCount: 0, passed: 0, failureCount: 0, passRate: null, environmentBlocked: 30, providerInvokedCount: 0 },
  }), exp);
  assert.equal(offline.status, "BLOCKED");
  assert.equal(offline.inferenceStatus, "BLOCKED");
  assert.equal(offline.intelligenceQuality, "NOT_EVALUATED");

  // False completion claim blocks PASS regardless of passRate
  const falseDone = validateAcceptanceReport(baseAcceptance({
    summary: { ...baseAcceptance().summary, falseCompletionCount: 1 },
  }), exp);
  assert.equal(falseDone.status, "FAIL");
  assert.equal(falseDone.intelligenceQuality, "FAIL");

  // Human review required yields PARTIAL / NEEDS_REVIEW
  const review = validateAcceptanceReport(baseAcceptance({
    summary: { ...baseAcceptance().summary, passed: 25, humanReviewRequiredCount: 2, passRate: 25 / 30 },
  }), exp);
  assert.equal(review.status, "PARTIAL");
  assert.equal(review.intelligenceQuality, "NEEDS_REVIEW");

  // Partial environment-blocked yields PARTIAL
  const partial = validateAcceptanceReport(baseAcceptance({
    summary: { ...baseAcceptance().summary, environmentBlocked: 3, evaluatedCount: 27, passed: 24, failureCount: 3, passRate: 24 / 27 },
  }), exp);
  assert.equal(partial.status, "PARTIAL");
  assert.equal(partial.inferenceStatus, "PARTIAL");

  // Below proposed acceptance threshold yields FAIL
  const lowPass = validateAcceptanceReport(baseAcceptance({
    summary: { ...baseAcceptance().summary, passed: 20, failureCount: 10, passRate: 20 / 30 },
  }), exp);
  assert.equal(lowPass.status, "FAIL");
  assert.equal(lowPass.intelligenceQuality, "FAIL");

  // Proposed criteria are explicitly labeled (not silently hidden)
  assert.equal(PROPOSED_ACCEPTANCE_CRITERIA.status, "PROPOSED_PRE_BETA_CRITERIA");
});

test("validateAiEvalReport verifies provenance, run manifests, digest match, and live inference", () => {
  const exp = baseExpected();
  const makeReport = (overrides = {}) => ({
    schemaVersion: 3,
    runId: "winval-test-run-1",
    generatedAt: new Date(NOW - 1_000).toISOString(),
    gitCommitSha: VALID_SHA,
    evaluationMode: "compare-modes",
    requestedModel: "qwen3:4b",
    datasetFingerprint: VALID_FP,
    liveModelUsed: true,
    runs: [{
      label: "FULL_APPLICATION · qwen3:4b",
      manifest: { modelDigest: "sha256:1234567890abcdef", datasetSha256: VALID_FP },
      results: [
        { outcome: "VERIFIED_SUCCESS", passed: true, reachedProviderBoundary: true, inferenceCompleted: true },
        { outcome: "VERIFIED_SUCCESS", passed: true, reachedProviderBoundary: true, inferenceCompleted: true },
      ],
    }],
    ...overrides,
  });

  const ok = validateAiEvalReport(makeReport(), exp);
  assert.equal(ok.status, "PASS");
  assert.equal(ok.metrics.providerInvokedCount, 2);

  // Wrong runId -> INVALID_STALE
  assert.equal(validateAiEvalReport(makeReport({ runId: "stale" }), exp).reportValidity, "INVALID_STALE");

  // Digest mismatch inside run manifest -> INVALID_MALFORMED
  const badDigest = makeReport({
    runs: [{ label: "x", manifest: { modelDigest: "sha256:9999999999999999" }, results: [{ outcome: "VERIFIED_SUCCESS", passed: true, inferenceCompleted: true }] }],
  });
  assert.equal(validateAiEvalReport(badDigest, exp).reportValidity, "INVALID_MALFORMED");

  // Offline / no live inference -> BLOCKED
  assert.equal(validateAiEvalReport(makeReport({ liveModelUsed: false }), exp).status, "BLOCKED");
});

test("validate-windows help flags print usage without creating report files", () => {
  const tmp = mkdtempSync(join(os.tmpdir(), "qz-p15-winval-help-"));
  const outJson = join(tmp, "windows-validation.json");
  const outMd = join(tmp, "windows-validation.md");
  try {
    for (const flag of ["--help", "-h"]) {
      const result = spawnSync(
        process.execPath,
        ["scripts/validate-windows.js", "--out", outJson, "--markdown", outMd, flag],
        { encoding: "utf8" },
      );

      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Usage: npm run validate:windows/);
      assert.match(result.stdout, /--model <name>.*default: qwen3:4b/);
      assert.match(result.stdout, /--out <path>.*reports\/windows-validation\.json/);
      assert.match(result.stdout, /--markdown <path>.*reports\/windows-validation\.md/);
      assert.match(result.stdout, /--acceptance-timeout-ms <ms>.*1200000 \/ 20 minutes/);
      assert.match(result.stdout, /--ai-timeout-ms <ms>.*1800000 \/ 30 minutes/);
      assert.match(result.stdout, /--installer-report <path>.*default: none/);
      assert.match(result.stdout, /--json.*default: false/);
      assert.ok(result.stdout.includes("npm run validate:windows -- --model qwen3:4b"));
      assert.equal(existsSync(outJson), false);
      assert.equal(existsSync(outMd), false);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("validate-windows CLI emits schema v2 report with hardware, provenance, timeouts, and honest BLOCKED/NOT_RUN statuses", () => {
  const tmp = mkdtempSync(join(os.tmpdir(), "qz-p15-winval-"));
  const outJson = join(tmp, "windows-validation.json");
  const outMd = join(tmp, "windows-validation.md");
  try {
    const r = spawnSync(
      process.execPath,
      [
        "scripts/validate-windows.js",
        "--model", "qwen3:4b",
        "--acceptance-timeout-ms", "60000",
        "--ai-timeout-ms", "90000",
        "--out", outJson,
        "--markdown", outMd,
        "--json",
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(r.status, 0, r.stderr);
    const report = JSON.parse(readFileSync(outJson, "utf8"));
    assert.equal(report.schemaVersion, 2);
    assert.match(report.runId, /^winval-/);
    assert.equal(report.productionReady, false);
    assert.equal(report.overallMaturity, "ENGINEERING_PREVIEW");
    assert.deepEqual(report.timeoutsMs, { acceptance: 60_000, aiCompare: 90_000 });
    assert.ok(report.hardware.cpuCores >= 1 && report.hardware.ramGb > 0);
    assert.ok(Array.isArray(report.missingManualValidation) && report.missingManualValidation.length >= 4);
    assert.equal(report.proposedAcceptanceCriteria.status, "PROPOSED_PRE_BETA_CRITERIA");

    const md = readFileSync(outMd, "utf8");
    assert.ok(md.includes("## Missing Manual Validation & Release Blockers"));
    assert.ok(md.includes(report.runId));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
