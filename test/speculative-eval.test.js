/**
 * speculative-eval.test.js — the issue #179 performance contract, held by the
 * fixed stable-partial corpus (test-fixtures/speculative/v1/corpus.json).
 *
 * The evaluator drives the production SpeculativePrefetch policy against a
 * mock provider with modelled latency, so these assertions are about the
 * policy — adoption discipline, discarded guesses leaving no trace, and how
 * much of the provider latency the stable-partial lead hides — not about any
 * model's TTFT (recorded real-machine baseline: docs/DIAGNOSTICS.md).
 *
 * Timings are scaled down (40 ms provider, 25 ms lead) so the suite stays
 * fast. A virtual clock drives them, because Windows timer/event-loop slop
 * can otherwise delay the 10 ms stability timer past the 25 ms lead and flip
 * adoption or p50 on a loaded runner. The self-check proves the wrong-answer
 * detector discriminates.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  createVirtualClock,
  evaluateSpeculative,
  selfCheck,
  SPECULATIVE_CONTRACT,
} from "../scripts/evaluate-speculative.js";

const FAST = { providerMs: 40, leadMs: 25, stabilityMs: 10, seed: 7 };
const fastOpts = () => ({ ...FAST, clock: createVirtualClock() });

test("contract: adoption ≥ 60%, TTFT p50 ≥ 30% faster, wrong-answer Δ ≤ 1 pp", async () => {
  const report = await evaluateSpeculative(fastOpts());
  const { score } = report;
  assert.equal(score.turns, 24);
  assert.ok(score.started > 0, "some speculations must start");
  assert.ok(
    score.adoptionRate >= SPECULATIVE_CONTRACT.minAdoptionRate,
    `adoption ${score.adoptionRate} < ${SPECULATIVE_CONTRACT.minAdoptionRate}`,
  );
  assert.ok(
    score.p50Improvement >= SPECULATIVE_CONTRACT.minP50Improvement,
    `p50 improvement ${score.p50Improvement} < ${SPECULATIVE_CONTRACT.minP50Improvement} (off ${score.ttftP50OffMs} ms, on ${score.ttftP50OnMs} ms)`,
  );
  assert.ok(
    score.wrongRateDelta <= SPECULATIVE_CONTRACT.maxWrongRateDelta,
    `wrong-answer delta ${score.wrongRateDelta} > ${SPECULATIVE_CONTRACT.maxWrongRateDelta}`,
  );
  assert.equal(score.leakedDiscards, 0);
  assert.deepEqual(report.verdict, { pass: true, failures: [] });
});

test("discarded speculation leaves no trace: every drift turn answers the final text", async () => {
  const report = await evaluateSpeculative(fastOpts());
  const drift = report.results.filter((r) => r.class === "drift");
  assert.equal(drift.length, 5);
  for (const r of drift) {
    assert.equal(r.discarded, true, `${r.id} should have been discarded`);
    assert.equal(r.onOk, true, `${r.id} answered the partial intent — a leaked guess`);
  }
});

test("below-bar partials never start a provisional call", async () => {
  const report = await evaluateSpeculative(fastOpts());
  const gated = report.results.filter((r) => r.class === "below-bar");
  assert.equal(gated.length, 4);
  for (const r of gated) {
    assert.equal(r.started, false, `${r.id} started below the confidence bar`);
    assert.equal(r.onOk, true);
  }
});

test("self-check: an adopt-anything policy is caught by the wrong-answer detector", async () => {
  const check = await selfCheck(fastOpts());
  assert.equal(check.ok, true);
  assert.equal(check.driftAnswersCaught, check.driftCases);
  assert.ok(check.wrongRateDelta > SPECULATIVE_CONTRACT.maxWrongRateDelta);
});
