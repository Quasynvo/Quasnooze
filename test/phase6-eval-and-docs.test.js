import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evaluateHoldoutDataset } from "../scripts/evaluate-fast-path-holdout.js";
import { measureFastPathLatency, runInterruptionSafetyTraces } from "../scripts/evaluate-fast-path-latency.js";
import { matchFastIntent } from "../src/fast-path.js";

const EXPECTED_HOLDOUT_SHA256 = "98932bd2d67405d5957f40866a1d04bddde5ea35374a5975d309aa1599ad6727";

test("#345: synthetic fast-path holdout hash is pinned with zero false actions", () => {
  const raw = readFileSync("test-fixtures/fast-path-holdout-v1.json");
  const dataset = JSON.parse(raw.toString("utf8"));
  const report = evaluateHoldoutDataset(raw, dataset);

  assert.equal(report.sha256, EXPECTED_HOLDOUT_SHA256, "holdout dataset hash must stay pinned");
  assert.match(report.provenance, /SYNTHETIC/i, "holdout must stay clearly labeled synthetic");
  assert.equal(report.totalItems, 25);
  assert.equal(report.falseActionCount, 0, `unexpected false actions: ${JSON.stringify(report.falseActions)}`);
  assert.equal(report.wrongIntentCount, 0, `unexpected wrong intents: ${JSON.stringify(report.wrongIntents)}`);
  assert.deepEqual(Object.keys(report.perIntent).sort(), ["add_task", "calculator", "remember", "remind", "time_now"]);

  // General disqualifiers reject retracted / hedged commands without overfitting
  assert.equal(matchFastIntent("remember that my code is 9999 scratch that"), null);
  assert.equal(matchFastIntent("add a task maybe next week"), null);
});

test("#344: deterministic fast-path latency & interruption safety traces pass honestly", () => {
  const report = measureFastPathLatency({ warm: 20, cold: 3 });
  assert.equal(report.mode, "deterministic-in-process-trace");
  assert.equal(report.hardwareEvidence, false, "in-process trace must never claim hardware evidence");
  assert.equal(report.warm.count, 20);
  assert.equal(report.cold.count, 3);
  assert.equal(report.warm.targetUnder400Ms, true);
  assert.equal(report.allInterruptionChecksPassed, true);

  const traces = runInterruptionSafetyTraces();
  assert.equal(traces.length, 4);
  assert.ok(traces.every((t) => t.passed), `interruption trace failed: ${JSON.stringify(traces)}`);
});

test("#344/#345: evaluation CLI scripts support --help cleanly", () => {
  const holdoutHelp = execFileSync(process.execPath, ["scripts/evaluate-fast-path-holdout.js", "--help"], { encoding: "utf8" });
  assert.match(holdoutHelp, /--expect-sha256/);
  const latencyHelp = execFileSync(process.execPath, ["scripts/evaluate-fast-path-latency.js", "--help"], { encoding: "utf8" });
  assert.match(latencyHelp, /--warm/);
});

test("#346/#347/#349/#350: trust, RFC and positioning docs stay honest and grounded", () => {
  const trust = readFileSync("docs/TRUST-ASSURANCE.md", "utf8");
  assert.match(trust, /ENGINEERING_PREVIEW/);
  assert.match(trust, /productionReady:\s*false/);
  assert.match(trust, /not\*\* a security certification/i);
  assert.match(trust, /never\*\* authorizes sensitive actions/i);
  assert.match(trust, /src\/cloud-escalation\.js/);

  const telemetry = readFileSync("docs/TELEMETRY-RFC.md", "utf8");
  assert.match(telemetry, /NO upload service exists/i);
  assert.match(telemetry, /metrics --preview/);
  assert.match(telemetry, /k = 20/);

  const team = readFileSync("docs/TEAM-POLICY-RFC.md", "utf8");
  assert.match(team, /never widen/i);
  assert.match(team, /NOT PILOT-READY/);
  assert.match(team, /prevEventHash/);

  const rebrand = readFileSync("docs/REBRANDING.md", "utf8");
  assert.match(rebrand, /volunteer study NOT yet run/i);
  assert.match(rebrand, /pinch/);
});
