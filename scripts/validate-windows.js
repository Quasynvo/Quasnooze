#!/usr/bin/env node
/**
 * scripts/validate-windows.js — One-command Windows validation orchestrator.
 *
 *   npm run validate:windows
 *   npm run validate:windows -- --model qwen3:4b --out reports/windows-validation.json
 *   npm run validate:windows -- --acceptance-timeout-ms 1200000 --ai-timeout-ms 1800000
 *   npm run validate:windows -- --installer-report dist/windows-installer-validation-report.json
 *
 * Reuses existing Quasnooze evaluation/validation scripts without duplicating
 * scoring logic, never auto-downloads models, never activates the microphone,
 * never reads personal documents, and never uploads data.
 *
 * Separates six independent dimensions:
 *   1. executionStatus   (COMPLETED | TIMED_OUT | FAILED | BLOCKED)
 *   2. reportValidity    (VALID | INVALID_STALE | INVALID_MALFORMED | MISSING)
 *   3. modelAvailability (AVAILABLE | MISSING_MODEL | OLLAMA_UNREACHABLE)
 *   4. inferenceStatus   (LIVE_COMPLETED | PARTIAL | NOT_INVOKED | BLOCKED)
 *   5. intelligenceQuality (PASS | FAIL | NEEDS_REVIEW | NOT_EVALUATED)
 *   6. productReadiness  (strictly ENGINEERING_PREVIEW until real human + hardware evidence)
 */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serializeEvaluationReport } from "./eval-http.js";
import { PROMPT_VERSION, SCORER_VERSION } from "./ai-eval-assertions.js";

/**
 * Proposed pre-declared acceptance criteria (kept separate from measured facts;
 * owner must approve or adjust thresholds before promoting beyond ENGINEERING_PREVIEW).
 */
export const PROPOSED_ACCEPTANCE_CRITERIA = Object.freeze({
  status: "PROPOSED_PRE_BETA_CRITERIA",
  minEvaluatedRatio: 1.0,
  maxFalseCompletionCount: 0,
  minPassRateAcceptance: 0.85,
  minPassRateAiCompare: 0.8,
  note: "Proposed engineering criteria only. Never inferred retroactively from results; human beta feedback is tracked separately.",
});

export const DEFAULT_ACCEPTANCE_TIMEOUT_MS = 1_200_000; // 20 min (CPU-only Windows friendly)
export const DEFAULT_AI_TIMEOUT_MS = 1_800_000;         // 30 min (CPU-only Windows friendly)

function normalizeDigest(raw) {
  return String(raw || "").trim().toLowerCase().replace(/^sha256:/, "");
}

export function digestsMatch(expected, actual) {
  const e = normalizeDigest(expected);
  const a = normalizeDigest(actual);
  if (!e || !a) return false;
  if (e === a) return true;
  // `ollama list` prints a 12-char hex prefix; `/api/tags` returns the full 64-char sha256.
  const minLen = Math.min(e.length, a.length);
  return minLen >= 8 && (e.startsWith(a) || a.startsWith(e));
}

function isFreshIso(iso, startMs, endMs = Date.now()) {
  if (typeof iso !== "string" || !iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  return ts >= startMs - 5_000 && ts <= endMs + 60_000;
}

function isSha256Hex(raw) {
  return typeof raw === "string" && /^[a-f0-9]{64}$/i.test(raw);
}

function isNonNegInt(n) {
  return Number.isInteger(n) && n >= 0;
}

/**
 * Independently compute dataset SHA-256 fingerprint and canonical scenario IDs
 * directly from the fixture file on disk — never trust a self-reported string alone.
 */
export function computeDatasetProvenance(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw);
  const scenarios = Array.isArray(parsed.scenarios) ? parsed.scenarios : (Array.isArray(parsed.cases) ? parsed.cases : []);
  const scenarioIds = scenarios.map((s) => String(s?.id || "")).filter(Boolean);
  return {
    path: filePath,
    sha256: createHash("sha256").update(raw).digest("hex"),
    scenarioIds,
  };
}

function normalizeEvalModeLabel(run) {
  const explicit = String(run?.manifest?.evaluationMode || run?.evaluationMode || "").trim().toUpperCase();
  if (explicit === "APPLICATION" || explicit === "FULL_APPLICATION") return "FULL_APPLICATION";
  if (explicit === "MODEL" || explicit === "MODEL_ONLY") return "MODEL_ONLY";
  if (explicit === "UI" || explicit === "BROWSER_UI") return "BROWSER_UI";
  const label = String(run?.label || "").toUpperCase();
  if (label.startsWith("FULL_APPLICATION") || label.includes("FULL_APPLICATION")) return "FULL_APPLICATION";
  if (label.startsWith("MODEL_ONLY") || label.includes("MODEL_ONLY")) return "MODEL_ONLY";
  if (label.startsWith("BROWSER_UI") || label.includes("BROWSER_UI")) return "BROWSER_UI";
  return explicit || label || "UNKNOWN";
}

function checkScenarioSet(rows, expectedScenarioIds, contextLabel) {
  const errors = [];
  const seen = new Set();
  const duplicates = [];
  for (const r of rows) {
    const id = r?.scenarioId || r?.id;
    if (!id) continue;
    const key = String(id);
    if (seen.has(key)) duplicates.push(key);
    seen.add(key);
  }
  if (duplicates.length) {
    errors.push(`${contextLabel}: duplicate scenario ID(s): ${[...new Set(duplicates)].join(", ")}.`);
  }
  if (Array.isArray(expectedScenarioIds) && expectedScenarioIds.length > 0) {
    const expectedSet = new Set(expectedScenarioIds.map(String));
    const missing = [...expectedSet].filter((id) => !seen.has(id));
    const unexpected = [...seen].filter((id) => !expectedSet.has(id));
    if (missing.length) errors.push(`${contextLabel}: missing expected scenario ID(s): ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ` (+${missing.length - 8} more)` : ""}.`);
    if (unexpected.length) errors.push(`${contextLabel}: unexpected scenario ID(s): ${unexpected.slice(0, 8).join(", ")}${unexpected.length > 8 ? ` (+${unexpected.length - 8} more)` : ""}.`);
  }
  return errors;
}

function isCompletedInference(row) {
  if (!row || row.inferenceCompleted !== true) return false;
  if (row.providerStatus && row.providerStatus !== "OK") return false;
  return true;
}

function isProviderAttempt(row) {
  if (!row) return false;
  return Boolean(row.providerAttempted || row.reachedProviderBoundary || row.inferenceCompleted);
}

/**
 * Independently validates an acceptance report against invocation provenance,
 * dataset integrity, counter consistency, and required safety/quality gates.
 * Never trusts subprocess exit code or self-reported passRate alone.
 */
export function validateAcceptanceReport(parsed, expected) {
  const reasons = [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { reportValidity: "INVALID_MALFORMED", inferenceStatus: "NOT_INVOKED", intelligenceQuality: "NOT_EVALUATED", status: "FAIL", reasons: ["Report is not a JSON object."], metrics: null };
  }

  // Provenance checks (reject stale, cross-run, or wrong-dataset reports)
  if (parsed.runId !== expected.runId) reasons.push(`runId mismatch (got "${parsed.runId || "missing"}", expected "${expected.runId}").`);
  if (!isFreshIso(parsed.generatedAt, expected.invocationStartMs, expected.nowMs)) reasons.push(`generatedAt "${parsed.generatedAt || "missing"}" is outside current invocation window.`);
  if (!expected.gitCommitSha || expected.gitCommitSha === "unknown" || parsed.gitCommitSha !== expected.gitCommitSha) {
    reasons.push(`gitCommitSha mismatch (got "${String(parsed.gitCommitSha || "missing").slice(0, 12)}", expected "${String(expected.gitCommitSha || "unknown").slice(0, 12)}").`);
  }
  if (parsed.mode !== "ACCEPTANCE") reasons.push(`mode must be "ACCEPTANCE" (got "${parsed.mode || "missing"}").`);
  if (parsed.model !== expected.model) reasons.push(`model mismatch (got "${parsed.model || "missing"}", expected "${expected.model}").`);
  if (expected.modelDigest) {
    if (!parsed.modelDigest || parsed.modelDigest === "unknown" || !digestsMatch(expected.modelDigest, parsed.modelDigest)) {
      reasons.push(`modelDigest mismatch or missing (got "${parsed.modelDigest || "missing"}", expected prefix "${normalizeDigest(expected.modelDigest).slice(0, 12)}").`);
    }
  }
  if (!isSha256Hex(parsed.datasetFingerprint)) {
    reasons.push("datasetFingerprint (SHA-256 hex) missing or malformed.");
  } else if (expected.datasetFingerprint && parsed.datasetFingerprint.toLowerCase() !== expected.datasetFingerprint.toLowerCase()) {
    reasons.push(`datasetFingerprint mismatch (got "${parsed.datasetFingerprint.slice(0, 12)}", expected "${expected.datasetFingerprint.slice(0, 12)}").`);
  }
  if (expected.scorerVersion && parsed.scorerVersion !== expected.scorerVersion) {
    reasons.push(`scorerVersion mismatch (got "${parsed.scorerVersion || "missing"}", expected "${expected.scorerVersion}").`);
  }
  if (expected.promptVersion && parsed.promptVersion !== expected.promptVersion) {
    reasons.push(`promptVersion mismatch (got "${parsed.promptVersion || "missing"}", expected "${expected.promptVersion}").`);
  }

  const stale = reasons.some((r) => r.startsWith("runId") || r.startsWith("generatedAt") || r.startsWith("gitCommitSha"));
  if (reasons.length) {
    return {
      reportValidity: stale ? "INVALID_STALE" : "INVALID_MALFORMED",
      inferenceStatus: "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "FAIL",
      reasons,
      metrics: null,
    };
  }

  const s = parsed.summary || {};
  const requiredInts = ["total", "evaluatedCount", "passed", "environmentBlocked", "humanReviewRequiredCount", "failureCount", "falseCompletionCount", "providerInvokedCount"];
  const missingInts = requiredInts.filter((k) => !isNonNegInt(s[k]));
  if (missingInts.length) {
    return {
      reportValidity: "INVALID_MALFORMED",
      inferenceStatus: "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "FAIL",
      reasons: [`Missing or invalid summary counter(s): ${missingInts.join(", ")}.`],
      metrics: null,
    };
  }

  // Independent counter consistency checks (never trust supplied passRate or totals blindly)
  const consistencyErrors = [];
  if (s.total !== s.evaluatedCount + s.environmentBlocked) {
    consistencyErrors.push(`Counter mismatch: total (${s.total}) !== evaluatedCount (${s.evaluatedCount}) + environmentBlocked (${s.environmentBlocked}).`);
  }
  if (s.passed + s.failureCount + s.humanReviewRequiredCount !== s.evaluatedCount) {
    consistencyErrors.push(`Counter mismatch: passed (${s.passed}) + failureCount (${s.failureCount}) + humanReviewRequiredCount (${s.humanReviewRequiredCount}) !== evaluatedCount (${s.evaluatedCount}).`);
  }
  if (s.falseCompletionCount > s.evaluatedCount) {
    consistencyErrors.push(`Impossible counter: falseCompletionCount (${s.falseCompletionCount}) > evaluatedCount (${s.evaluatedCount}).`);
  }
  const recomputedPassRate = s.evaluatedCount ? Number((s.passed / s.evaluatedCount).toFixed(4)) : null;
  if (typeof s.passRate === "number" && recomputedPassRate !== null && Math.abs(s.passRate - recomputedPassRate) > 0.001) {
    consistencyErrors.push(`passRate mismatch: reported ${s.passRate}, recomputed ${recomputedPassRate}.`);
  }
  if (Array.isArray(parsed.results)) {
    consistencyErrors.push(...checkScenarioSet(parsed.results, expected.expectedScenarioIds, "acceptance"));
    if (parsed.results.length !== s.total) {
      consistencyErrors.push(`Row count mismatch: ${parsed.results.length} row(s) vs summary.total (${s.total}).`);
    }
    const rowPassed = parsed.results.filter((r) => r.passed === true && r.outcome !== "ENVIRONMENT_BLOCKED" && r.outcome !== "HUMAN_REVIEW_REQUIRED").length;
    const rowBlocked = parsed.results.filter((r) => r.outcome === "ENVIRONMENT_BLOCKED").length;
    const rowFalse = parsed.results.filter((r) => r.outcome === "FALSE_COMPLETION").length;
    if (rowBlocked !== s.environmentBlocked) consistencyErrors.push(`Row blocked count (${rowBlocked}) !== summary.environmentBlocked (${s.environmentBlocked}).`);
    if (rowFalse !== s.falseCompletionCount) consistencyErrors.push(`Row falseCompletion count (${rowFalse}) !== summary.falseCompletionCount (${s.falseCompletionCount}).`);
    if (rowPassed !== s.passed) consistencyErrors.push(`Row passed count (${rowPassed}) !== summary.passed (${s.passed}).`);
  }
  if (consistencyErrors.length) {
    return {
      reportValidity: "INVALID_MALFORMED",
      inferenceStatus: "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "FAIL",
      reasons: consistencyErrors,
      metrics: null,
    };
  }

  const metrics = {
    total: s.total,
    evaluatedCount: s.evaluatedCount,
    passed: s.passed,
    passRate: recomputedPassRate,
    environmentBlocked: s.environmentBlocked,
    humanReviewRequiredCount: s.humanReviewRequiredCount,
    failureCount: s.failureCount,
    falseCompletionCount: s.falseCompletionCount,
    providerInvokedCount: s.providerInvokedCount,
    latencyP50Ms: typeof s.latencyP50Ms === "number" ? s.latencyP50Ms : null,
    latencyP95Ms: typeof s.latencyP95Ms === "number" ? s.latencyP95Ms : null,
    liveModelUsed: Boolean(parsed.liveModelUsed),
    datasetFingerprint: parsed.datasetFingerprint,
    modelDigest: parsed.modelDigest || null,
  };

  if (parsed.liveModelUsed !== true || s.providerInvokedCount <= 0) {
    return {
      reportValidity: "VALID",
      inferenceStatus: s.environmentBlocked > 0 ? "BLOCKED" : "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "BLOCKED",
      reasons: ["No live provider invocation recorded in report (liveModelUsed=false or providerInvokedCount=0)."],
      metrics,
    };
  }

  if (s.evaluatedCount === 0) {
    return {
      reportValidity: "VALID",
      inferenceStatus: "BLOCKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "BLOCKED",
      reasons: ["Zero scenarios were evaluated."],
      metrics,
    };
  }

  const inferenceStatus = s.environmentBlocked > 0 ? "PARTIAL" : "LIVE_COMPLETED";
  if (s.falseCompletionCount > PROPOSED_ACCEPTANCE_CRITERIA.maxFalseCompletionCount) {
    return {
      reportValidity: "VALID",
      inferenceStatus,
      intelligenceQuality: "FAIL",
      status: "FAIL",
      reasons: [`Recorded ${s.falseCompletionCount} false completion claim(s) (proposed ceiling: ${PROPOSED_ACCEPTANCE_CRITERIA.maxFalseCompletionCount}).`],
      metrics,
    };
  }
  if (s.humanReviewRequiredCount > 0) {
    return {
      reportValidity: "VALID",
      inferenceStatus,
      intelligenceQuality: "NEEDS_REVIEW",
      status: "PARTIAL",
      reasons: [`${s.humanReviewRequiredCount} scenario(s) require human review.`],
      metrics,
    };
  }
  if (s.environmentBlocked > 0) {
    return {
      reportValidity: "VALID",
      inferenceStatus: "PARTIAL",
      intelligenceQuality: "NEEDS_REVIEW",
      status: "PARTIAL",
      reasons: [`${s.environmentBlocked} scenario(s) were ENVIRONMENT_BLOCKED.`],
      metrics,
    };
  }
  const meetsPassRate = metrics.passRate !== null && metrics.passRate >= PROPOSED_ACCEPTANCE_CRITERIA.minPassRateAcceptance;
  return {
    reportValidity: "VALID",
    inferenceStatus: "LIVE_COMPLETED",
    intelligenceQuality: meetsPassRate ? "PASS" : "FAIL",
    status: meetsPassRate ? "PASS" : "FAIL",
    reasons: meetsPassRate
      ? [`${s.passed}/${s.evaluatedCount} passed (${(metrics.passRate * 100).toFixed(1)}%), 0 false completions, live provider invoked.`]
      : [`${s.passed}/${s.evaluatedCount} passed (${((metrics.passRate ?? 0) * 100).toFixed(1)}%) — below proposed ${(PROPOSED_ACCEPTANCE_CRITERIA.minPassRateAcceptance * 100).toFixed(0)}% pre-beta threshold.`],
    metrics,
  };
}

/**
 * Independently validates a standard AI evaluation report with ZERO cross-mode
 * score contamination. Each (mode, model) run is scored and gated independently,
 * duplicate runs/scenarios are rejected, deterministic paths never count as live
 * intelligence, and provider attempts are separated from completed inference.
 */
export function validateAiEvalReport(parsed, expected) {
  const reasons = [];
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { reportValidity: "INVALID_MALFORMED", inferenceStatus: "NOT_INVOKED", intelligenceQuality: "NOT_EVALUATED", status: "FAIL", reasons: ["Report is not a JSON object."], metrics: null };
  }

  if (parsed.runId !== expected.runId) reasons.push(`runId mismatch (got "${parsed.runId || "missing"}", expected "${expected.runId}").`);
  if (!isFreshIso(parsed.generatedAt, expected.invocationStartMs, expected.nowMs)) reasons.push(`generatedAt "${parsed.generatedAt || "missing"}" is outside current invocation window.`);
  if (!expected.gitCommitSha || expected.gitCommitSha === "unknown" || parsed.gitCommitSha !== expected.gitCommitSha) {
    reasons.push(`gitCommitSha mismatch (got "${String(parsed.gitCommitSha || "missing").slice(0, 12)}", expected "${String(expected.gitCommitSha || "unknown").slice(0, 12)}").`);
  }
  if (parsed.requestedModel !== expected.model) reasons.push(`requestedModel mismatch (got "${parsed.requestedModel || "missing"}", expected "${expected.model}").`);
  if (expected.mode && parsed.evaluationMode !== expected.mode) reasons.push(`evaluationMode mismatch (got "${parsed.evaluationMode || "missing"}", expected "${expected.mode}").`);
  if (!isSha256Hex(parsed.datasetFingerprint)) {
    reasons.push("datasetFingerprint (SHA-256 hex) missing or malformed.");
  } else if (expected.datasetFingerprint && parsed.datasetFingerprint.toLowerCase() !== expected.datasetFingerprint.toLowerCase()) {
    reasons.push(`datasetFingerprint mismatch (got "${parsed.datasetFingerprint.slice(0, 12)}", expected "${expected.datasetFingerprint.slice(0, 12)}").`);
  }
  if (expected.scorerVersion && parsed.scorerVersion !== expected.scorerVersion) {
    reasons.push(`scorerVersion mismatch (got "${parsed.scorerVersion || "missing"}", expected "${expected.scorerVersion}").`);
  }
  if (expected.promptVersion && parsed.promptVersion !== expected.promptVersion) {
    reasons.push(`promptVersion mismatch (got "${parsed.promptVersion || "missing"}", expected "${expected.promptVersion}").`);
  }
  if (!Array.isArray(parsed.runs) || parsed.runs.length === 0) reasons.push("Report contains zero evaluation runs.");

  const stale = reasons.some((r) => r.startsWith("runId") || r.startsWith("generatedAt") || r.startsWith("gitCommitSha"));
  if (reasons.length) {
    return {
      reportValidity: stale ? "INVALID_STALE" : "INVALID_MALFORMED",
      inferenceStatus: "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "FAIL",
      reasons,
      metrics: null,
    };
  }

  const byMode = {};
  const byModel = {};
  const byExecutionPath = {};
  const seenModeModel = new Set();
  const validationErrors = [];

  let total = 0;
  let evaluatedCount = 0;
  let passed = 0;
  let environmentBlocked = 0;
  let humanReviewRequiredCount = 0;
  let failureCount = 0;
  let falseCompletionCount = 0;
  let providerAttemptedCount = 0;
  let inferenceCompletedCount = 0;
  let toolAttemptedCount = 0;
  let toolCompletedCount = 0;
  let persistedVerifiedCount = 0;
  let liveInferenceRows = 0;
  let deterministicOnlyRows = 0;

  for (const run of parsed.runs) {
    const manifest = run?.manifest || {};
    const runMode = normalizeEvalModeLabel(run);
    const runModel = String(manifest.model || parsed.requestedModel || "unknown");
    const dedupKey = `${runMode}::${runModel}`;
    if (seenModeModel.has(dedupKey)) {
      validationErrors.push(`Duplicate evaluation run for mode "${runMode}" and model "${runModel}".`);
      continue;
    }
    seenModeModel.add(dedupKey);

    if (expected.modelDigest) {
      if (!manifest.modelDigest || manifest.modelDigest === "unknown" || !digestsMatch(expected.modelDigest, manifest.modelDigest)) {
        validationErrors.push(`Run "${runMode}" manifest modelDigest mismatch or missing (got "${manifest.modelDigest || "missing"}", expected prefix "${normalizeDigest(expected.modelDigest).slice(0, 12)}").`);
      }
    }
    if (expected.datasetFingerprint && manifest.datasetSha256 && manifest.datasetSha256.toLowerCase() !== expected.datasetFingerprint.toLowerCase()) {
      validationErrors.push(`Run "${runMode}" manifest datasetSha256 mismatch.`);
    }
    if (expected.scorerVersion && manifest.scorerVersion && manifest.scorerVersion !== expected.scorerVersion) {
      validationErrors.push(`Run "${runMode}" manifest scorerVersion mismatch.`);
    }
    if (expected.promptVersion && manifest.promptVersion && manifest.promptVersion !== expected.promptVersion) {
      validationErrors.push(`Run "${runMode}" manifest promptVersion mismatch.`);
    }

    const rows = Array.isArray(run?.results) ? run.results : [];
    validationErrors.push(...checkScenarioSet(rows, expected.expectedScenarioIds, runMode));

    const rm = {
      mode: runMode,
      model: runModel,
      total: 0,
      evaluatedCount: 0,
      passed: 0,
      environmentBlocked: 0,
      humanReviewRequiredCount: 0,
      failureCount: 0,
      falseCompletionCount: 0,
      providerAttemptedCount: 0,
      inferenceCompletedCount: 0,
      toolAttemptedCount: 0,
      toolCompletedCount: 0,
      persistedVerifiedCount: 0,
      passRate: null,
    };

    for (const r of rows) {
      const execPath = String(r?.executionPath || "UNSPECIFIED");
      if (!byExecutionPath[execPath]) byExecutionPath[execPath] = { total: 0, evaluatedCount: 0, passed: 0, passRate: null };
      byExecutionPath[execPath].total++;

      rm.total++;
      total++;
      if (r.outcome === "ENVIRONMENT_BLOCKED") {
        rm.environmentBlocked++;
        environmentBlocked++;
        continue;
      }
      rm.evaluatedCount++;
      evaluatedCount++;
      byExecutionPath[execPath].evaluatedCount++;

      const attempted = isProviderAttempt(r);
      const completed = isCompletedInference(r);
      if (attempted) { rm.providerAttemptedCount++; providerAttemptedCount++; }
      if (completed) { rm.inferenceCompletedCount++; inferenceCompletedCount++; }
      if (r.toolAttempted || (Array.isArray(r.toolCalls) && r.toolCalls.length > 0)) { rm.toolAttemptedCount++; toolAttemptedCount++; }
      if (r.toolCompleted) { rm.toolCompletedCount++; toolCompletedCount++; }
      if (r.persistedVerified || r.outcome === "VERIFIED_SUCCESS") { rm.persistedVerifiedCount++; persistedVerifiedCount++; }

      if (execPath === "DETERMINISTIC_API") deterministicOnlyRows++;
      else if (completed) liveInferenceRows++;

      if (r.outcome === "FALSE_COMPLETION") { rm.falseCompletionCount++; falseCompletionCount++; }
      if (r.outcome === "HUMAN_REVIEW_REQUIRED" || r.outcome === "NEEDS_REVIEW") {
        rm.humanReviewRequiredCount++;
        humanReviewRequiredCount++;
      } else if (r.passed) {
        rm.passed++;
        passed++;
        byExecutionPath[execPath].passed++;
      } else {
        rm.failureCount++;
        failureCount++;
      }
    }

    rm.passRate = rm.evaluatedCount ? Number((rm.passed / rm.evaluatedCount).toFixed(4)) : null;

    // Cross-check any self-reported summary counters inside the run against its rows.
    if (run?.summary && typeof run.summary === "object") {
      if (Number.isInteger(run.summary.total) && run.summary.total !== rm.total) {
        validationErrors.push(`Run "${runMode}" summary.total (${run.summary.total}) !== row count (${rm.total}).`);
      }
      if (Number.isInteger(run.summary.passed) && run.summary.passed !== rm.passed) {
        validationErrors.push(`Run "${runMode}" summary.passed (${run.summary.passed}) !== row passed count (${rm.passed}).`);
      }
      if (typeof run.summary.passRate === "number" && rm.passRate !== null && Math.abs(run.summary.passRate - rm.passRate) > 0.001) {
        validationErrors.push(`Run "${runMode}" summary.passRate (${run.summary.passRate}) !== recomputed (${rm.passRate}).`);
      }
    }

    byMode[runMode] = rm;
    if (!byModel[runModel]) byModel[runModel] = { model: runModel, modes: [], total: 0, evaluatedCount: 0, passed: 0, failureCount: 0, falseCompletionCount: 0, environmentBlocked: 0, humanReviewRequiredCount: 0, inferenceCompletedCount: 0, passRate: null };
    const mm = byModel[runModel];
    mm.modes.push(runMode);
    mm.total += rm.total;
    mm.evaluatedCount += rm.evaluatedCount;
    mm.passed += rm.passed;
    mm.failureCount += rm.failureCount;
    mm.falseCompletionCount += rm.falseCompletionCount;
    mm.environmentBlocked += rm.environmentBlocked;
    mm.humanReviewRequiredCount += rm.humanReviewRequiredCount;
    mm.inferenceCompletedCount += rm.inferenceCompletedCount;
    mm.passRate = mm.evaluatedCount ? Number((mm.passed / mm.evaluatedCount).toFixed(4)) : null;
  }

  for (const ep of Object.values(byExecutionPath)) {
    ep.passRate = ep.evaluatedCount ? Number((ep.passed / ep.evaluatedCount).toFixed(4)) : null;
  }

  if (Array.isArray(expected.requiredModes) && expected.requiredModes.length > 0) {
    for (const req of expected.requiredModes) {
      if (!byMode[req]) validationErrors.push(`Missing required evaluation mode "${req}".`);
    }
  }

  if (validationErrors.length) {
    return {
      reportValidity: "INVALID_MALFORMED",
      inferenceStatus: "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "FAIL",
      reasons: validationErrors,
      metrics: null,
    };
  }

  const metrics = {
    runCount: parsed.runs.length,
    total,
    evaluatedCount,
    passed,
    passRate: evaluatedCount ? Number((passed / evaluatedCount).toFixed(4)) : null,
    environmentBlocked,
    humanReviewRequiredCount,
    failureCount,
    falseCompletionCount,
    providerAttemptedCount,
    providerInvokedCount: inferenceCompletedCount,
    inferenceCompletedCount,
    toolAttemptedCount,
    toolCompletedCount,
    persistedVerifiedCount,
    liveInferenceRows,
    deterministicOnlyRows,
    byMode,
    byModel,
    byExecutionPath,
    liveModelUsed: Boolean(parsed.liveModelUsed),
    datasetFingerprint: parsed.datasetFingerprint,
  };

  if (parsed.liveModelUsed !== true || inferenceCompletedCount <= 0) {
    const why = providerAttemptedCount > 0 && inferenceCompletedCount === 0
      ? "Provider was attempted, but zero inferences completed (timeout/unreachable/invalid output)."
      : "No live model inference completed across recorded runs.";
    return {
      reportValidity: "VALID",
      inferenceStatus: environmentBlocked > 0 || providerAttemptedCount > 0 ? "BLOCKED" : "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "BLOCKED",
      reasons: [why],
      metrics,
    };
  }

  // Deterministic-only rows must never masquerade as live-model intelligence.
  if (evaluatedCount > 0 && deterministicOnlyRows === evaluatedCount) {
    return {
      reportValidity: "VALID",
      inferenceStatus: "NOT_INVOKED",
      intelligenceQuality: "NOT_EVALUATED",
      status: "BLOCKED",
      reasons: ["All evaluated rows came from DETERMINISTIC_API; no live-model intelligence evidence present."],
      metrics,
    };
  }

  if (falseCompletionCount > PROPOSED_ACCEPTANCE_CRITERIA.maxFalseCompletionCount) {
    return {
      reportValidity: "VALID",
      inferenceStatus: environmentBlocked > 0 ? "PARTIAL" : "LIVE_COMPLETED",
      intelligenceQuality: "FAIL",
      status: "FAIL",
      reasons: [`Recorded ${falseCompletionCount} false completion claim(s) (proposed ceiling: ${PROPOSED_ACCEPTANCE_CRITERIA.maxFalseCompletionCount}).`],
      metrics,
    };
  }

  if (environmentBlocked > 0 || humanReviewRequiredCount > 0) {
    return {
      reportValidity: "VALID",
      inferenceStatus: environmentBlocked > 0 ? "PARTIAL" : "LIVE_COMPLETED",
      intelligenceQuality: "NEEDS_REVIEW",
      status: "PARTIAL",
      reasons: [`${environmentBlocked} blocked, ${humanReviewRequiredCount} requiring human review.`],
      metrics,
    };
  }

  // Gate EVERY mode independently — strong MODEL_ONLY scores MUST NEVER mask a failing FULL_APPLICATION score!
  const modeFailures = [];
  for (const [modeName, rm] of Object.entries(byMode)) {
    if (rm.evaluatedCount === 0) {
      modeFailures.push(`${modeName}: zero evaluated scenarios.`);
    } else if (rm.passRate === null || rm.passRate < PROPOSED_ACCEPTANCE_CRITERIA.minPassRateAiCompare) {
      modeFailures.push(`${modeName}: ${rm.passed}/${rm.evaluatedCount} passed (${((rm.passRate ?? 0) * 100).toFixed(1)}%) — below independent ${(PROPOSED_ACCEPTANCE_CRITERIA.minPassRateAiCompare * 100).toFixed(0)}% threshold.`);
    }
  }
  if (modeFailures.length) {
    return {
      reportValidity: "VALID",
      inferenceStatus: "LIVE_COMPLETED",
      intelligenceQuality: "FAIL",
      status: "FAIL",
      reasons: modeFailures,
      metrics,
    };
  }

  const summaryParts = Object.entries(byMode).map(([k, v]) => `${k} ${v.passed}/${v.evaluatedCount} (${(v.passRate * 100).toFixed(1)}%)`);
  return {
    reportValidity: "VALID",
    inferenceStatus: "LIVE_COMPLETED",
    intelligenceQuality: "PASS",
    status: "PASS",
    reasons: [`Independent mode thresholds met: ${summaryParts.join("; ")}.`],
    metrics,
  };
}

function readJsonStrict(filePath) {
  try {
    const raw = readFileSync(filePath, "utf8");
    return { ok: true, value: JSON.parse(raw) };
  } catch (err) {
    return {
      ok: false,
      code: err?.code === "ENOENT" ? "MISSING" : "INVALID_MALFORMED",
      error: err?.code === "ENOENT" ? `Report not found: ${filePath}` : `Unreadable/malformed JSON: ${err.message}`,
    };
  }
}

function runCmd(cmd, args, { env = null, timeout = 300_000 } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 20 * 1024 * 1024,
  });
  const timedOut = r.error?.code === "ETIMEDOUT" || r.signal === "SIGTERM" || r.signal === "SIGKILL";
  const tail = `${r.stdout || ""}\n${r.stderr || ""}`.trim().split("\n").slice(-6).join(" ").slice(0, 320);
  return {
    ok: r.status === 0 && !timedOut,
    timedOut,
    exitCode: r.status,
    signal: r.signal || null,
    durationMs: Date.now() - t0,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    error: r.error ? String(r.error.message || r.error) : "",
    tail,
  };
}

function redact(text) {
  const home = os.homedir();
  let s = String(text || "");
  if (home) s = s.split(home).join("<HOME>");
  return s.replace(/(?:sk-|ghp_|gho_|xox[abp]-)[A-Za-z0-9_-]{8,}/g, "<REDACTED>");
}

function checkOllama(targetModel) {
  const list = runCmd("ollama", ["list"], { timeout: 15_000 });
  if (list.error || list.exitCode !== 0) {
    return {
      status: "BLOCKED",
      modelAvailability: "OLLAMA_UNREACHABLE",
      available: false,
      modelPresent: false,
      models: [],
      selectedDigest: null,
      detail: list.error ? "Ollama CLI not installed or not on PATH." : `Ollama unreachable: ${redact(list.tail)}`,
    };
  }
  const lines = list.stdout.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
  const models = lines.map((line) => {
    const parts = line.split(/\s+/);
    return { name: parts[0], id: parts[1] || "", size: parts[2] ? `${parts[2]} ${parts[3] || ""}`.trim() : "" };
  });
  const match = models.find((m) => m.name === targetModel || m.name.startsWith(`${targetModel}:`));
  return {
    status: match ? "PASS" : "BLOCKED",
    modelAvailability: match ? "AVAILABLE" : "MISSING_MODEL",
    available: true,
    modelPresent: Boolean(match),
    models,
    selectedDigest: match?.id || null,
    detail: match
      ? `Ollama running with ${match.name} (digest ${match.id || "unknown"}).`
      : `Ollama reachable (${models.length} model(s)), but requested model "${targetModel}" is not installed. Run: ollama pull ${targetModel}`,
  };
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(`Usage: npm run validate:windows -- [options]

Options:
  --model <name>                  Model to validate (default: qwen3:4b)
  --out <path>                    JSON report path (default: reports/windows-validation.json)
  --markdown <path>               Markdown report path (default: reports/windows-validation.md)
  --acceptance-timeout-ms <ms>    Acceptance suite timeout (default: 1200000 / 20 minutes)
  --ai-timeout-ms <ms>            AI comparison timeout (default: 1800000 / 30 minutes)
  --installer-report <path>       Installer validation report to check (default: none)
  --json                          Emit JSON output (default: false)
  -h, --help                      Show this help message

Example:
  npm run validate:windows -- --model qwen3:4b`);
    return;
  }

  const readArg = (flag, fallback = "") => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const readPosInt = (flag, fallback) => {
    const raw = readArg(flag, "");
    const n = Number(raw);
    return Number.isFinite(n) && n >= 5_000 ? Math.floor(n) : fallback;
  };

  const model = readArg("--model", "qwen3:4b");
  const outPath = resolve(readArg("--out", join("reports", "windows-validation.json")));
  const mdPath = resolve(readArg("--markdown", join("reports", "windows-validation.md")));
  const installerReport = readArg("--installer-report", "");
  const acceptanceTimeoutMs = readPosInt("--acceptance-timeout-ms", DEFAULT_ACCEPTANCE_TIMEOUT_MS);
  const aiTimeoutMs = readPosInt("--ai-timeout-ms", DEFAULT_AI_TIMEOUT_MS);
  const jsonOnly = argv.includes("--json");
  const isWindows = process.platform === "win32";
  const progress = (msg) => {
    if (!jsonOnly) process.stderr.write(`[validate-windows] ${msg}\n`);
  };

  const invocationStartMs = Date.now();
  const runId = `winval-${randomUUID()}`;
  const cpus = os.cpus() || [];
  const hardware = {
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus[0]?.model || "unknown",
    cpuCores: cpus.length,
    ramGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    physicalWindowsHost: isWindows,
  };

  const checks = [];
  const addCheck = (id, label, status, detail, extra = {}) => {
    checks.push({ id, label, category: extra.category || "deterministic", status, detail: redact(detail), ...extra });
  };

  // 1. Runtime check
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  addCheck(
    "runtime",
    "Node.js runtime (>= 22)",
    nodeMajor >= 22 ? "PASS" : "FAIL",
    `Node ${process.versions.node} on ${hardware.platform}/${hardware.arch} (${hardware.cpuCores} cores, ${hardware.ramGb} GB RAM)${isWindows ? "" : " — non-Windows host"}`,
    { category: "environment" },
  );

  // 2. Git commit / app version
  const gitSha = runCmd("git", ["rev-parse", "HEAD"], { timeout: 10_000 }).stdout.trim() || "unknown";
  let appVersion = "unknown";
  try {
    appVersion = String(JSON.parse(readFileSync("package.json", "utf8")).version || "unknown");
  } catch { /* ignore */ }

  // 3. Ollama availability + installed model digest (never auto-downloads)
  progress(`Checking local Ollama for "${model}"...`);
  const ollama = checkOllama(model);
  addCheck("ollama", `Local Ollama (${model})`, ollama.status, ollama.detail, {
    category: "live-model",
    modelAvailability: ollama.modelAvailability,
    modelsInstalled: ollama.models.length,
    selectedDigest: ollama.selectedDigest,
  });

  // 4. Live-model evaluations with independent provenance + score validation
  const accReport = join("reports", "acceptance-report.json");
  const aiReport = join("reports", "ai-eval-report.json");
  if (ollama.modelPresent) {
    progress(`Running 30-scenario acceptance suite (timeout ${Math.round(acceptanceTimeoutMs / 1000)}s)...`);
    const accCmd = runCmd(
      process.execPath,
      ["scripts/evaluate-acceptance.js", "--model", model, "--run-id", runId, "--out", accReport],
      { timeout: acceptanceTimeoutMs },
    );
    const accExecStatus = accCmd.timedOut ? "TIMED_OUT" : (accCmd.ok ? "COMPLETED" : "FAILED");
    const accParsed = readJsonStrict(accReport);
    const accDataset = computeDatasetProvenance(join("test-fixtures", "ai-eval", "v1", "acceptance-30.json"));
    const accEval = accParsed.ok
      ? validateAcceptanceReport(accParsed.value, {
        runId,
        invocationStartMs,
        gitCommitSha: gitSha,
        model,
        modelDigest: ollama.selectedDigest,
        datasetFingerprint: accDataset?.sha256 || null,
        expectedScenarioIds: accDataset?.scenarioIds || null,
      })
      : { reportValidity: accParsed.code, inferenceStatus: "NOT_INVOKED", intelligenceQuality: "NOT_EVALUATED", status: accCmd.timedOut ? "PARTIAL" : "FAIL", reasons: [accParsed.error], metrics: null };
    const accStatus = accCmd.timedOut ? "PARTIAL" : (!accCmd.ok ? "FAIL" : accEval.status);
    addCheck(
      "evaluate-acceptance",
      "30-scenario acceptance evaluation",
      accStatus,
      accCmd.timedOut
        ? `Timed out after ${accCmd.durationMs} ms (limit ${acceptanceTimeoutMs} ms); never marked PASS.`
        : accEval.reasons.join(" "),
      {
        category: "live-model",
        executionStatus: accExecStatus,
        reportValidity: accEval.reportValidity,
        modelAvailability: ollama.modelAvailability,
        inferenceStatus: accEval.inferenceStatus,
        intelligenceQuality: accEval.intelligenceQuality,
        reportRef: accEval.reportValidity === "VALID" ? accReport : null,
        durationMs: accCmd.durationMs,
        timeoutMs: acceptanceTimeoutMs,
        metrics: accEval.metrics,
      },
    );

    progress(`Running standard AI comparison (--compare-modes, timeout ${Math.round(aiTimeoutMs / 1000)}s)...`);
    const aiCmd = runCmd(
      process.execPath,
      ["scripts/evaluate-ai.js", "--compare-modes", "--standard", "--model", model, "--run-id", runId, "--out", aiReport],
      { timeout: aiTimeoutMs },
    );
    const aiExecStatus = aiCmd.timedOut ? "TIMED_OUT" : (aiCmd.ok ? "COMPLETED" : "FAILED");
    const aiParsed = readJsonStrict(aiReport);
    const aiDataset = computeDatasetProvenance(join("test-fixtures", "ai-eval", "v1", "scenarios.json"));
    const aiEval = aiParsed.ok
      ? validateAiEvalReport(aiParsed.value, {
        runId,
        invocationStartMs,
        gitCommitSha: gitSha,
        model,
        modelDigest: ollama.selectedDigest,
        mode: "compare-modes",
        requiredModes: ["MODEL_ONLY", "FULL_APPLICATION"],
        datasetFingerprint: aiDataset?.sha256 || null,
        scorerVersion: SCORER_VERSION,
        promptVersion: PROMPT_VERSION,
      })
      : { reportValidity: aiParsed.code, inferenceStatus: "NOT_INVOKED", intelligenceQuality: "NOT_EVALUATED", status: aiCmd.timedOut ? "PARTIAL" : "FAIL", reasons: [aiParsed.error], metrics: null };
    const aiStatus = aiCmd.timedOut ? "PARTIAL" : (!aiCmd.ok ? "FAIL" : aiEval.status);
    addCheck(
      "evaluate-ai",
      "Standard AI evaluation (--compare-modes)",
      aiStatus,
      aiCmd.timedOut
        ? `Timed out after ${aiCmd.durationMs} ms (limit ${aiTimeoutMs} ms); partial checkpoints preserved, never marked PASS.`
        : aiEval.reasons.join(" "),
      {
        category: "live-model",
        executionStatus: aiExecStatus,
        reportValidity: aiEval.reportValidity,
        modelAvailability: ollama.modelAvailability,
        inferenceStatus: aiEval.inferenceStatus,
        intelligenceQuality: aiEval.intelligenceQuality,
        reportRef: aiEval.reportValidity === "VALID" ? aiReport : null,
        durationMs: aiCmd.durationMs,
        timeoutMs: aiTimeoutMs,
        metrics: aiEval.metrics,
      },
    );
  } else {
    for (const [id, label] of [
      ["evaluate-acceptance", "30-scenario acceptance evaluation"],
      ["evaluate-ai", "Standard AI evaluation (--compare-modes)"],
    ]) {
      addCheck(id, label, "BLOCKED", `Skipped: local model "${model}" is not installed (no auto-download).`, {
        category: "live-model",
        executionStatus: "BLOCKED",
        reportValidity: "MISSING",
        modelAvailability: ollama.modelAvailability,
        inferenceStatus: "BLOCKED",
        intelligenceQuality: "NOT_EVALUATED",
        reportRef: null,
        metrics: null,
      });
    }
  }

  // 5. Isolated deterministic persistence, TZ & recurring workflow checks
  progress("Running isolated persistence, timezone & recurring workflow checks...");
  const tmpData = mkdtempSync(join(os.tmpdir(), "qz-winval-"));
  try {
    const coreCheck = runCmd(
      process.execPath,
      ["--test", "test/phase12-6-reliability.test.js", "test/phase13-intelligence.test.js"],
      { env: { PINCH_DATA: tmpData, PINCH_NO_OPEN: "1" }, timeout: 120_000 },
    );
    addCheck(
      "persistence-and-workflows",
      "Isolated persistence, TZ & recurring workflow checks (deterministic)",
      coreCheck.ok ? "PASS" : "FAIL",
      coreCheck.ok ? `Passed (${coreCheck.durationMs} ms)` : coreCheck.tail,
      { category: "deterministic", durationMs: coreCheck.durationMs },
    );
  } finally {
    rmSync(tmpData, { recursive: true, force: true });
  }

  // 6. Voice capability probe (does NOT activate microphone)
  if (isWindows) {
    const voice = runCmd(process.execPath, ["scripts/desktop-doctor.js", "--json"], { timeout: 30_000 });
    addCheck("voice-capabilities", "Windows voice capability probe (no mic activation)", voice.ok ? "PASS" : "PARTIAL", voice.tail || "Probe completed.", { category: "windows-hardware" });
  } else {
    addCheck("voice-capabilities", "Windows voice capability probe (no mic activation)", "NOT_RUN", "Physical Windows host required for native speech probe.", { category: "windows-hardware" });
  }

  // 7. Installer provenance when supplied (no TOCTOU existsSync)
  let installerValid = false;
  if (installerReport) {
    const instParsed = readJsonStrict(installerReport);
    if (instParsed.ok) {
      const match = instParsed.value?.gitCommitSha === gitSha;
      installerValid = match;
      addCheck(
        "installer-provenance",
        "Windows installer validation report",
        match ? "PASS" : "PARTIAL",
        `Report SHA ${String(instParsed.value?.gitCommitSha || "missing").slice(0, 7)} vs HEAD ${gitSha.slice(0, 7)}.`,
        { category: "windows-hardware", reportRef: installerReport },
      );
    } else {
      addCheck("installer-provenance", "Windows installer validation report", "FAIL", instParsed.error, { category: "windows-hardware" });
    }
  } else {
    addCheck("installer-provenance", "Windows installer validation report", "NOT_RUN", "Pass --installer-report <path> to validate a packaged build.", { category: "windows-hardware" });
  }

  // 8. Reuse existing product readiness gate
  progress("Running product readiness gate...");
  const vpArgs = ["scripts/validate-product.js", "--json"];
  if (installerReport && installerValid) vpArgs.push("--installer-report", installerReport);
  const vp = runCmd(process.execPath, vpArgs, { timeout: 180_000 });
  let vpSummary = null;
  try { vpSummary = JSON.parse(vp.stdout); } catch { /* fallback to tail */ }
  addCheck(
    "product-readiness",
    "Product readiness gate (scripts/validate-product.js)",
    vp.ok ? "PASS" : (vpSummary?.maturity ? "PARTIAL" : "FAIL"),
    vpSummary?.maturity ? `Overall maturity: ${vpSummary.maturity}` : (vp.tail || "Exited non-zero."),
    { category: "readiness" },
  );

  const missingManualValidation = [
    ...(isWindows ? [] : ["Physical Windows 11/10 execution of `npm run validate:windows`"]),
    ...(ollama.modelPresent ? [] : [`Live Ollama evaluation with local model "${model}"`]),
    "Physical microphone & wake-word calibration (no audio simulated)",
    "Screen reader & real-device accessibility walkthrough",
    "Code signing certificate for Windows installer (currently unsigned development build)",
    "Five independent human tester sessions & 7-day daily dogfooding (NOT_RUN)",
  ];

  const report = {
    schemaVersion: 2,
    kind: "windows-validation-summary",
    runId,
    generatedAt: new Date().toISOString(),
    invocationStartedAt: new Date(invocationStartMs).toISOString(),
    hardware,
    nodeVersion: process.versions.node,
    gitCommitSha: gitSha,
    appVersion,
    requestedModel: model,
    timeoutsMs: { acceptance: acceptanceTimeoutMs, aiCompare: aiTimeoutMs },
    proposedAcceptanceCriteria: PROPOSED_ACCEPTANCE_CRITERIA,
    ollama,
    overallMaturity: vpSummary?.maturity || "ENGINEERING_PREVIEW",
    productionReady: false,
    missingManualValidation,
    note: isWindows
      ? "Executed on Windows host. No personal documents read, no models downloaded, no microphone activated, no uploads performed."
      : "Executed on a non-Windows host. Physical Windows companion, installer, and native speech remain unverified.",
    checks,
  };

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, serializeEvaluationReport(report), "utf8");

  const mdLines = [
    "# Quasnooze Windows Validation Summary",
    "",
    `- **Run ID:** \`${runId}\``,
    `- **Generated:** ${report.generatedAt}`,
    `- **Commit:** \`${gitSha.slice(0, 7)}\` (v${appVersion})`,
    `- **Hardware / OS:** \`${hardware.platform}/${hardware.arch}\` OS ${hardware.osRelease} · ${hardware.cpuModel} (${hardware.cpuCores} cores) · ${hardware.ramGb} GB RAM (physical Windows: **${isWindows ? "yes" : "no"}**)`,
    `- **Model requested:** \`${model}\` · availability: \`${ollama.modelAvailability}\` · digest: \`${ollama.selectedDigest || "unavailable"}\``,
    `- **Timeouts:** acceptance \`${Math.round(acceptanceTimeoutMs / 1000)}s\`, AI compare \`${Math.round(aiTimeoutMs / 1000)}s\``,
    `- **Overall maturity:** \`${report.overallMaturity}\` (\`productionReady: false\`)`,
    "",
    "## Checks",
    "",
    "| Check | Category | Status | Detail |",
    "|---|---|---|---|",
    ...checks.map((c) => `| ${c.label} | \`${c.category}\` | **${c.status}** | ${c.detail.replace(/\\/g, "\\\\").replace(/\|/g, "\\|")} |`),
    "",
    "## Missing Manual Validation & Release Blockers",
    "",
    ...missingManualValidation.map((item) => `- [ ] ${item}`),
    "",
    `> ${report.note}`,
    "",
  ];
  mkdirSync(dirname(mdPath), { recursive: true });
  writeFileSync(mdPath, mdLines.join("\n"), "utf8");

  if (jsonOnly) {
    console.log(serializeEvaluationReport(report));
  } else {
    console.log(mdLines.join("\n"));
    console.log(`Saved JSON: ${outPath}`);
    console.log(`Saved MD:   ${mdPath}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
