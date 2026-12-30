#!/usr/bin/env node
/**
 * evaluate-speculative.js — does speculative voice prefill (issue #179) pay?
 *
 * The feature: when a partial transcript has been stable above a confidence
 * bar, start the provider call early; if the final transcript matches within
 * normalised edit distance, adopt the provisional answer, else discard it and
 * run the turn normally. The issue's performance contract, checked here:
 *
 *   • TTFT p50 improves by at least 30% on the stable-partial corpus;
 *   • adoption is at least 60% of started speculations;
 *   • the wrong-answer rate rises by no more than 1 percentage point versus
 *     speculation off, on the fixed corpus.
 *
 * Honesty rules, same as the sibling evaluators:
 *
 *   • The provider is a mock with a modelled latency (default 250 ms,
 *     seeded jitter). These numbers measure the *policy* — how much of the
 *     provider latency the stable-partial lead time hides — against the
 *     recorded real-machine baseline in docs/DIAGNOSTICS.md (firstTokenMs
 *     p50 712 ms, n=48, target 700 ms). They are not a measurement of any
 *     model, and the report says so.
 *   • The mock answers by intent. A drift case whose provisional answer
 *     leaked into the final turn is therefore a wrong answer here, exactly
 *     as it would be live — the checker can fail, and --self-check proves it
 *     by adopting everything.
 *   • Tool eligibility is not re-litigated here: the agent only ever
 *     speculates on text-only turns (prepareSpeculativePreview refuses
 *     action turns, and the provisional call passes tools: []). This script
 *     drives the same policy class the server path mirrors.
 *
 * Usage:
 *   node scripts/evaluate-speculative.js             # markdown report, exit 1 on contract miss
 *   node scripts/evaluate-speculative.js --json      # machine-readable
 *   node scripts/evaluate-speculative.js --self-check # prove the checker catches leaked guesses
 *   node scripts/evaluate-speculative.js --provider-ms 700 --lead-ms 450
 */
import { readFile } from "node:fs/promises";
import { SpeculativePrefetch, normalizeTranscript } from "../src/speculative-prefetch.js";

const CORPUS_URL = new URL("../test-fixtures/speculative/v1/corpus.json", import.meta.url);

/** The issue #179 contract, in one place so the report and the exit code agree. */
export const SPECULATIVE_CONTRACT = Object.freeze({
  minAdoptionRate: 0.6,
  minP50Improvement: 0.3,
  maxWrongRateDelta: 0.01,
});

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : null);
const round3 = (v) => (v === null || v === undefined ? null : Math.round(v * 1000) / 1000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Deterministic jitter so two runs of the bench are comparable. */
function seededLatency(seed, baseMs) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    const unit = state / 2 ** 32; // 0..1
    return Math.max(1, Math.round(baseMs * (0.9 + unit * 0.2))); // ±10%
  };
}

/**
 * The mock provider. Answers by intent: a text belonging to a case's partial
 * gets that case's partialIntent (or intent), a final gets its intent. Latency
 * is modelled, never a real network or model call.
 */
function makeProvider(cases, { providerMs = 250, seed = 179 } = {}) {
  const intentByText = new Map();
  for (const c of cases) {
    if (c.partial) intentByText.set(normalizeTranscript(c.partial), c.partialIntent || c.intent);
    intentByText.set(normalizeTranscript(c.final), c.intent);
  }
  const latency = seededLatency(seed, providerMs);
  return async function provider(text) {
    await sleep(latency());
    const intent = intentByText.get(normalizeTranscript(text)) || "unknown";
    return { content: `ok:${intent}`, provider: "speculative-eval-mock" };
  };
}

/**
 * One corpus turn, measured twice: speculation off (the provider runs only
 * once the final transcript exists) and on (a stable partial starts the call
 * `leadMs` before the final lands). Cases run concurrently; each has its own
 * SpeculativePrefetch instance, so timers do not serialise the bench.
 */
async function runCase(c, provider, { stabilityMs = 400, leadMs = 180, maxEditDistance = 0.15, confidenceBar = 0.88 } = {}) {
  const expected = `ok:${c.intent}`;

  const offStart = performance.now();
  const off = await provider(c.final);
  const offMs = performance.now() - offStart;

  const sp = new SpeculativePrefetch({
    runTurn: (text) => provider(text),
    stabilityMs,
    confidenceBar,
    maxEditDistance,
    perMinuteCap: 1_000_000,
  });
  const before = { ...sp.telemetry };
  sp.onPartial(c.partial, c.confidence);
  await sleep(stabilityMs + leadMs);
  const onStart = performance.now();
  const on = await sp.finalize(c.final);
  const onMs = performance.now() - onStart;
  const delta = (key) => sp.telemetry[key] - before[key];

  return {
    id: c.id,
    class: c.class,
    offMs: Math.round(offMs),
    onMs: Math.round(onMs),
    offOk: off.content === expected,
    onOk: on.content === expected,
    started: delta("speculativeStarted") > 0,
    adopted: delta("speculativeAdopted") > 0,
    discarded: delta("speculativeDiscarded") > 0,
  };
}

export function scoreResults(results) {
  const started = results.filter((r) => r.started).length;
  const adopted = results.filter((r) => r.adopted).length;
  const discarded = results.filter((r) => r.discarded).length;
  const offSorted = results.map((r) => r.offMs).sort((a, b) => a - b);
  const onSorted = results.map((r) => r.onMs).sort((a, b) => a - b);
  const offP50 = pct(offSorted, 50);
  const onP50 = pct(onSorted, 50);
  const p50Improvement = offP50 > 0 && onP50 !== null ? round3(1 - onP50 / offP50) : null;
  const wrong = (key) => results.filter((r) => !r[key]).length;
  const wrongOff = wrong("offOk");
  const wrongOn = wrong("onOk");
  const n = results.length;
  return {
    turns: n,
    started,
    adopted,
    discarded,
    adoptionRate: started ? round3(adopted / started) : null,
    discardRate: started ? round3(discarded / started) : null,
    ttftP50OffMs: offP50,
    ttftP50OnMs: onP50,
    p50Improvement,
    wrongOff,
    wrongOn,
    wrongRateDelta: n ? round3((wrongOn - wrongOff) / n) : null,
    // Drift cases whose answer came from the partial anyway: leaked guesses.
    leakedDiscards: results.filter((r) => r.class === "drift" && !r.onOk).length,
    byClass: {
      adopt: results.filter((r) => r.class === "adopt").length,
      drift: results.filter((r) => r.class === "drift").length,
      "below-bar": results.filter((r) => r.class === "below-bar").length,
    },
  };
}

export function checkContract(score) {
  const failures = [];
  if (score.adoptionRate === null || score.adoptionRate < SPECULATIVE_CONTRACT.minAdoptionRate) {
    failures.push(`adoption rate ${score.adoptionRate ?? "unmeasured"} < ${SPECULATIVE_CONTRACT.minAdoptionRate}`);
  }
  if (score.p50Improvement === null || score.p50Improvement < SPECULATIVE_CONTRACT.minP50Improvement) {
    failures.push(`TTFT p50 improvement ${score.p50Improvement ?? "unmeasured"} < ${SPECULATIVE_CONTRACT.minP50Improvement}`);
  }
  if (score.wrongRateDelta === null || score.wrongRateDelta > SPECULATIVE_CONTRACT.maxWrongRateDelta) {
    failures.push(`wrong-answer delta ${score.wrongRateDelta ?? "unmeasured"} > ${SPECULATIVE_CONTRACT.maxWrongRateDelta}`);
  }
  if (score.leakedDiscards > 0) {
    failures.push(`${score.leakedDiscards} discarded guess(es) leaked into a final answer`);
  }
  return { pass: failures.length === 0, failures };
}

export async function evaluateSpeculative(opts = {}) {
  const corpus = JSON.parse(await readFile(CORPUS_URL, "utf8"));
  const provider = makeProvider(corpus.cases, opts);
  const results = await Promise.all(corpus.cases.map((c) => runCase(c, provider, opts)));
  const score = scoreResults(results);
  return {
    name: corpus.name,
    version: corpus.version,
    synthetic: true,
    provider: { kind: "mock", baseMs: opts.providerMs ?? 250, modeledLatency: true },
    leadMs: opts.leadMs ?? 180,
    stabilityMs: opts.stabilityMs ?? 400,
    maxEditDistance: opts.maxEditDistance ?? 0.15,
    confidenceBar: opts.confidenceBar ?? 0.88,
    contract: SPECULATIVE_CONTRACT,
    score,
    verdict: checkContract(score),
    results,
  };
}

/**
 * Prove the checker discriminates: with an infinite edit-distance budget the
 * policy adopts every guess, drift cases included, and their answers must
 * show up as wrong. If they do not, the bench cannot catch a leak and its
 * green is worth nothing.
 */
export async function selfCheck(opts = {}) {
  const report = await evaluateSpeculative({ ...opts, maxEditDistance: 1 });
  const driftWrong = report.results.filter((r) => r.class === "drift" && !r.onOk).length;
  const driftTotal = report.results.filter((r) => r.class === "drift").length;
  const ok = driftWrong === driftTotal && report.score.wrongRateDelta > SPECULATIVE_CONTRACT.maxWrongRateDelta;
  return {
    ok,
    driftAnswersCaught: driftWrong,
    driftCases: driftTotal,
    wrongRateDelta: report.score.wrongRateDelta,
    note: "adopt-anything policy must turn every drift case into a caught wrong answer",
  };
}

export function renderSpeculativeReport(report) {
  const s = report.score;
  const v = report.verdict;
  const pctText = (rate) => (rate === null ? "unmeasured" : `${Math.round(rate * 100)}%`);
  const lines = [
    `# Speculative prefill — issue #179 contract`,
    ``,
    `Synthetic provider (modelled ${report.provider.baseMs} ms latency, seeded jitter) driving the`,
    `production stability/confidence/edit-distance policy over ${s.turns} fixed corpus turns. This`,
    `measures how much provider latency the stable-partial lead hides — it is not a model TTFT.`,
    `Recorded real-machine baseline: firstTokenMs p50 712 ms (n=48, target 700 ms) — docs/DIAGNOSTICS.md.`,
    ``,
    `| metric | value | contract |`,
    `|---|---|---|`,
    `| started speculations | ${s.started} of ${s.turns} turns | — |`,
    `| adopted | ${s.adopted} (${pctText(s.adoptionRate)} of started) | ≥ ${Math.round(report.contract.minAdoptionRate * 100)}% |`,
    `| discarded | ${s.discarded} (${pctText(s.discardRate)} of started) | honest cost, reported |`,
    `| TTFT p50 off → on | ${report.score.ttftP50OffMs} ms → ${report.score.ttftP50OnMs} ms (${pctText(s.p50Improvement)} faster) | ≥ ${Math.round(report.contract.minP50Improvement * 100)}% |`,
    `| wrong answers off → on | ${s.wrongOff} → ${s.wrongOn} (Δ ${s.wrongRateDelta}) | ≤ +${report.contract.maxWrongRateDelta} |`,
    `| leaked discards | ${s.leakedDiscards} | 0 |`,
    ``,
    `corpus classes: adopt ${s.byClass.adopt} · drift ${s.byClass.drift} · below-bar ${s.byClass["below-bar"]}`,
    `lead ${report.leadMs} ms · stability ${report.stabilityMs} ms · confidence bar ${report.confidenceBar} · max edit distance ${report.maxEditDistance}`,
    ``,
    v.pass ? `**Contract: PASS**` : `**Contract: FAIL**\n\n${v.failures.map((f) => `- ${f}`).join("\n")}`,
  ];
  return lines.join("\n");
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("evaluate-speculative.js");
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const num = (flag, fallback) => {
    const i = args.indexOf(flag);
    const v = i >= 0 ? Number(args[i + 1]) : NaN;
    return Number.isFinite(v) ? v : fallback;
  };
  const opts = {
    providerMs: num("--provider-ms", 250),
    leadMs: num("--lead-ms", 180),
    stabilityMs: num("--stability-ms", 400),
    seed: num("--seed", 179),
  };
  try {
    if (args.includes("--self-check")) {
      const check = await selfCheck(opts);
      console.log(args.includes("--json") ? JSON.stringify(check, null, 2) : `${check.ok ? "caught" : "MISSED"} — drift wrong answers ${check.driftAnswersCaught}/${check.driftCases}, wrong-rate delta ${check.wrongRateDelta}`);
      process.exit(check.ok ? 0 : 1);
    }
    const report = await evaluateSpeculative(opts);
    console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : renderSpeculativeReport(report));
    process.exit(report.verdict.pass ? 0 : 1);
  } catch (err) {
    console.error(`evaluate-speculative: ${err.message}`);
    process.exit(2);
  }
}
