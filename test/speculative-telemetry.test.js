/**
 * speculative-telemetry.test.js — issue #179 counters must be visible somewhere
 * a human looks, with honest null semantics.
 *
 * The server records one `kind: "speculative"` delta event per outcome
 * (started / adopted / discarded / capped, counters only — never text).
 * `speculativeStats` sums them; rates over zero starts are `null`, because an
 * adoption rate over nothing started is unmeasured, not 0%. The aggregated
 * block rides inside `latencyReport()` (so `npm run health` shows it) and the
 * doctor's human output adds one line — but only once speculation has run.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const data = mkdtempSync(join(tmpdir(), "pinch-speculative-telemetry-"));
process.env.PINCH_DATA = data;
process.env.PINCH_WORKSPACE = data;
process.env.LLM_PROVIDER = "mock";

const telemetry = await import("../src/telemetry.js");
const { renderDoctor } = await import("../src/doctor.js");

test.after(() => {
  rmSync(data, { recursive: true, force: true });
});

test("no speculative events: zero counters, null rates (never a fake 0%)", () => {
  const stats = telemetry.speculativeStats([]);
  assert.deepEqual(stats, {
    speculativeStarted: 0,
    speculativeAdopted: 0,
    speculativeDiscarded: 0,
    speculativeCapped: 0,
    adoptionRate: null,
    discardRate: null,
  });
  assert.deepEqual([...telemetry.SPECULATIVE_COUNTERS].sort(), [
    "speculativeAdopted",
    "speculativeCapped",
    "speculativeDiscarded",
    "speculativeStarted",
  ]);
});

test("recorded delta events sum into counters with rates over starts", () => {
  const ev = (key) => telemetry.record({ kind: "speculative", sessionId: "s1", channel: "web", [key]: 1 });
  ev("speculativeStarted");
  ev("speculativeStarted");
  ev("speculativeStarted");
  ev("speculativeAdopted");
  ev("speculativeAdopted");
  ev("speculativeDiscarded");
  ev("speculativeCapped"); // the per-minute ceiling refusing a start stays visible

  const stats = telemetry.speculativeStats();
  assert.equal(stats.speculativeStarted, 3);
  assert.equal(stats.speculativeAdopted, 2);
  assert.equal(stats.speculativeDiscarded, 1);
  assert.equal(stats.speculativeCapped, 1);
  assert.equal(stats.adoptionRate, 0.667);
  assert.equal(stats.discardRate, 0.333);
});

test("turn records and junk counter values never pollute the sums", () => {
  telemetry.record({ kind: "turn", speculativeStarted: 5 });
  telemetry.record({ kind: "speculative", speculativeStarted: -4 });
  telemetry.record({ kind: "speculative", speculativeStarted: "many" });
  const stats = telemetry.speculativeStats();
  assert.equal(stats.speculativeStarted, 3, "only the three honest delta events count");
});

test("latencyReport carries the speculative block for `npm run health`", () => {
  const report = telemetry.latencyReport();
  assert.equal(report.speculative.speculativeStarted, 3);
  assert.equal(report.speculative.speculativeAdopted, 2);
  assert.equal(report.speculative.adoptionRate, 0.667);
});

test("doctor prints one speculative line only once speculation has run", () => {
  const base = {
    version: "test",
    node: "v20",
    routing: { plan: ["mock/mock"], resilient: false },
    checks: [],
    summary: { ok: 0, warn: 0, fail: 0, skip: 0 },
    ok: true,
  };
  const quiet = renderDoctor({
    ...base,
    latency: {
      stages: {},
      speculative: {
        speculativeStarted: 0, speculativeAdopted: 0,
        speculativeDiscarded: 0, speculativeCapped: 0,
        adoptionRate: null, discardRate: null,
      },
    },
  });
  assert.ok(!quiet.includes("speculative prefill"), "silence before the feature ever runs");

  const active = renderDoctor({
    ...base,
    latency: {
      stages: {},
      speculative: {
        speculativeStarted: 4, speculativeAdopted: 3,
        speculativeDiscarded: 1, speculativeCapped: 2,
        adoptionRate: 0.75, discardRate: 0.25,
      },
    },
  });
  assert.match(active, /speculative prefill\s+started 4 · adopted 3 \(75%\) · discarded 1 \(25%\) · capped 2/);
});
