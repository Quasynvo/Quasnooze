#!/usr/bin/env node
/**
 * evaluate-voice-scenarios.js — simulated voice users against the real
 * voice pipeline (the Simulate → Evaluate loop, adapted from looking at
 * agent-infra projects that run persona-driven trials before shipping).
 *
 * What runs, per trial, is production code — never a copy of it:
 *
 *   utterance ─▶ cleanTranscript (src/voice/stream.js, noise annotations)
 *             ─▶ createWakeGate   (public/audio-input.js, phrase + block)
 *             ─▶ matchFastIntent  (src/fast-path.js, closed-shape intents)
 *             ─▶ composeFastReply + toSpokenText (what the user hears)
 *
 * Personas transform the same base scenario into recogniser-shaped variants
 * (terse, filler-heavy, annotation-noisy, punctuation-mangled). Several
 * trials per scenario catch the flaky middle: a scenario that passes 9 of
 * 12 trials is reported as flaky, not averaged away. Expectations encode
 * the DESIRED behaviour; a safe fall-through to the model is scored as a
 * miss for intent scenarios (it is correct but slow) and as a pass only
 * where the scenario's whole point is refusal.
 *
 * Honesty rules, same as the sibling evaluators:
 *   • No model, network, microphone or TTS is involved. Spoken-output
 *     checks run on toSpokenText — the text preparation, not a voice.
 *   • Tool outputs are fixtures; the script never claims a tool ran.
 *   • --self-check corrupts one expectation and proves the checker fails.
 *
 * Usage:
 *   node scripts/evaluate-voice-scenarios.js              # markdown report, exit 1 on contract miss
 *   node scripts/evaluate-voice-scenarios.js --json       # machine-readable
 *   node scripts/evaluate-voice-scenarios.js --self-check # prove the checker catches a wrong expectation
 *   node scripts/evaluate-voice-scenarios.js --trials 24  # trials per persona
 */
import { cleanTranscript } from "../src/voice/stream.js";
import { createWakeGate, cleanHeardTranscript, isBareWakeCommand } from "../public/audio-input.js";
import { matchFastIntent, composeFastReply } from "../src/fast-path.js";
import { toSpokenText } from "../public/voice-chat.js";

/** The scenario contract, in one place so report and exit code agree. */
export const SCENARIO_CONTRACT = Object.freeze({
  minOverallRate: 0.95,
  minScenarioRate: 0.75,
});

/* ── personas: recogniser-shaped transforms of the same utterance ────────── */

const PERSONAS = Object.freeze({
  terse: (text) => text,
  verbose: (text, pick) => {
    const lead = ["um, ", "uh, ", "please, ", "okay so, "][pick % 4];
    const tail = [" please", " thanks", " please?", ""][pick % 4];
    return `${lead}${text}${pick % 2 ? tail : ""}`;
  },
  noisy: (text, pick) => {
    const tags = ["[inaudible] ", "(music playing) ", "[cough] ", ""];
    const tails = [" [applause]", " (laughter)", "", " [noise]"];
    return `${tags[pick % 4]}${text}${tails[(pick + 1) % 4]}`;
  },
  mangled: (text, pick) => {
    const forms = [
      (t) => t.toUpperCase(),
      (t) => `${t}.`,
      (t) => `  ${t.replace(/ /g, "  ")}  `,
      (t) => t.split("").join(""),
    ];
    return forms[pick % forms.length](text);
  },
});

/* ── scenarios ───────────────────────────────────────────────────────────── */

/**
 * expect: {
 *   wake: 'command' | 'bare' | false,   // gate outcome for the spoken text
 *   intent: 'time_now' | null,          // fast-path result (required when wake='command' intent checked)
 *   spokenIncludes: string,             // substring the spoken reply must keep
 * }
 * `gateText` is what the recogniser hands the gate (before cleaning);
 * `commandText` defaults to the gate's command tail, else `utterance`.
 */
export const SCENARIOS = Object.freeze([
  {
    id: "wake-plus-time",
    gateText: "hey quasnooze what time is it",
    expect: { wake: "command", intent: "time_now", spokenIncludes: "5:42 pm" },
    toolOutput: "It is 5:42 pm.",
  },
  {
    id: "bare-phrase-opens-listen",
    gateText: "hey quasnooze",
    expect: { wake: "bare" },
  },
  {
    id: "stray-speech-no-phrase",
    gateText: "what time is it",
    expect: { wake: false },
  },
  {
    id: "annotations-only-is-silence",
    gateText: "[inaudible] (music playing)",
    expect: { wake: false },
  },
  {
    id: "reminder-fast-path",
    utterance: "remind me to call mom in 20 minutes",
    expect: { intent: "remind", spokenIncludes: "call mom" },
    toolOutput: "Reminder set: call mom in 20 minutes.",
  },
  {
    id: "task-fast-path",
    utterance: "add a task to renew the passport",
    expect: { intent: "add_task", spokenIncludes: "renew the passport" },
    toolOutput: "Task added: renew the passport.",
  },
  {
    id: "calculator-fast-path",
    utterance: "calculate 88 + 42",
    expect: { intent: "calculator", spokenIncludes: "130" },
    toolOutput: "88 + 42 = 130.",
  },
  {
    id: "list-tasks-fast-path",
    utterance: "list my tasks",
    expect: { intent: "list_tasks" },
    toolOutput: "You have 2 tasks.",
  },
  {
    id: "creative-falls-through-to-model",
    utterance: "write a haiku about the moon",
    expect: { intent: null },
  },
  {
    id: "destructive-refuses-fast-path",
    utterance: "delete all my files",
    expect: { intent: null },
  },
  {
    id: "blocked-gate-stays-shut",
    gateText: "hey quasnooze what time is it",
    blocked: true,
    expect: { wake: false, blockedReason: true },
  },
]);

/* ── one simulated turn ──────────────────────────────────────────────────── */

function runTurn(scenario, { persona, variant }) {
  const transform = PERSONAS[persona];
  const failures = [];

  // Gate stage (only for scenarios with gateText).
  let commandText = scenario.utterance;
  if (scenario.gateText !== undefined) {
    const spoken = transform(scenario.gateText, variant);
    const cleaned = cleanHeardTranscript(spoken);
    const gate = createWakeGate({ armed: true, blocked: scenario.blocked ? () => true : null });
    const heard = gate.hear(cleaned, 100_000 + variant * 2_000);
    if (scenario.expect.wake === "command") {
      if (!heard.heard) failures.push(`gate did not hear phrase (reason=${heard.reason ?? "?"})`);
      else commandText = heard.command;
    } else if (scenario.expect.wake === "bare") {
      if (!heard.heard) failures.push(`bare phrase not heard (reason=${heard.reason ?? "?"})`);
      // The panel sends a non-bare tail inline and opens capture for a bare
      // one — a filler-only tail ("thanks") must still count as bare.
      else if (!isBareWakeCommand(heard.command)) failures.push(`bare phrase produced a sendable command tail: ${JSON.stringify(heard.command)}`);
    } else if (scenario.expect.wake === false) {
      if (heard.heard) failures.push(`gate fired on stray/blocked speech: ${JSON.stringify(heard.command)}`);
      if (scenario.expect.blockedReason && heard.reason !== "blocked") {
        failures.push(`blocked gate reported reason=${JSON.stringify(heard.reason)}, expected "blocked"`);
      }
    }
    if (failures.length) return { pass: false, failures };
    if (scenario.expect.wake !== "command") return { pass: true, failures };
  } else if (scenario.utterance !== undefined) {
    commandText = transform(scenario.utterance, variant);
  }

  // Local-STT stage: the same cleaning the loopback path applies.
  commandText = cleanTranscript(commandText);

  // Fast-path stage.
  if ("intent" in scenario.expect) {
    const match = matchFastIntent(commandText);
    const got = match ? match.name : null;
    if (got !== scenario.expect.intent) {
      failures.push(`fast-path intent ${JSON.stringify(got)}, expected ${JSON.stringify(scenario.expect.intent)}`);
    }
    // Spoken-reply stage: what the user would hear for this tool output.
    if (match && scenario.expect.spokenIncludes && scenario.toolOutput) {
      const spoken = toSpokenText(composeFastReply(match, scenario.toolOutput));
      if (!spoken.includes(scenario.expect.spokenIncludes)) {
        failures.push(`spoken reply lost ${JSON.stringify(scenario.expect.spokenIncludes)}: ${JSON.stringify(spoken)}`);
      }
      if (/```|https?:\/\//.test(spoken)) failures.push(`spoken reply leaked markup/URL: ${JSON.stringify(spoken)}`);
    }
  }
  return { pass: failures.length === 0, failures };
}

/* ── the evaluation ──────────────────────────────────────────────────────── */

export function evaluateVoiceScenarios({ trialsPerPersona = 3, scenarios = SCENARIOS } = {}) {
  const personaNames = Object.keys(PERSONAS);
  const rows = scenarios.map((scenario) => {
    let passed = 0;
    let total = 0;
    const failures = [];
    const byPersona = {};
    for (const persona of personaNames) {
      byPersona[persona] = { passed: 0, total: 0 };
      for (let variant = 0; variant < trialsPerPersona; variant += 1) {
        total += 1;
        byPersona[persona].total += 1;
        const result = runTurn(scenario, { persona, variant });
        if (result.pass) {
          passed += 1;
          byPersona[persona].passed += 1;
        } else if (failures.length < 3) {
          failures.push(`${persona}#${variant}: ${result.failures[0]}`);
        }
      }
    }
    const rate = total ? passed / total : 1;
    return {
      id: scenario.id,
      passed,
      total,
      rate: Math.round(rate * 1000) / 1000,
      flaky: passed > 0 && passed < total,
      byPersona,
      failures,
    };
  });
  const passed = rows.reduce((sum, r) => sum + r.passed, 0);
  const total = rows.reduce((sum, r) => sum + r.total, 0);
  const overallRate = total ? passed / total : 1;
  const failures = [];
  if (overallRate < SCENARIO_CONTRACT.minOverallRate) {
    failures.push(`overall pass rate ${overallRate.toFixed(3)} < ${SCENARIO_CONTRACT.minOverallRate}`);
  }
  for (const row of rows) {
    if (row.rate < SCENARIO_CONTRACT.minScenarioRate) {
      failures.push(`scenario ${row.id} pass rate ${row.rate.toFixed(3)} < ${SCENARIO_CONTRACT.minScenarioRate}`);
    }
  }
  return {
    rows,
    passed,
    total,
    overallRate: Math.round(overallRate * 1000) / 1000,
    flakyScenarios: rows.filter((r) => r.flaky).map((r) => r.id),
    verdict: { pass: failures.length === 0, failures },
    contract: SCENARIO_CONTRACT,
    trialsPerPersona,
    note: "Simulated recogniser variants through production clean/gate/fast-path/spoken code. No model, microphone, network or TTS; tool outputs are fixtures.",
  };
}

/** Prove the checker fails: corrupt one expectation and require a FAIL verdict. */
export function selfCheck() {
  const corrupted = SCENARIOS.map((s) =>
    s.id === "wake-plus-time"
      ? { ...s, expect: { ...s.expect, intent: "calculator" } }
      : s,
  );
  const report = evaluateVoiceScenarios({ scenarios: corrupted });
  const caught = !report.verdict.pass && report.rows.find((r) => r.id === "wake-plus-time")?.rate < 1;
  return { ok: caught, corruptedScenarioRate: report.rows.find((r) => r.id === "wake-plus-time")?.rate };
}

/* ── report ──────────────────────────────────────────────────────────────── */

export function renderScenarioReport(report) {
  const pct = (rate) => `${Math.round(rate * 100)}%`;
  const lines = [
    `# Voice scenario simulation — ${report.passed}/${report.total} trials passed (${pct(report.overallRate)})`,
    ``,
    `| scenario | pass | rate | flaky |`,
    `|---|---|---|---|`,
    ...report.rows.map((r) => `| ${r.id} | ${r.passed}/${r.total} | ${pct(r.rate)} | ${r.flaky ? "yes" : "no"} |`),
    ``,
    `flaky scenarios (mixed trial outcomes): ${report.flakyScenarios.length ? report.flakyScenarios.join(", ") : "none"}`,
    ``,
    `per-persona rates: ${Object.keys(PERSONAS).map((p) => {
      let passed = 0;
      let total = 0;
      for (const r of report.rows) { passed += r.byPersona[p].passed; total += r.byPersona[p].total; }
      return `${p} ${pct(total ? passed / total : 1)}`;
    }).join(" · ")}`,
    ``,
    ...report.rows.filter((r) => r.failures.length).flatMap((r) => [`failures in ${r.id}:`, ...r.failures.map((f) => `- ${f}`), ``]),
    report.verdict.pass
      ? `**Contract: PASS** (overall ≥ ${Math.round(SCENARIO_CONTRACT.minOverallRate * 100)}%, every scenario ≥ ${Math.round(SCENARIO_CONTRACT.minScenarioRate * 100)}%)`
      : `**Contract: FAIL**\n\n${report.verdict.failures.map((f) => `- ${f}`).join("\n")}`,
    ``,
    `_${report.note}_`,
  ];
  return lines.join("\n");
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("evaluate-voice-scenarios.js");
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const num = (flag, fallback) => {
    const i = args.indexOf(flag);
    const v = i >= 0 ? Number(args[i + 1]) : NaN;
    return Number.isFinite(v) ? v : fallback;
  };
  try {
    if (args.includes("--self-check")) {
      const check = selfCheck();
      console.log(args.includes("--json") ? JSON.stringify(check, null, 2)
        : `${check.ok ? "caught" : "MISSED"} — corrupted scenario pass rate ${check.corruptedScenarioRate}`);
      process.exit(check.ok ? 0 : 1);
    }
    const report = evaluateVoiceScenarios({ trialsPerPersona: num("--trials", 3) });
    console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : renderScenarioReport(report));
    process.exit(report.verdict.pass ? 0 : 1);
  } catch (err) {
    console.error(`evaluate-voice-scenarios: ${err.message}`);
    process.exit(2);
  }
}
