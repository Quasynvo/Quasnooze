#!/usr/bin/env node
/**
 * evaluate-voice-hardware.js — what a real microphone heard, scored the same
 * way as the synthetic corpus.
 *
 * docs/SPEECH-BASELINE-V1.md is honest that its hypotheses are authored text:
 * no microphone, no acoustic model, no recording of a real person. Issue #161
 * asks for the other half — the 48-utterance corpus spoken aloud on a real
 * Windows machine (quiet room and kitchen noise), a wake-word false-accept
 * watch over ambient audio, mute/release behaviour, and a screen-reader +
 * reduced-motion pass — recorded as docs/VOICE-HARDWARE-V1.md in the same
 * generated-baseline style.
 *
 * This script is the scoring half. Capture lives on Windows
 * (`npm run desktop:voice-hardware`, desktop/VoiceHardware.cs) and writes
 * test-fixtures/voice-hardware/v1/results.json; this reads that file, scores
 * it with the shipped router and the same word-error-rate function as the
 * synthetic runner, and renders the report. The rules that keep it honest:
 *
 *   • every number carries its sample count;
 *   • a condition spoken fewer than MIN_CONDITION_SAMPLES times reports
 *     "withheld", never a percentage — including the headline, and including
 *     a room that was never spoken at all (that row says "not run");
 *   • the wake-word false-accept rate needs a full MIN_WAKE_AMBIENT_MINUTES
 *     of ambient audio, or the rate is withheld while the raw counts stay
 *     visible;
 *   • a results file with performed:false renders as "not run" with no
 *     percentage anywhere: an unperformed acceptance run publishes nothing,
 *     not a placeholder score.
 *
 * Usage:
 *   node scripts/evaluate-voice-hardware.js           # markdown report
 *   node scripts/evaluate-voice-hardware.js --json    # machine-readable
 *   node scripts/evaluate-voice-hardware.js --help    # usage, no report
 */
import { readFile, writeFile } from "node:fs/promises";
import {
  wordErrorRate,
  scoreCommand,
  MIN_CONDITION_SAMPLES,
  CONDITIONS,
  CORPUS_VERSION,
} from "./evaluate-speech.js";

const FIXTURE = new URL("../test-fixtures/voice-hardware/v1/results.json", import.meta.url);
const CORPUS = new URL("../test-fixtures/speech/v1/corpus.json", import.meta.url);
const BASELINE_DOC = new URL("../docs/VOICE-HARDWARE-V1.md", import.meta.url);

/** The two room conditions issue #161 asks the corpus to be spoken under. */
export const ROOMS = Object.freeze(["quiet", "kitchen-noise"]);
/** The wake-word false-accept rate needs a full hour of ambient audio. */
export const MIN_WAKE_AMBIENT_MINUTES = 60;
/** The behaviour checks a tester records against the running product. */
export const MUTE_RELEASE_CHECKS = Object.freeze([
  "mute releases recognition",
  "restart starts muted",
  "no recognition during work or speech",
  "quit releases the microphone",
  "page hidden releases the microphone",
]);
export const ACCESSIBILITY_RESULTS = Object.freeze(["pass", "fail", "not-run"]);

const ratio = (value) => (value === null || value === undefined ? null : Number(value.toFixed(4)));
const pct = (value) => (value === null ? "withheld" : `${(value * 100).toFixed(1)}%`);

function withheldRow(samples, reason) {
  return { samples, value: null, reported: false, reason };
}

/**
 * One markdown table cell. Backslashes are escaped along with the pipe and
 * newlines are flattened: escaping `|` alone would let a transcript ending in
 * a backslash escape the escape and break the table (CodeQL
 * js/incomplete-sanitization).
 */
const cell = (value) => String(value ?? "").replace(/[\\|]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, " ");

/** `remind text="call mum"` reads better than a bare tool name when the args are the miss. */
const describe = (intent, args) => {
  if (!intent) return "(no tool)";
  const pairs = Object.entries(args ?? {}).map(([key, value]) => `${key}="${String(value).replace(/"/g, "'")}"`);
  return pairs.length ? `${intent} ${pairs.join(" ")}` : intent;
};

const isNonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;
const isResult = (value) => ACCESSIBILITY_RESULTS.includes(value);

/**
 * Refuse a results file that could publish a number nobody spoke. Throwing is
 * the point: a malformed capture must fail the build, not render a plausible
 * report.
 */
function validateResults(results, corpusUtterances) {
  if (results?.kind !== "quasnooze-voice-hardware") throw new Error('results.kind must be "quasnooze-voice-hardware"');
  if (results.schemaVersion !== 1) throw new Error(`unsupported results schemaVersion ${results.schemaVersion}`);
  if (results.corpusVersion !== CORPUS_VERSION) {
    throw new Error(`results.corpusVersion ${results.corpusVersion} does not match the speech corpus v${CORPUS_VERSION}`);
  }
  const performed = results.performed === true;
  const trials = Array.isArray(results.trials) ? results.trials : null;
  if (!trials) throw new Error("results.trials must be an array");

  if (performed) {
    if (results.status !== "run") throw new Error('performed:true requires status "run"');
    const device = results.device;
    if (!device || typeof device !== "object") throw new Error("a performed run needs a device block");
    for (const key of ["date", "os", "node", "microphone"]) {
      if (!isNonEmptyString(device[key])) throw new Error(`device.${key} is required for a performed run`);
    }
    if (!device.recognizer || !isNonEmptyString(device.recognizer.culture) || !isNonEmptyString(device.recognizer.description)) {
      throw new Error("device.recognizer.culture and device.recognizer.description are required for a performed run");
    }
    if (!device.rooms || typeof device.rooms !== "object") throw new Error("device.rooms must describe each room condition");
    for (const room of ROOMS) {
      if (!isNonEmptyString(device.rooms[room])) throw new Error(`device.rooms.${room} is required for a performed run`);
    }
    if (!trials.length) throw new Error("performed:true but no spoken trials were recorded");
  } else {
    if (results.status !== "not-run") throw new Error('performed:false requires status "not-run"');
    if (results.device != null) throw new Error("device recorded but performed:false — a device block belongs to a run");
    if (trials.length) throw new Error(`performed:false but ${trials.length} trial(s) recorded — set performed:true`);
  }

  const seen = new Set();
  for (const trial of trials) {
    const source = corpusUtterances.get(trial?.id);
    if (!source) throw new Error(`unknown utterance id ${String(trial?.id)} — trials must come from the speech corpus v${CORPUS_VERSION}`);
    if (!ROOMS.includes(trial.room)) throw new Error(`${trial.id}: unknown room ${String(trial.room)}`);
    if (typeof trial.heard !== "string") throw new Error(`${trial.id}: heard must be a string ("" means the recognizer heard nothing)`);
    const key = `${trial.id} ${trial.room}`;
    if (seen.has(key)) throw new Error(`${trial.id} was already recorded in room ${trial.room} — re-runs replace, they do not stack`);
    seen.add(key);
  }

  const wake = results.wakeWord;
  if (!wake || typeof wake !== "object") throw new Error("results.wakeWord must be an object");
  if (typeof wake.performed !== "boolean") throw new Error("results.wakeWord.performed must be a boolean");
  if (wake.performed) {
    if (!(Number(wake.ambientMinutes) > 0)) throw new Error("wakeWord.performed requires ambientMinutes > 0");
    if (!Number.isInteger(wake.falseAccepts) || wake.falseAccepts < 0) throw new Error("wakeWord.falseAccepts must be a non-negative integer");
    if (!isNonEmptyString(wake.phrase)) throw new Error("wakeWord.phrase must name the wake phrase that was monitored");
  } else if (wake.ambientMinutes || wake.falseAccepts) {
    throw new Error("wakeWord counts recorded but performed:false");
  }

  const muteRelease = results.muteRelease ?? [];
  if (!Array.isArray(muteRelease)) throw new Error("results.muteRelease must be an array");
  for (const row of muteRelease) {
    if (!MUTE_RELEASE_CHECKS.includes(row?.check)) throw new Error(`unknown mute/release check ${String(row?.check)}`);
    if (!isResult(row.result)) throw new Error(`${row.check}: result must be pass, fail or not-run`);
    if (row.notes != null && typeof row.notes !== "string") throw new Error(`${row.check}: notes must be a string`);
  }

  const accessibility = results.accessibility;
  if (!accessibility || typeof accessibility !== "object") throw new Error("results.accessibility must be an object");
  for (const check of ["screenReader", "reducedMotion"]) {
    const row = accessibility[check];
    if (!row || typeof row !== "object") throw new Error(`results.accessibility.${check} is required`);
    if (!isResult(row.result)) throw new Error(`accessibility.${check}.result must be pass, fail or not-run`);
    if (row.notes != null && typeof row.notes !== "string") throw new Error(`accessibility.${check}.notes must be a string`);
    if (check === "screenReader" && row.at != null && typeof row.at !== "string") throw new Error("accessibility.screenReader.at must be a string");
  }
  return results;
}

function aggregate(rows) {
  let substitutions = 0, deletions = 0, insertions = 0, words = 0, hits = 0;
  for (const { source, heard } of rows) {
    const distance = wordErrorRate(source.reference, heard);
    substitutions += distance.substitutions;
    deletions += distance.deletions;
    insertions += distance.insertions;
    words += distance.referenceWords;
    if (scoreCommand(heard, source.expect).ok) hits++;
  }
  return {
    samples: rows.length,
    errors: substitutions + deletions + insertions,
    substitutions, deletions, insertions,
    words, hits,
  };
}

function scoredRow(row, label) {
  const { samples, errors, substitutions, deletions, insertions, words, hits } = row;
  if (samples === 0) {
    const reason = `not run: no utterance was spoken for ${label}`;
    return {
      samples,
      reportable: false,
      wer: { ...withheldRow(samples, reason), substitutions: 0, deletions: 0, insertions: 0, referenceWords: 0 },
      commandAccuracy: { ...withheldRow(samples, reason), hits: 0 },
    };
  }
  const reportable = samples >= MIN_CONDITION_SAMPLES;
  const reason = `withheld: ${samples} sample${samples === 1 ? "" : "s"} is below the ${MIN_CONDITION_SAMPLES}-sample minimum`;
  const counts = { substitutions, deletions, insertions, referenceWords: words };
  return {
    samples,
    reportable,
    wer: reportable
      ? { samples, value: ratio(errors / Math.max(1, words)), reported: true, reason: null, ...counts }
      : { ...withheldRow(samples, reason), ...counts },
    commandAccuracy: reportable
      ? { samples, value: ratio(hits / samples), reported: true, reason: null, hits }
      : { ...withheldRow(samples, reason), hits },
  };
}

/**
 * Score a results file. `results` is injectable so a test can hand in a
 * thin or malformed one and prove the withholding rules rather than trusting
 * them.
 */
export async function evaluateVoiceHardware({ results: injected = null } = {}) {
  const started = Date.now();
  const corpus = JSON.parse(await readFile(CORPUS, "utf8"));
  const corpusUtterances = new Map(corpus.utterances.map((u) => [u.id, u]));
  const results = validateResults(injected ?? JSON.parse(await readFile(FIXTURE, "utf8")), corpusUtterances);

  const performed = results.performed === true;
  const trials = results.trials;
  const misses = [];
  const corpusErrors = [];

  const byCondition = Object.fromEntries(CONDITIONS.map((name) => [name, []]));
  const byRoom = Object.fromEntries(ROOMS.map((name) => [name, []]));
  for (const trial of trials) {
    const source = corpusUtterances.get(trial.id);
    const row = { source, heard: trial.heard };
    byCondition[source.condition].push(row);
    byRoom[trial.room].push(row);
    const heard = scoreCommand(trial.heard, source.expect);
    if (!heard.ok) {
      misses.push({
        id: trial.id,
        condition: source.condition,
        room: trial.room,
        expected: source.expect.intent ?? null,
        got: heard.intent ?? null,
        expectedArgs: source.expect.args ?? {},
        gotArgs: heard.got ?? {},
        said: trial.heard,
      });
    }
    const intended = scoreCommand(source.reference, source.expect);
    if (!intended.ok) corpusErrors.push({ id: trial.id, expected: source.expect.intent, got: intended.intent, reference: source.reference });
  }

  const conditions = Object.fromEntries(
    CONDITIONS.map((name) => [name, scoredRow(aggregate(byCondition[name]), `condition ${name}`)]),
  );
  const rooms = Object.fromEntries(
    ROOMS.map((name) => [name, scoredRow(aggregate(byRoom[name]), `room ${name}`)]),
  );

  const totals = Object.values(conditions).reduce(
    (acc, row) => ({
      samples: acc.samples + row.samples,
      errors: acc.errors + (row.wer.substitutions ?? 0) + (row.wer.deletions ?? 0) + (row.wer.insertions ?? 0),
      words: acc.words + row.wer.referenceWords,
      hits: acc.hits + row.commandAccuracy.hits,
    }),
    { samples: 0, errors: 0, words: 0, hits: 0 },
  );

  // The headline is withheld unless every condition and both rooms clear the
  // minimum: a kitchen that was never spoken is a missing number, not a zero.
  const missing = [
    ...Object.entries(conditions).filter(([, row]) => !row.reportable).map(([name]) => name),
    ...Object.entries(rooms).filter(([, row]) => !row.reportable).map(([name]) => name),
  ];
  const headline = !performed
    ? { wer: null, commandAccuracy: null, reported: false, withheld: missing, reason: "withheld: the acceptance run has not been performed" }
    : missing.length
      ? { wer: null, commandAccuracy: null, reported: false, withheld: missing, reason: `withheld: ${missing.join(", ")} below the ${MIN_CONDITION_SAMPLES}-sample minimum` }
      : {
          wer: ratio(totals.errors / Math.max(1, totals.words)),
          commandAccuracy: ratio(totals.hits / totals.samples),
          samples: totals.samples,
          reported: true,
          withheld: [],
          reason: null,
        };

  const wake = results.wakeWord;
  const wakeMinutes = Number(wake.ambientMinutes) || 0;
  const wakeReportable = Boolean(performed && wake.performed && wakeMinutes >= MIN_WAKE_AMBIENT_MINUTES);
  const wakeRate = wakeReportable ? ratio((Number(wake.falseAccepts) || 0) / (wakeMinutes / 60)) : null;
  const wakeReason = !performed || !wake.performed
    ? "withheld: no ambient monitor ran"
    : wakeReportable
      ? null
      : `withheld: ${wakeMinutes} ambient minute${wakeMinutes === 1 ? "" : "s"} is below the ${MIN_WAKE_AMBIENT_MINUTES}-minute minimum`;

  const muteRelease = MUTE_RELEASE_CHECKS.map((check) => {
    const row = (results.muteRelease ?? []).find((entry) => entry.check === check);
    return { check, result: row?.result ?? "not-run", notes: row?.notes ?? "not recorded in this run" };
  });

  return {
    schemaVersion: 1,
    kind: "quasnooze-voice-hardware",
    corpus: corpus.name,
    corpusVersion: corpus.version,
    performed,
    status: results.status,
    note: performed ? "" : String(results.note ?? ""),
    device: performed ? results.device : null,
    scope: {
      performed: performed
        ? `Word error rate and command accuracy over ${totals.samples} utterances spoken into the Windows default microphone through the shipped System.Speech path, per corpus condition and per room; wake-word false accepts over ${wakeMinutes} ambient minutes; tester-recorded mute/release and screen-reader/reduced-motion observations.`
        : "Nothing. This report is the acceptance slot: no microphone was opened for it and no observation was recorded.",
      notPerformed: performed
        ? "Cross-device generalisation, other microphones, other rooms, neural wake-word models, and any model's intelligence. The wake phrase is a convenience trigger, not authentication. Mute/release and accessibility rows are tester-recorded observations against the running product, not instrumented measurements."
        : "Every row below. Physical-microphone accuracy, wake-word false accepts, mute/release behaviour and the screen-reader/reduced-motion pass all remain unmeasured until a run is recorded on a real Windows machine.",
    },
    definitions: {
      wer: "Word error rate = (substitutions + deletions + insertions) / reference words, per condition and per room, after lowercasing and stripping punctuation — the same scorer as docs/SPEECH-BASELINE-V1.md.",
      commandAccuracy: "Command accuracy = the heard transcript routes to the expected tool with the expected arguments, compared after normalising number words and plurals, scored by the shipped deterministic router. `intent: null` means no tool was correct.",
      wake: `Wake-word false accepts = background audio that triggered the wake phrase gate (confidence ≥ 0.78) during ${MIN_WAKE_AMBIENT_MINUTES}+ minutes of ambient monitoring. The rate is reported per hour of ambient audio; below the minimum the raw counts stay visible and the rate is withheld.`,
      samples: "Every value carries its sample count. A condition or room under the minimum reports withheld rather than a percentage; a room that was never spoken reports not run.",
    },
    conditions,
    rooms,
    headline,
    wake: {
      performed: Boolean(performed && wake.performed),
      phrase: wake.phrase ?? "",
      ambientMinutes: wakeMinutes,
      falseAccepts: Number(wake.falseAccepts) || 0,
      ratePerHour: wakeRate,
      reported: wakeReportable,
      reason: wakeReason,
    },
    muteRelease: {
      checks: muteRelease,
      pass: muteRelease.filter((row) => row.result === "pass").length,
      fail: muteRelease.filter((row) => row.result === "fail").length,
      notRun: muteRelease.filter((row) => row.result === "not-run").length,
    },
    accessibility: {
      screenReader: {
        result: results.accessibility.screenReader.result,
        at: results.accessibility.screenReader.at ?? "",
        notes: results.accessibility.screenReader.notes ?? "",
      },
      reducedMotion: {
        result: results.accessibility.reducedMotion.result,
        notes: results.accessibility.reducedMotion.notes ?? "",
      },
    },
    misses,
    corpusErrors,
    totals: { samples: totals.samples, referenceWords: totals.words, errors: totals.errors },
    elapsedMs: Date.now() - started,
  };
}

/** `not run` is different from `withheld`: nothing was spoken versus too little. */
const scoreCell = (row) => (row.value !== null ? pct(row.value) : row.samples === 0 ? "not run" : "withheld");

export function renderVoiceHardware(report) {
  const deviceLines = report.device
    ? [
        "| Field | Value |",
        "|---|---|",
        `| Date | ${cell(report.device.date)} |`,
        `| Operating system | ${cell(report.device.os)}${report.device.osBuild ? ` (build ${cell(report.device.osBuild)})` : ""} |`,
        `| Node | ${cell(report.device.node)} |`,
        `| Recognizer | ${cell(report.device.recognizer.culture)} — ${cell(report.device.recognizer.description)} |`,
        `| Microphone | ${cell(report.device.microphone)} |`,
        ...ROOMS.map((room) => `| Room: ${room} | ${cell(report.device.rooms?.[room] ?? "not recorded")} |`),
        "",
      ]
    : ["Withheld — no run recorded: no device, recognizer, microphone or room condition was ever observed for this report.", ""];

  const headlineText = report.headline.reported
    ? `word error rate ${pct(report.headline.wer)} and command accuracy ${pct(report.headline.commandAccuracy)} over ${report.headline.samples} spoken utterances (n=${report.headline.samples})`
    : report.headline.reason;

  const wake = report.wake;
  const wakeText = wake.reported
    ? `${wake.falseAccepts} false accept${wake.falseAccepts === 1 ? "" : "s"} over ${wake.ambientMinutes} ambient minutes — ${wake.ratePerHour} per hour (n=${wake.ambientMinutes} min, phrase "${wake.phrase}")`
    : wake.performed
      ? `withheld — ${wake.ambientMinutes} ambient minute${wake.ambientMinutes === 1 ? "" : "s"} below the ${MIN_WAKE_AMBIENT_MINUTES}-minute minimum. Raw counts (not a rate): ${wake.falseAccepts} false accept${wake.falseAccepts === 1 ? "" : "s"} over ${wake.ambientMinutes} minutes`
      : "withheld — no ambient monitor ran";

  const screen = report.accessibility.screenReader;
  const motion = report.accessibility.reducedMotion;

  return [
    "# Voice hardware acceptance — Windows host, corpus v1",
    "",
    report.performed
      ? `**Run:** ${report.device.date} · ${report.device.os} · recognizer ${report.device.recognizer.culture} · ${report.totals.samples} spoken utterances · status: run`
      : `**Status:** not run — ${(report.note || "no physical-microphone acceptance run has been recorded").replace(/\.$/, "")}. Every number below is withheld, not estimated: a percentage without a microphone behind it is the exact claim this report exists to prevent.`,
    `**Corpus:** \`${report.corpus}\` v${report.corpusVersion} — the same utterances as docs/SPEECH-BASELINE-V1.md, spoken aloud instead of authored as text. Licence CC0-1.0.`,
    "",
    ...Object.values(report.definitions).map((text) => `- ${text}`),
    "",
    "## Device, recognizer and room conditions",
    "",
    ...deviceLines,
    "## Speech accuracy on spoken utterances",
    "",
    `**Headline:** ${headlineText}.`,
    "",
    "| Condition | Spoken (n) | WER | Command accuracy |",
    "|---|---:|---:|---:|",
    ...Object.entries(report.conditions).map(([name, row]) =>
      `| ${name} | ${row.samples} | ${scoreCell(row.wer)} | ${scoreCell(row.commandAccuracy)} |`),
    "",
    "| Room | Spoken (n) | WER | Command accuracy |",
    "|---|---:|---:|---:|",
    ...Object.entries(report.rooms).map(([name, row]) =>
      `| ${name} | ${row.samples} | ${scoreCell(row.wer)} | ${scoreCell(row.commandAccuracy)} |`),
    "",
    report.misses.length ? "## Command misses (the recognizer heard a different command)" : "## Command misses",
    "",
    report.misses.length
      ? "| Utterance | Condition | Room | Wanted | Heard | Transcript |\n|---|---|---|---|---|---|\n" +
        report.misses.map((miss) =>
          `| ${cell(miss.id)} | ${cell(miss.condition)} | ${cell(miss.room)} | ${cell(describe(miss.expected, miss.expectedArgs))} | ${cell(describe(miss.got, miss.gotArgs))} | ${cell(miss.said) || "(nothing)"} |`).join("\n")
      : "None recorded.",
    "",
    "## Wake-word false accepts over ambient audio",
    "",
    `**Rate:** ${wakeText}.`,
    "",
    "## Mute and release behaviour",
    "",
    "Tester-recorded against the running product — an observation, not an instrumented measurement.",
    "",
    "| Check | Result | Notes |",
    "|---|---|---|",
    ...report.muteRelease.checks.map((row) => `| ${cell(row.check)} | ${row.result} | ${cell(row.notes)} |`),
    "",
    `Recorded: ${report.muteRelease.pass} pass · ${report.muteRelease.fail} fail · ${report.muteRelease.notRun} not run.`,
    "",
    "## Screen reader and reduced motion",
    "",
    "| Check | Result | Notes |",
    "|---|---|---|",
    `| screen reader (widget pass) | ${screen.result} | ${cell(screen.at ? `${screen.at}${screen.notes ? ` — ${screen.notes}` : ""}` : screen.notes || "not run")} |`,
    `| reduced motion (OS or in-app) | ${motion.result} | ${cell(motion.notes || "not run")} |`,
    "",
    "## What was measured, and what was not",
    "",
    `- **Measured:** ${report.scope.performed}`,
    `- **Not measured:** ${report.scope.notPerformed}`,
    "",
    report.corpusErrors.length
      ? "## Corpus expectations the router cannot satisfy\n\n```json\n" + JSON.stringify(report.corpusErrors, null, 2) + "\n```"
      : "Every reference transcript routes as the corpus expects.",
    "",
    "This report is the hardware half of docs/SPEECH-BASELINE-V1.md, not a replacement for it: the synthetic numbers stay published next to these, never swapped out. Capture on a Windows 10/11 machine with `npm run desktop:voice-hardware`, then re-run `node scripts/evaluate-voice-hardware.js`. No audio file is written by the capture; only recognized text reaches this report.",
    "",
    "<!-- Generated by `node scripts/evaluate-voice-hardware.js`. Do not edit by hand: the test suite compares this file with the runner's output, so a stale number fails the build rather than sitting here looking measured. -->",
    "",
  ].join("\n");
}

/* ──────────────────────── status, for `npm run health` ──────────────────── */

/**
 * Facts a diagnostics screen can print without pretending to a percentage:
 * whether a run exists, how many trials it holds, and whether the committed
 * report still matches what the runner produces. Offline, deterministic, no
 * microphone — the microphone lives on the Windows capture side.
 */
export async function voiceHardwareBaseline() {
  const report = await evaluateVoiceHardware();
  const committed = await readFile(BASELINE_DOC, "utf8").catch(() => null);
  const rendered = renderVoiceHardware(report);
  return {
    kind: report.kind,
    performed: report.performed,
    status: report.status,
    trials: report.totals.samples,
    conditions: Object.fromEntries(Object.entries(report.conditions).map(([name, row]) => [name, row.samples])),
    rooms: Object.fromEntries(Object.entries(report.rooms).map(([name, row]) => [name, row.samples])),
    headline: report.headline.reported
      ? { reported: true, wer: report.headline.wer, commandAccuracy: report.headline.commandAccuracy, samples: report.headline.samples }
      : { reported: false, reason: report.headline.reason },
    wake: report.wake,
    muteRelease: { pass: report.muteRelease.pass, fail: report.muteRelease.fail, notRun: report.muteRelease.notRun },
    accessibility: {
      screenReader: report.accessibility.screenReader.result,
      reducedMotion: report.accessibility.reducedMotion.result,
    },
    baseline: committed === null ? "missing" : committed.trimEnd() === rendered.trimEnd() ? "current" : "stale",
    physicalMicrophone: report.performed,
  };
}

/* ─────────────────────────────────── CLI ───────────────────────────────── */

/**
 * The two flags this command accepts. Keep them in one place so the help text
 * and the parser cannot drift apart.
 */
const CLI_FLAGS = Object.freeze(["--help", "-h", "--json"]);

/**
 * What a contributor needs before running the command: what it scores, where
 * the results come from, and the separate command that produces them. A
 * contributor should be able to discover all of this without running the
 * evaluation.
 */
export function printHelp() {
  return `Usage: npm run speech:hardware [options]
       node scripts/evaluate-voice-hardware.js [options]

Score the physical-microphone acceptance report (docs/VOICE-HARDWARE-V1.md)
the same way the synthetic corpus is scored, and print it.

This command only evaluates existing observations: it reads the capture file
written by the Windows capture (test-fixtures/voice-hardware/v1/results.json)
and never opens a microphone itself. Capture one first with:

  npm run desktop:voice-hardware -- --room quiet
  npm run desktop:voice-hardware -- --room kitchen-noise --wake 60

Options:
  --json          Output the report as JSON instead of the default Markdown
  -h, --help      Show this help message and exit

Examples:
  node scripts/evaluate-voice-hardware.js
  node scripts/evaluate-voice-hardware.js --json
  npm run speech:hardware`;
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("evaluate-voice-hardware.js");
if (invokedDirectly) {
  const argv = process.argv.slice(2);
  const help = argv.some((flag) => CLI_FLAGS.includes(flag) && (flag === "--help" || flag === "-h"));
  try {
    if (help) {
      console.log(printHelp());
      process.exit(0);
    }
    const json = CLI_FLAGS.includes("--json") && argv.includes("--json");
    const report = await evaluateVoiceHardware();
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      // A plain run regenerates the committed report (#462): the command the
      // docs name must leave docs/VOICE-HARDWARE-V1.md fresh, not just print.
      const rendered = renderVoiceHardware(report);
      await writeFile(BASELINE_DOC, rendered.endsWith("\n") ? rendered : `${rendered}\n`);
      console.log(rendered);
    }
    process.exit(report.corpusErrors.length ? 1 : 0);
  } catch (err) {
    console.error(`evaluate-voice-hardware: ${err.message}`);
    process.exit(2);
  }
}
