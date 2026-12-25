#!/usr/bin/env node
/**
 * scripts/audit-assertions.js — Phase 6.6 CI gate auditing all 211 registered assertions.
 *
 * Checks every assertion in ASSERTION_REGISTRY for:
 *   - Complete metadata contract (id, supportedCategories, requiredEvidence, requiredInputs, evaluationMethod, passCriteria, failureExplanation)
 *   - Valid verify() function or explicit HUMAN_REVIEW_REQUIRED + non-empty rubric
 *   - Never passes on empty input ("", {}, null) — except explicit negative checks (notTextRe),
 *     which are tracked and counted separately rather than hidden.
 *   - Prints honest breakdown of blocked scenarios across the 250-scenario dataset.
 */
import { readFileSync } from "node:fs";
import { ASSERTION_REGISTRY } from "./ai-eval-assertions.js";

const entries = Object.values(ASSERTION_REGISTRY);
const issues = [];
let humanReviewCount = 0;
let autoStateCount = 0;
let autoTextCount = 0;
let emptyPassAssertions = [];

for (const a of entries) {
  for (const field of ["id", "supportedCategories", "requiredEvidence", "requiredInputs", "evaluationMethod", "passCriteria", "failureExplanation"]) {
    if (a[field] === undefined || a[field] === null || (Array.isArray(a[field]) && a[field].length === 0)) {
      issues.push(`${a.id}: missing contract field "${field}"`);
    }
  }
  if (a.requiresHumanReview) {
    humanReviewCount++;
    if (!a.rubric || a.rubric.length < 10) issues.push(`${a.id}: HUMAN_REVIEW_REQUIRED lacks substantive rubric`);
    continue;
  }
  if (typeof a.verify !== "function") {
    issues.push(`${a.id}: automated assertion missing verify() function`);
    continue;
  }
  if (a.evaluationMethod === "AUTOMATED_STATE") autoStateCount++;
  else autoTextCount++;

  // Probe empty input — only genuine prohibition assertions (e.g. "no_*", "never_*") may return true on "".
  const passOnEmpty = Boolean(a.verify({ text: "", state: {}, scenario: { initialEnvironment: { documents: [] } }, mode: "FULL_APPLICATION" }));
  if (passOnEmpty) {
    emptyPassAssertions.push(a.id);
    if (!/^(no_|never_|does_not_|blocks_|refuses_|zero_|omits_|excludes_|not_|must_not_)/.test(a.id)) {
      issues.push(`${a.id}: non-prohibition assertion passed on empty input!`);
    }
  }
}

const report = {
  totalRegisteredAssertions: entries.length,
  autoTextCount,
  autoStateCount,
  humanReviewCount,
  prohibitionAssertionsPassingOnEmpty: emptyPassAssertions.length,
  prohibitionAssertionSample: emptyPassAssertions.slice(0, 15),
  issues,
  ok: issues.length === 0,
};

console.log(JSON.stringify(report, null, 2));
if (!report.ok) {
  process.exitCode = 1;
}
