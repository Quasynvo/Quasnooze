#!/usr/bin/env node
/**
 * scripts/doctor.js — the machine-readable half of diagnostics.
 *
 *   npm run health              the provider matrix, the turn's routing plan, and the verdict
 *   npm run health -- --json    the same as one JSON object, for scripts and agents
 *   npm run health -- --no-network   skip every request (what is configured, nothing more)
 *   npm run health -- --baseline [--samples N] [--warmup N] [--out FILE]
 *                               also run the synthetic, content-free latency baseline
 *                               (docs/DIAGNOSTICS.md). Model phases run only when readiness
 *                               verified the configured provider; nothing is downloaded,
 *                               no microphone is opened, and no prompt/response text is
 *                               recorded — timings, counts and failure codes only.
 *   npm run health -- --stages-out FILE    write the rolling stage window as a baseline
 *   npm run health -- --stages-check [FILE]  exit 1 when any stage's p50 is >20% slower
 *                               than that baseline (docs/DIAGNOSTICS.md). Every run
 *                               already prints the per-stage waterfall.
 *
 * `pinch doctor` (scripts/setup.js --check) stays as it was: prose for a person setting things up.
 * This one exits non-zero when a check fails, so it can gate a deploy or a CI job.
 */
import { config } from "../src/config.js";
import { planFor } from "../src/failure.js";
import { renderDoctor, renderJson, runDoctor } from "../src/doctor.js";
import { collectEnvironment, configuredSecrets, renderBaseline, runBaseline } from "../src/baseline.js";
import { evaluateStageCheck, latencyReport, stageBaselineDocument, STAGE_BASELINE_KIND } from "../src/telemetry.js";
import { speechBaseline } from "./evaluate-speech.js";
import { voiceHardwareBaseline } from "./evaluate-voice-hardware.js";
import { semanticTurnBaseline } from "./evaluate-semantic-turn.js";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const json = args.includes("--json");
const network = !args.includes("--no-network");
const baseline = args.includes("--baseline");

const valueAfter = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : null;
};
const samples = Number(valueAfter("--samples")) || 3;
const warmup = Number(valueAfter("--warmup")) || 0;
const out = valueAfter("--out");
// Stage baseline (issue #173): `--stages-out FILE` writes the rolling window
// as a content-free baseline; `--stages-check [FILE]` compares the live window
// against it and exits 1 on a regression above 20%. The check path is optional
// and must not swallow the next flag.
const stagesOut = valueAfter("--stages-out");
const stagesCheckIndex = args.indexOf("--stages-check");
const stagesCheck = stagesCheckIndex >= 0;
const stagesCheckPath =
  stagesCheck && args[stagesCheckIndex + 1] && !args[stagesCheckIndex + 1].startsWith("--")
    ? args[stagesCheckIndex + 1]
    : null;

if (args.includes("--help") || args.includes("-h")) {
  console.log(`
  npm run health [-- --json] [-- --no-network] [-- --baseline [-- --samples N] [-- --warmup N] [-- --out FILE]]
                 [-- --stages-out FILE] [-- --stages-check [FILE]]

  Checks the runtime, the access settings, the data directory, every model provider (with real
  requests and latencies), whether a turn would survive its provider failing, and the derived
  readiness state (ready / missing-model / unreachable-backend / companion-unavailable /
  mic-muted / not-verified) with a next action for each.

  Every run prints the per-stage latency waterfall from the last 50 turns (p50/p95 with
  sample counts, slowest stage named) — durations only, from the local telemetry file.

  --baseline adds the synthetic content-free latency baseline: deterministic handler,
  first text and full answer timings (p50/p95, cold vs warm, error codes) against the
  already-configured provider. It downloads nothing, opens no microphone, sends no
  conversation anywhere the provider is not already configured to receive turns from,
  and records no prompt or response text. --out writes the artifact as its own JSON
  file (mode 0600). See docs/DIAGNOSTICS.md.

  --stages-out FILE writes the current rolling window as a stage baseline
  (p50/p95/samples per stage, nothing else). --stages-check [FILE] compares the live
  window against that baseline and exits 1 when any stage's p50 is more than 20% slower
  (both sides need 50 samples; fewer skips, never guesses). Default path:
  data/stages-baseline.json. See docs/DIAGNOSTICS.md.

  Exits 1 when any check fails, so it can gate CI.
`);
  process.exit(0);
}

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

const report = await runDoctor({
  cfg: config,
  pkg,
  plan: planFor(config.llm.provider === "mock" ? { provider: "mock", model: "mock" } : { provider: config.llm.provider, model: config.llm.provider === "openai" ? config.llm.openaiModel : config.llm.ollamaModel }),
  network,
});

// Where the last turns spent their time, from the local telemetry ring. Always
// present, because "no turns recorded yet" is itself the answer to "why is my
// latency table empty" — and it is a null, not a zero.
report.latency = latencyReport();

// The stage baseline (issue #173): write the rolling window as a content-free
// artifact, and/or gate on it. A regression above 20% exits 1; a missing
// baseline exits 1 with the command that writes one; too few samples is an
// honest skip, because a p50 over four turns is four turns.
if (stagesOut) {
  writeFileSync(
    stagesOut,
    `${JSON.stringify(stageBaselineDocument(report.latency.stages, { window: report.latency.window }), null, 2)}\n`,
    { mode: 0o600 },
  );
  console.error(`stage baseline written to ${stagesOut} (p50/p95/samples per stage — durations only)`);
}
let stageCheck = null;
if (stagesCheck) {
  const path = stagesCheckPath || join(config.dataDir, "stages-baseline.json");
  let baselineDoc = null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && parsed.kind === STAGE_BASELINE_KIND) baselineDoc = parsed;
  } catch {
    /* a missing or unreadable baseline is "no baseline", not a crash */
  }
  stageCheck = { path, ...evaluateStageCheck({ current: report.latency.stages, baseline: baselineDoc?.stages }) };
  report.stageCheck = stageCheck;
}

// Voice accuracy is measured, not asserted (docs/SPEECH-BASELINE-V1.md). This is
// the corpus size and whether the committed baseline still matches this build —
// it scores authored text through the shipped router, so it downloads no model,
// opens no microphone and can run on a locked-down machine.
report.speech = await speechBaseline();

// Physical-microphone acceptance (issue #161): whether a real run exists, how
// many trials it holds, and whether docs/VOICE-HARDWARE-V1.md still matches
// its runner. Until a Windows machine records one, this reports not-run with
// every number withheld — never a placeholder percentage.
report.voiceHardware = await voiceHardwareBaseline();

// Semantic end-of-turn detection (issue #177): the labelled-corpus rates the
// semantic layer must hold — false end-of-turn < 8%, median endpoint latency
// ≤ 250 ms, and cut-off not regressed versus the fixed-window baseline.
report.semanticTurn = await semanticTurnBaseline();

if (baseline) {
  // Model phases only run against a provider the probes actually verified. A missing or
  // unreachable model is recorded as not-measured with the readiness state as the reason —
  // the baseline never triggers a download and never silently tries another backend.
  const textState = report.readiness.surfaces.text.state;
  const measurable = textState === "ready" || textState === "ready-mock";
  let chat = null;
  if (measurable) {
    const { brain } = await import("../src/brain.js");
    chat = (messages, options) => brain.chat(messages, options);
  }

  report.baseline = await runBaseline({
    chat,
    sampleCount: samples,
    warmupCount: warmup,
    environment: collectEnvironment({ cfg: config, modelInfo: report.model_info }),
    modelSkip: {
      reason_code: textState.toUpperCase().replaceAll("-", "_"),
      reason: `Model phases were not run because text readiness is "${textState}". ${report.readiness.surfaces.text.next_action}`,
    },
    secrets: configuredSecrets(config),
  });

  if (out) writeFileSync(out, `${JSON.stringify(report.baseline, null, 2)}\n`, { mode: 0o600 });
}

/** The stage-check verdict, for the human output (the JSON carries it too). */
const renderStageCheck = (check) => {
  if (check.status === "no-baseline") {
    return `  stage check  no baseline at ${check.path} — write one with \`npm run health -- --stages-out ${check.path}\``;
  }
  if (check.status === "insufficient") {
    return `  stage check  skipped — no stage has ${check.minSamples} samples on both sides yet; run more turns`;
  }
  if (check.status === "ok") {
    return `  stage check  ok — ${check.checked.length} stage(s) within ${Math.round(check.tolerance * 100)}% of ${check.path}`;
  }
  const rows = check.regressions.map(
    (regression) => `      ${regression.stage}: p50 ${regression.baselineP50} → ${regression.currentP50} ms (+${regression.overByPercent}%, n=${regression.samples})`,
  );
  return [`  stage check  REGRESSED vs ${check.path}`, ...rows].join("\n");
};

process.stdout.write(
  json
    ? renderJson(report)
    : `${renderDoctor(report)}${baseline ? `\n${renderBaseline(report.baseline)}` : ""}${stageCheck ? `\n${renderStageCheck(stageCheck)}\n` : ""}\n`,
);
if (out && baseline) console.error(`baseline artifact written to ${out} (content-free timings only)`);
if (!report.ok) process.exitCode = 1;
if (baseline && (report.baseline.phases.full_answer.errors > 0 || report.baseline.phases.deterministic_handler.errors > 0)) process.exitCode = 1;
// The stage gate is loud on purpose: a regression is the one outcome here that
// must not look like a pass. "insufficient" and "ok" leave the exit code alone.
if (stageCheck && (stageCheck.status === "regressed" || stageCheck.status === "no-baseline")) process.exitCode = 1;
