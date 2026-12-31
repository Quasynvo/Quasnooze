/**
 * The voice scenario simulation harness is itself under test: it must pass
 * on the shipped pipeline, and --self-check must prove the checker fails
 * when an expectation is corrupted (a harness that cannot fail proves
 * nothing). Persona transforms are recogniser-shaped variants of the same
 * scenarios, so a mixed outcome is reported as flaky, never averaged away.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateVoiceScenarios, selfCheck, SCENARIOS, SCENARIO_CONTRACT,
} from "../scripts/evaluate-voice-scenarios.js";

test("every shipped scenario passes under every persona", () => {
  const report = evaluateVoiceScenarios();
  assert.equal(report.verdict.pass, true, report.verdict.failures.join("; "));
  assert.ok(report.overallRate >= SCENARIO_CONTRACT.minOverallRate);
  for (const row of report.rows) {
    assert.equal(row.rate, 1, `${row.id} flaky/failing: ${row.failures.join("; ")}`);
  }
  assert.deepEqual(report.flakyScenarios, []);
});

test("the checker catches a corrupted expectation (self-check)", () => {
  const check = selfCheck();
  assert.equal(check.ok, true, "a wrong intent expectation must fail the verdict");
  assert.ok(check.corruptedScenarioRate < 1);
});

test("the scenario set covers wake, refusal, block and fall-through shapes", () => {
  const ids = SCENARIOS.map((s) => s.id);
  for (const required of [
    "wake-plus-time", "bare-phrase-opens-listen", "stray-speech-no-phrase",
    "annotations-only-is-silence", "destructive-refuses-fast-path",
    "blocked-gate-stays-shut",
  ]) {
    assert.ok(ids.includes(required), `missing scenario ${required}`);
  }
});
