#!/usr/bin/env node
/**
 * evaluate-semantic-turn.js — does the endpointer end the turn when you stopped,
 * and does the semantic layer ever end it when you did not?
 *
 * Silence alone is a bad proxy for "finished": people pause mid-sentence and
 * they also stop without pausing. This scores a labelled corpus of frame
 * scripts through two endpointers — the fixed-window baseline (`voice-02`) and
 * the semantic layer (issue #177) — and publishes the two failure rates side by
 * side:
 *
 *   • **cut-off** — the endpoint fired while the speaker was still going (ended
 *     too early). The semantic layer must not raise this versus the baseline.
 *   • **false-end** — a *confident semantic* endpoint fired while the speaker
 *     was still going. The classifier's own false-positive rate; target < 8%.
 *
 * The corpus is hand-authored frame scripts (levels, pitch proxies, partial
 * transcripts) with the true end derived from the last voiced frame. There are
 * no recordings and no audio: the rates measure the fixture and the shipped
 * endpointers, not a real microphone. Every number carries its sample count.
 *
 * Usage:
 *   node scripts/evaluate-semantic-turn.js           # markdown report
 *   node scripts/evaluate-semantic-turn.js --json    # machine-readable
 */
import { readFile } from "node:fs/promises";
import { createEndpointer, createSemanticEndpointer, ENDPOINTER_DEFAULTS } from "../public/audio-input.js";

const FIXTURE = new URL("../test-fixtures/semantic-turn/v1/corpus.json", import.meta.url);

export const CORPUS_VERSION = 1;
/** Below this, a rate's numbers are withheld instead of published. */
export const MIN_CONDITION_SAMPLES = 8;
/** A non-cut-off endpoint later than this counts as "made them wait". */
export const LATE_BUDGET_MS = 300;
/** The performance contract from issue #177. */
export const FALSE_END_TARGET = 0.08;
export const MEDIAN_LATENCY_TARGET_MS = 250;

const ratio = (hits, samples) => (samples > 0 ? hits / samples : null);
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

/** Expand a turn's compact script into analyser-like frames at `frameMs`. */
export function expandFrames(script, frameMs = 60) {
  let at = 0;
  return script.flatMap(([level, ms, pitch, transcript]) => {
    const count = Math.max(1, Math.round(ms / frameMs));
    return Array.from({ length: count }, () => ({ level, at: (at += frameMs), pitch, transcript }));
  });
}

/** The moment the speaker actually stopped: the last frame above silence. */
export function trueEndMs(frames) {
  let end = 0;
  for (const frame of frames) {
    if ((Number.isFinite(frame.level) ? frame.level : 0) >= ENDPOINTER_DEFAULTS.silenceThreshold) end = frame.at;
  }
  return end;
}

/** Run one endpointer over a turn's frames; return its endpoint event or null. */
function runEndpointer(factory, frames) {
  const endpointer = factory();
  let endpoint = null;
  for (const frame of frames) {
    const event = endpointer.push(frame.level, frame.at, frame);
    if (event?.type === "endpoint") { endpoint = event; break; }
  }
  return endpoint;
}

/** Score one turn under one mode. */
function scoreTurn(frames, endpoint, end) {
  if (!endpoint) return { cutOff: false, falseEnd: false, latencyMs: null, discarded: false, reason: null, endpointAt: null };
  const endpointAt = endpoint.at;
  const cutOff = endpointAt < end;
  // A confident semantic decision that fired before the speaker stopped is the
  // classifier's own false positive. The baseline has no semantic decision, so
  // its false-end is always zero by construction.
  const falseEnd = endpoint.reason === "semantic" && cutOff;
  const latencyMs = cutOff ? null : endpointAt - end;
  return { cutOff, falseEnd, latencyMs, discarded: endpoint.discarded, reason: endpoint.reason, endpointAt };
}

function validateCorpus(corpus) {
  if (corpus.version !== CORPUS_VERSION) throw new Error(`Unsupported corpus version ${corpus.version}`);
  if (corpus.synthetic !== true) throw new Error("The corpus must declare itself synthetic");
  if (!Array.isArray(corpus.turns) || corpus.turns.length < MIN_CONDITION_SAMPLES) {
    throw new Error(`The corpus must carry at least ${MIN_CONDITION_SAMPLES} turns, found ${corpus.turns?.length}`);
  }
  for (const turn of corpus.turns) {
    if (!turn.id || !Array.isArray(turn.script)) throw new Error(`Turn ${turn.id} is missing an id or script`);
  }
  return corpus;
}

/** Score the whole corpus under both modes and assemble the report. */
export async function semanticTurnBaseline() {
  const started = Date.now();
  const corpus = validateCorpus(JSON.parse(await readFile(FIXTURE, "utf8")));
  const frameMs = corpus.frameMs ?? 60;

  const modes = { baseline: { cutOff: 0, falseEnd: 0, latencies: [], late: 0, discarded: 0, samples: 0 }, semantic: { cutOff: 0, falseEnd: 0, latencies: [], late: 0, discarded: 0, samples: 0 } };
  const turns = [];

  for (const turn of corpus.turns) {
    const frames = expandFrames(turn.script, frameMs);
    const end = trueEndMs(frames);
    const scored = {
      id: turn.id,
      kind: turn.kind,
      trueEndMs: end,
      baseline: scoreTurn(frames, runEndpointer(createEndpointer, frames), end),
      semantic: scoreTurn(frames, runEndpointer(createSemanticEndpointer, frames), end),
    };
    for (const mode of ["baseline", "semantic"]) {
      const row = scored[mode];
      modes[mode].samples += 1;
      if (row.cutOff) modes[mode].cutOff += 1;
      if (row.falseEnd) modes[mode].falseEnd += 1;
      if (row.discarded) modes[mode].discarded += 1;
      if (row.latencyMs !== null) {
        modes[mode].latencies.push(row.latencyMs);
        if (row.latencyMs > LATE_BUDGET_MS) modes[mode].late += 1;
      }
    }
    turns.push(scored);
  }

  const reportable = corpus.turns.length >= MIN_CONDITION_SAMPLES;
  const withheldReason = `withheld: ${corpus.turns.length} sample${corpus.turns.length === 1 ? "" : "s"} is below the ${MIN_CONDITION_SAMPLES}-sample minimum`;
  const finalize = (mode) => {
    const m = modes[mode];
    const n = m.samples;
    return {
      samples: n,
      reported: reportable,
      reason: reportable ? null : withheldReason,
      cutOff: { samples: n, hits: m.cutOff, value: reportable ? ratio(m.cutOff, n) : null, reported: reportable },
      falseEnd: { samples: n, hits: m.falseEnd, value: reportable ? ratio(m.falseEnd, n) : null, reported: reportable },
      medianEndpointMs: { samples: m.latencies.length, value: reportable ? median(m.latencies) : null, reported: reportable },
      late: { samples: m.latencies.length, hits: m.late, value: reportable ? ratio(m.late, m.latencies.length) : null, reported: reportable },
      discarded: m.discarded,
    };
  };
  const baseline = finalize("baseline");
  const semantic = finalize("semantic");

  const invariants = {
    falseEndUnderTarget: {
      ok: semantic.falseEnd.value !== null && semantic.falseEnd.value < FALSE_END_TARGET,
      target: FALSE_END_TARGET,
      value: semantic.falseEnd.value,
    },
    medianLatencyUnderTarget: {
      ok: semantic.medianEndpointMs.value !== null && semantic.medianEndpointMs.value <= MEDIAN_LATENCY_TARGET_MS,
      target: MEDIAN_LATENCY_TARGET_MS,
      value: semantic.medianEndpointMs.value,
    },
    cutOffNotRegressed: {
      ok: semantic.cutOff.value !== null && baseline.cutOff.value !== null && semantic.cutOff.value <= baseline.cutOff.value,
      baseline: baseline.cutOff.value,
      semantic: semantic.cutOff.value,
    },
  };

  return {
    schemaVersion: 1,
    corpusVersion: corpus.version,
    corpus: corpus.name,
    license: corpus.license,
    synthetic: true,
    provenance: "hand-authored-synthetic",
    corpusNote: corpus.provenance,
    scope: {
      performed: "Cut-off rate, false-end rate and median endpoint latency over a labelled corpus of hand-authored frame scripts, scored by the shipped baseline and semantic endpointers. Deterministic and offline: no model, no audio, no network.",
      notPerformed: "No physical microphone, no acoustic recording, and no real-user turn. The frames are authored scripts, so the rates measure the fixture and the shipped endpointers, not how a real room behaves.",
    },
    definitions: {
      cutOff: "The endpoint fired before the labelled true end (the last voiced frame): the turn was ended while the speaker was still going. Reported for both modes; the semantic layer must not raise it versus the baseline.",
      falseEnd: "A confident *semantic* endpoint (reason 'semantic') that fired before the true end — the classifier's own false positive. The baseline makes no semantic decision, so its false-end is 0 by construction. Target < 8%.",
      medianEndpointMs: "Median milliseconds from the true end to the endpoint, over turns that were not cut off. Lower is better; target ≤ 250 ms.",
      late: "Among non-cut-off turns, the share whose endpoint landed more than 300 ms after the true end — the 'made them wait' failure.",
      discarded: "Turns endpointed and discarded as shorter than the minimum speech (a cough, not a command).",
      samples: "Every value carries its sample count. A rate below the minimum sample count reports withheld rather than a percentage.",
    },
    modes: { baseline, semantic },
    invariants,
    turns,
    elapsedMs: Date.now() - started,
  };
}

const pct = (value) => (value === null ? "withheld" : `${(value * 100).toFixed(1)}%`);
const ms = (value) => (value === null ? "withheld" : `${value} ms`);

/** Markdown report: cut-off and false-end side by side, then the invariants. */
export function renderSemanticTurnEvaluation(report) {
  const { baseline, semantic } = report.modes;
  const { invariants } = report;
  const lines = [
    `# Semantic turn detection — endpointing corpus v${report.corpusVersion}`,
    "",
    `Corpus: ${report.corpus} (synthetic, ${report.turns.length} turns). Offline: no model, no audio, no network.`,
    "",
    "## Cut-off and false-end, side by side",
    "",
    "| mode | cut-off | false-end | median endpoint | late | discarded |",
    "| --- | --- | --- | --- | --- | --- |",
    `| baseline (voice-02) | ${pct(baseline.cutOff.value)} (${baseline.cutOff.hits}/${baseline.samples}) | ${pct(baseline.falseEnd.value)} (${baseline.falseEnd.hits}/${baseline.samples}) | ${ms(baseline.medianEndpointMs.value)} | ${pct(baseline.late.value)} | ${baseline.discarded} |`,
    `| semantic (#177) | ${pct(semantic.cutOff.value)} (${semantic.cutOff.hits}/${semantic.samples}) | ${pct(semantic.falseEnd.value)} (${semantic.falseEnd.hits}/${semantic.samples}) | ${ms(semantic.medianEndpointMs.value)} | ${pct(semantic.late.value)} | ${semantic.discarded} |`,
    "",
    "## Invariants (issue #177 performance contract)",
    "",
    `- false end-of-turn < ${(invariants.falseEndUnderTarget.target * 100).toFixed(0)}%: ${invariants.falseEndUnderTarget.ok ? "ok" : "FAIL"} — ${pct(invariants.falseEndUnderTarget.value)}`,
    `- median endpoint latency ≤ ${invariants.medianLatencyUnderTarget.target} ms: ${invariants.medianLatencyUnderTarget.ok ? "ok" : "FAIL"} — ${ms(invariants.medianLatencyUnderTarget.value)}`,
    `- cut-off must not regress vs baseline: ${invariants.cutOffNotRegressed.ok ? "ok" : "FAIL"} — baseline ${pct(invariants.cutOffNotRegressed.baseline)} → semantic ${pct(invariants.cutOffNotRegressed.semantic)}`,
    "",
    "This is a heuristic, not comprehension: the classifier reads local features only (trailing silence, speech rate, the last word of the partial transcript, and the analyser's pitch drop), and when it is uncertain it waits rather than guessing. See docs/VOICE.md.",
  ];
  return lines.join("\n");
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("evaluate-semantic-turn.js");
if (invokedDirectly) {
  const json = new Set(process.argv.slice(2)).has("--json");
  const report = await semanticTurnBaseline();
  process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : `${renderSemanticTurnEvaluation(report)}\n`);
}
