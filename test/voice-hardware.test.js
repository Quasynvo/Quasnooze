/**
 * voice-hardware.test.js — the physical-microphone acceptance report is a
 * claim, and claims get tested (issue #161).
 *
 * docs/SPEECH-BASELINE-V1.md proves its numbers by regenerating them from an
 * authored corpus. This suite does the same for the hardware half, plus the
 * rules that make an *unperformed* run honest:
 *
 *   • the committed docs/VOICE-HARDWARE-V1.md is the runner's own output;
 *   • a not-run fixture renders with no percentage anywhere — not a placeholder;
 *   • a condition or room under the sample minimum reports withheld, never a
 *     number, and the headline withholds with it;
 *   • the wake-word false-accept rate needs a full hour of ambient audio or
 *     the rate is withheld while the raw counts stay visible;
 *   • a malformed results file is refused instead of rendered;
 *   • README quotes the hardware line next to the synthetic ones, never
 *     instead of them;
 *   • the Windows capture harness is wired in and refuses other platforms
 *     without opening a microphone.
 */
import test from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

import {
  evaluateVoiceHardware,
  renderVoiceHardware,
  voiceHardwareBaseline,
  printHelp,
  ROOMS,
  MIN_WAKE_AMBIENT_MINUTES,
  MUTE_RELEASE_CHECKS,
} from "../scripts/evaluate-voice-hardware.js";
import { MIN_CONDITION_SAMPLES, CONDITIONS } from "../scripts/evaluate-speech.js";

const fixture = JSON.parse(await readFile(new URL("../test-fixtures/voice-hardware/v1/results.json", import.meta.url), "utf8"));
const corpus = JSON.parse(await readFile(new URL("../test-fixtures/speech/v1/corpus.json", import.meta.url), "utf8"));

/**
 * A full performed run: every utterance spoken once, alternating rooms, heard
 * as the synthetic hypothesis — so the same scorer must reproduce the
 * synthetic corpus's per-condition numbers exactly.
 */
function performedFixture(overrides = {}) {
  return {
    kind: "quasnooze-voice-hardware",
    schemaVersion: 1,
    corpusVersion: 1,
    performed: true,
    status: "run",
    note: "",
    device: {
      date: "2026-12-20",
      os: "Windows 11 Pro",
      osBuild: "26100.2605",
      node: "v22.22.3",
      recognizer: { culture: "en-US", description: "Microsoft Speech Recognizer 11" },
      microphone: "Test Microphone (Windows default)",
      rooms: { quiet: "living room, no fan", "kitchen-noise": "extractor fan running" },
    },
    trials: corpus.utterances.map((u, i) => ({
      id: u.id,
      room: i % 2 === 0 ? "quiet" : "kitchen-noise",
      heard: u.hypothesis,
    })),
    wakeWord: { performed: true, phrase: "hey quasnooze", ambientMinutes: 62.5, falseAccepts: 1 },
    muteRelease: MUTE_RELEASE_CHECKS.map((check) => ({ check, result: "pass", notes: "" })),
    accessibility: {
      screenReader: { result: "pass", at: "NVDA 2025.3", notes: "dialogs announced" },
      reducedMotion: { result: "pass", notes: "OS preference respected" },
    },
    ...overrides,
  };
}

const report = await evaluateVoiceHardware();

/* ─────────────────────────── the committed baseline ─────────────────────── */

test("the committed report is the runner's own output, not prose someone typed", async () => {
  const committed = await readFile(new URL("../docs/VOICE-HARDWARE-V1.md", import.meta.url), "utf8");
  assert.equal(
    committed.trimEnd(),
    renderVoiceHardware(report).trimEnd(),
    "docs/VOICE-HARDWARE-V1.md is stale — regenerate it with `npm run speech:hardware`",
  );
  const status = await voiceHardwareBaseline();
  assert.equal(status.baseline, "current");
});

test("the shipped fixture is the not-run bootstrap", () => {
  assert.equal(fixture.kind, "quasnooze-voice-hardware");
  assert.equal(fixture.schemaVersion, 1);
  assert.equal(fixture.corpusVersion, 1);
  assert.equal(fixture.performed, false);
  assert.equal(fixture.status, "not-run");
  assert.deepEqual(fixture.trials, []);
  assert.equal(fixture.device, null);
  assert.equal(fixture.wakeWord.performed, false);
});

/* ───────────────────────── an unperformed run publishes nothing ─────────── */

test("the bootstrap report claims nothing: no run, no percentage", () => {
  assert.equal(report.performed, false);
  assert.equal(report.headline.reported, false);
  assert.match(report.headline.reason, /has not been performed/);
  const markdown = renderVoiceHardware(report);
  assert.match(markdown, /\*\*Status:\*\* not run/);
  assert.doesNotMatch(markdown, /%/, "the not-run report must not contain a single percentage");
  for (const condition of CONDITIONS) {
    assert.equal(report.conditions[condition].samples, 0);
    assert.match(markdown, new RegExp(`\\| ${condition} \\| 0 \\| not run \\| not run \\|`));
  }
  for (const room of ROOMS) {
    assert.equal(report.rooms[room].samples, 0);
    assert.match(markdown, new RegExp(`\\| ${room} \\| 0 \\| not run \\| not run \\|`));
  }
  assert.equal(report.wake.performed, false);
  assert.equal(report.wake.reported, false);
  assert.equal(report.wake.ratePerHour, null);
  for (const row of report.muteRelease.checks) assert.equal(row.result, "not-run");
  assert.equal(report.accessibility.screenReader.result, "not-run");
  assert.equal(report.accessibility.reducedMotion.result, "not-run");
  assert.equal(report.device, null);
  assert.match(markdown, /Withheld — no run recorded/);
});

test("the health status reports not-run honestly, next to the synthetic baseline", async () => {
  const status = await voiceHardwareBaseline();
  assert.equal(status.kind, "quasnooze-voice-hardware");
  assert.equal(status.performed, false);
  assert.equal(status.status, "not-run");
  assert.equal(status.physicalMicrophone, false, "health must not claim a microphone was measured");
  assert.equal(status.trials, 0);
  assert.equal(status.headline.reported, false);
  assert.equal(status.wake.reported, false);
  assert.equal(status.baseline, "current");
  for (const condition of CONDITIONS) assert.equal(status.conditions[condition], 0);
  for (const room of ROOMS) assert.equal(status.rooms[room], 0);
});

test("the runner is deterministic: two runs produce the same report", async () => {
  const again = await evaluateVoiceHardware();
  assert.deepEqual(again.conditions, report.conditions);
  assert.deepEqual(again.rooms, report.rooms);
  assert.deepEqual(again.headline, report.headline);
  assert.deepEqual(again.wake, report.wake);
});

/* ─────────────────────────── a performed run ─────────────────────────────── */

test("a recorded run reports device, recognizer, room conditions and per-condition numbers with n", async () => {
  const full = await evaluateVoiceHardware({ results: performedFixture() });
  assert.equal(full.performed, true);
  assert.equal(full.headline.reported, true);
  assert.equal(full.headline.samples, corpus.utterances.length);

  const markdown = renderVoiceHardware(full);
  // Device, recognizer, room conditions — the report acceptance asks for.
  assert.match(markdown, /\| Date \| 2026-12-20 \|/);
  assert.match(markdown, /\| Recognizer \| en-US — Microsoft Speech Recognizer 11 \|/);
  assert.match(markdown, /\| Microphone \| Test Microphone \(Windows default\) \|/);
  assert.match(markdown, /\| Room: quiet \| living room, no fan \|/);
  assert.match(markdown, /\| Room: kitchen-noise \| extractor fan running \|/);
  assert.match(markdown, /\*\*Headline:\*\* word error rate [\d.]+% and command accuracy [\d.]+% over 48 spoken utterances \(n=48\)/);

  // The same scorer as the synthetic corpus: heard=hypothesis reproduces its
  // per-condition numbers, which is how we know the two reports are comparable.
  assert.equal(full.conditions.clean.commandAccuracy.value, 1);
  assert.equal(full.conditions.accented.commandAccuracy.value, 0.75);
  // 0.75 since edge-filler stripping landed in the fast-path normaliser
  // ("um, … please" now routes instead of falling through); was 0.6667.
  assert.equal(full.conditions.noisy.commandAccuracy.value, 0.75);
  assert.equal(full.conditions["numbers-names"].commandAccuracy.value, 0.7);
  for (const condition of CONDITIONS) {
    const row = full.conditions[condition];
    assert.ok(row.samples >= MIN_CONDITION_SAMPLES, `${condition} below the minimum in a full run`);
    assert.equal(typeof row.wer.value, "number");
    assert.equal(typeof row.commandAccuracy.value, "number");
    assert.match(markdown, new RegExp(`\\| ${condition} \\| ${row.samples} \\| [\\d.]+% \\| [\\d.]+% \\|`));
  }
  for (const room of ROOMS) {
    const row = full.rooms[room];
    assert.ok(row.samples >= MIN_CONDITION_SAMPLES);
    assert.match(markdown, new RegExp(`\\| ${room} \\| ${row.samples} \\| [\\d.]+% \\| [\\d.]+% \\|`));
  }

  // Wake, mute/release and accessibility sections all present with observations.
  assert.equal(full.wake.reported, true);
  assert.match(markdown, /1 false accept over 62\.5 ambient minutes — 0\.96 per hour \(n=62\.5 min, phrase "hey quasnooze"\)/);
  assert.equal(full.muteRelease.pass, MUTE_RELEASE_CHECKS.length);
  assert.match(markdown, /\| mute releases recognition \| pass \|/);
  assert.match(markdown, /\| screen reader \(widget pass\) \| pass \| NVDA 2025\.3 — dialogs announced \|/);
  assert.match(markdown, /\| reduced motion \(OS or in-app\) \| pass \| OS preference respected \|/);
  // Command misses are named, like the synthetic report names them.
  assert.ok(full.misses.length > 0, "a run over the authored hypotheses must reproduce the synthetic misses");
  assert.equal(full.corpusErrors.length, 0);
});

test("hearing the references exactly scores a perfect run — the scorer is the shipped one", async () => {
  const perfect = await evaluateVoiceHardware({
    results: performedFixture({ trials: corpus.utterances.map((u) => ({ id: u.id, room: "quiet", heard: u.reference })) }),
  });
  assert.equal(perfect.misses.length, 0);
  assert.equal(perfect.corpusErrors.length, 0);
  assert.equal(perfect.conditions.clean.wer.value, 0);
  assert.equal(perfect.conditions.clean.commandAccuracy.value, 1);
});

/* ─────────────────────────── the withholding rules ───────────────────────── */

test("a condition under the minimum reports withheld, not a percentage", async () => {
  const thinTrials = performedFixture().trials.slice(0, MIN_CONDITION_SAMPLES - 4);
  const thin = await evaluateVoiceHardware({
    results: performedFixture({
      trials: thinTrials,
      wakeWord: { performed: false, phrase: "hey quasnooze", ambientMinutes: 0, falseAccepts: 0 },
    }),
  });
  const row = thin.conditions.clean;
  assert.equal(row.samples, MIN_CONDITION_SAMPLES - 4);
  assert.equal(row.reportable, false);
  assert.equal(row.wer.value, null);
  assert.equal(row.commandAccuracy.value, null);
  assert.match(row.wer.reason, /withheld/i);
  assert.match(row.wer.reason, /below the 8-sample minimum/);

  const markdown = renderVoiceHardware(thin);
  assert.match(markdown, new RegExp(`\\| clean \\| ${MIN_CONDITION_SAMPLES - 4} \\| withheld \\| withheld \\|`));
  assert.doesNotMatch(markdown, /%/, "an under-sampled run must publish no percentage at all");
  assert.equal(thin.headline.reported, false);
  assert.match(thin.headline.reason, /below the 8-sample minimum/);
});

test("a room that was never spoken withholds the headline instead of scoring zero", async () => {
  const quietOnly = performedFixture().trials.map((trial) => ({ ...trial, room: "quiet" }));
  const partial = await evaluateVoiceHardware({ results: performedFixture({ trials: quietOnly }) });
  assert.equal(partial.rooms.quiet.samples, corpus.utterances.length);
  assert.equal(partial.rooms["kitchen-noise"].samples, 0);
  assert.equal(partial.headline.reported, false);
  assert.match(partial.headline.reason, /kitchen-noise/);
  const markdown = renderVoiceHardware(partial);
  assert.match(markdown, /\| kitchen-noise \| 0 \| not run \| not run \|/);
  assert.doesNotMatch(markdown, /\*\*Headline:\*\* word error rate/);
  // The quiet room still reports its own numbers — with n.
  assert.match(markdown, /\| quiet \| 48 \| [\d.]+% \| [\d.]+% \|/);
});

test("the wake-word rate needs a full hour of ambient audio; raw counts stay visible", async () => {
  assert.equal(MIN_WAKE_AMBIENT_MINUTES, 60);
  const short = await evaluateVoiceHardware({
    results: performedFixture({ wakeWord: { performed: true, phrase: "hey quasnooze", ambientMinutes: 10, falseAccepts: 2 } }),
  });
  assert.equal(short.wake.reported, false);
  assert.equal(short.wake.ratePerHour, null);
  assert.equal(short.wake.falseAccepts, 2, "the raw count is not a rate and stays visible");
  assert.equal(short.wake.ambientMinutes, 10);
  assert.match(renderVoiceHardware(short), /withheld — 10 ambient minutes below the 60-minute minimum\. Raw counts \(not a rate\): 2 false accepts over 10 minutes/);

  const fullHour = await evaluateVoiceHardware({
    results: performedFixture({ wakeWord: { performed: true, phrase: "hey quasnooze", ambientMinutes: 60, falseAccepts: 3 } }),
  });
  assert.equal(fullHour.wake.reported, true);
  assert.equal(fullHour.wake.ratePerHour, 3);
  assert.match(renderVoiceHardware(fullHour), /3 false accepts over 60 ambient minutes — 3 per hour \(n=60 min/);
});

/* ─────────────────────────── malformed captures ──────────────────────────── */

test("a malformed results file is refused instead of rendered", async () => {
  const base = () => performedFixture();
  await assert.rejects(evaluateVoiceHardware({ results: { ...base(), kind: "something-else" } }), /kind/);
  await assert.rejects(evaluateVoiceHardware({ results: { ...base(), schemaVersion: 2 } }), /schemaVersion/);
  await assert.rejects(evaluateVoiceHardware({ results: { ...base(), corpusVersion: 2 } }), /corpusVersion/);
  await assert.rejects(evaluateVoiceHardware({ results: { ...base(), performed: false } }), /performed:false requires status "not-run"/);
  await assert.rejects(evaluateVoiceHardware({ results: { ...base(), status: "maybe" } }), /status "run"/);
  await assert.rejects(evaluateVoiceHardware({ results: { ...base(), device: null } }), /device block/);
  await assert.rejects(
    evaluateVoiceHardware({ results: { ...base(), trials: [{ id: "not-a-corpus-id", room: "quiet", heard: "hello" }] } }),
    /unknown utterance id/,
  );
  await assert.rejects(
    evaluateVoiceHardware({ results: { ...base(), trials: [{ id: corpus.utterances[0].id, room: "garage", heard: "hello" }] } }),
    /unknown room/,
  );
  await assert.rejects(
    evaluateVoiceHardware({ results: { ...base(), trials: [{ id: corpus.utterances[0].id, room: "quiet" }] } }),
    /heard must be a string/,
  );
  await assert.rejects(
    evaluateVoiceHardware({
      results: {
        ...base(),
        trials: [
          { id: corpus.utterances[0].id, room: "quiet", heard: "a" },
          { id: corpus.utterances[0].id, room: "quiet", heard: "b" },
        ],
      },
    }),
    /already recorded/,
  );
  await assert.rejects(
    evaluateVoiceHardware({ results: { ...base(), wakeWord: { performed: true, phrase: "hey quasnooze", ambientMinutes: 0, falseAccepts: 0 } } }),
    /ambientMinutes/,
  );
  await assert.rejects(
    evaluateVoiceHardware({ results: { ...base(), wakeWord: { performed: false, phrase: "hey quasnooze", ambientMinutes: 30, falseAccepts: 0 } } }),
    /wakeWord counts recorded but performed:false/,
  );
  await assert.rejects(
    evaluateVoiceHardware({ results: { ...base(), muteRelease: [{ check: "invented check", result: "pass" }] } }),
    /unknown mute\/release check/,
  );
  await assert.rejects(
    evaluateVoiceHardware({ results: { ...base(), muteRelease: [{ check: MUTE_RELEASE_CHECKS[0], result: "maybe" }] } }),
    /pass, fail or not-run/,
  );
  await assert.rejects(
    evaluateVoiceHardware({
      results: { ...base(), accessibility: { screenReader: { result: "maybe" }, reducedMotion: { result: "not-run" } } },
    }),
    /pass, fail or not-run/,
  );
  await assert.rejects(evaluateVoiceHardware({ results: { ...fixture, trials: [{ id: "x", room: "quiet", heard: "y" }] } }), /performed:false but/);
});

test("every percentage in a performed report carries its sample count", async () => {
  const markdown = renderVoiceHardware(await evaluateVoiceHardware({ results: performedFixture() }));
  const lines = markdown.split("\n").filter((line) => line.includes("%"));
  assert.ok(lines.length > 0, "the performed report should publish percentages");
  for (const line of lines) {
    if (line.startsWith("|")) {
      const cells = line.split("|").map((cellText) => cellText.trim());
      const n = Number(cells[2]);
      assert.ok(
        Number.isInteger(n) && n >= MIN_CONDITION_SAMPLES,
        `percentage row without a sufficient sample count: ${line}`,
      );
    } else {
      assert.match(line, /\(n=\d/, `percentage line without its n: ${line}`);
    }
  }
});

/* ─────────────────────────── the documentation claims ────────────────────── */

test("README quotes the hardware numbers next to the synthetic ones, never instead of them", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  // The synthetic row survives, unchanged — hardware never replaces it.
  assert.match(
    readme,
    /\| Speech command accuracy — clean \/ accented \/ noisy \/ numbers-&-names \| \*\*100% \/ 75\.0% \/ 75\.0% \/ 70\.0%\*\* \| 48 synthetic text utterances \| `npm run speech` \|/,
  );
  // The hardware line sits in the same table, honest about its state.
  assert.match(
    readme,
    /\| Physical-microphone acceptance — Windows host \| \*\*withheld — not yet run on hardware\*\* \| 0 spoken trials \| `npm run speech:hardware` \|/,
  );
  // The voice section names the report, the capture command and the rule.
  const voiceSection = readme.slice(readme.indexOf("## Voice and microphone setup"));
  assert.match(voiceSection, /VOICE-HARDWARE-V1\.md/);
  assert.match(voiceSection, /npm run desktop:voice-hardware/);
  assert.match(voiceSection, /never instead of them/);
  assert.match(voiceSection, /reports `withheld`, never a percentage/);
  assert.match(readme, /currently \*\*not run\*\*, every number withheld/);
});

test("docs/VOICE.md points at the hardware report and its withholding rules", async () => {
  const doc = await readFile(new URL("../docs/VOICE.md", import.meta.url), "utf8");
  const section = doc.slice(doc.indexOf("## How accurate is it"));
  assert.ok(section, "docs/VOICE.md has no accuracy section");
  assert.match(section, /VOICE-HARDWARE-V1\.md/);
  assert.match(section, /MIN_CONDITION_SAMPLES/);
  assert.match(section, /never instead of them/);
  assert.match(section, /\*\*not run\*\*/);
});

test("docs/RESULTS.md carries the hardware row next to the synthetic one", async () => {
  const results = await readFile(new URL("../docs/RESULTS.md", import.meta.url), "utf8");
  assert.match(results, /\| 8 \| Speech command accuracy \(synthetic text hypotheses\) \| \*\*81\.25% overall, 9\.7% WER\*\*/);
  assert.match(results, /\| 9 \| Physical-microphone acceptance \(Windows host\) \| \*\*withheld — not yet run on hardware\*\* \| 0 spoken trials \|/);
  assert.match(results, /VOICE-HARDWARE-V1\.md/);
});

/* ─────────────────────────── the capture harness ─────────────────────────── */

test("the Windows capture harness is compiled by windows.ps1 and wired to npm", () => {
  const powershell = readFileSync(new URL("../desktop/windows.ps1", import.meta.url), "utf8");
  assert.match(powershell, /VoiceHardware\.cs/, "VoiceHardware.cs must join the compiled sources");
  assert.match(powershell, /\[switch\]\$VoiceHardware/);
  assert.match(powershell, /\[QuasnoozeVoiceHardware\]::Run\(\$Corpus, \$Out, \$Room, \$WakeMinutes, \$Limit, \$NodeVersion\)/);

  const capture = readFileSync(new URL("../desktop/VoiceHardware.cs", import.meta.url), "utf8");
  // The capture speaks through the shipped grammar path, not a private one.
  assert.ok(capture.includes("QuasnoozeCompanion.LoadCaptureGrammars"));
  // Consent is default-No, like every other microphone entry point.
  assert.ok(capture.includes("MessageBoxDefaultButton.Button2"));
  // No network, no audio file, no execution of a transcript.
  assert.doesNotMatch(capture, /https?:\/\//);
  assert.doesNotMatch(capture, /Process\.Start|RunCommand/);
  assert.ok(capture.includes("no recognized transcript is executed") || capture.includes("never executed"));

  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts["speech:hardware"], "node scripts/evaluate-voice-hardware.js");
  assert.equal(pkg.scripts["desktop:voice-hardware"], "node scripts/voice-hardware-capture.js");
  assert.ok(pkg.files.includes("desktop/VoiceHardware.cs"), "the packaged install must be able to compile the capture");
  assert.ok(pkg.files.includes("scripts/voice-hardware-capture.js"));
});

test("the capture wrapper refuses to open a microphone off Windows", { skip: process.platform === "win32" }, () => {
  assert.throws(
    () => execFileSync(process.execPath, [new URL("../scripts/voice-hardware-capture.js", import.meta.url).pathname], { encoding: "utf8", stdio: "pipe" }),
    /requires Windows/,
  );
});

/* ─────────────────────────────────── CLI help ─────────────────────────────── */

test("each help flag prints the usage and exits 0 without a report", () => {
  const script = fileURLToPath(new URL("../scripts/evaluate-voice-hardware.js", import.meta.url));
  const long = execFileSync(process.execPath, [script, "--help"], { encoding: "utf8", stdio: "pipe" });
  const short = execFileSync(process.execPath, [script, "-h"], { encoding: "utf8", stdio: "pipe" });

  assert.equal(short, long, "-h and --help must print the same help");
  assert.match(long, /Usage: npm run speech:hardware/);
  assert.match(long, /--json/, "the help must document the JSON output");
  assert.match(long, /desktop:voice-hardware/, "the help must point at the capture command");
  assert.match(long, /only evaluates existing observations/, "the help must say this command scores an existing capture");

  // No report is rendered: the help must not carry the report's markers — the
  // Markdown "**Status:**" line or the JSON object a --json run would print.
  assert.doesNotMatch(long, /\*\*Status:\*\*/);
  assert.doesNotMatch(long, /^\{/m);
});

test("printHelp is exported for the help text and carries no report", () => {
  const lines = printHelp().split("\n");
  assert.ok(lines.length > 0);
  assert.match(lines.join("\n"), /Usage: npm run speech:hardware/);
});

/* ─────────────────────── #462: acceptance-criteria gaps ──────────────────── */

test("the mute/release sweep includes the page-hide release", async () => {
  assert.ok(
    MUTE_RELEASE_CHECKS.includes("page hidden releases the microphone"),
    "issue #462 names page hide alongside mute/release; the evaluator must carry the check",
  );
  const markdown = renderVoiceHardware(report);
  assert.match(markdown, /\| page hidden releases the microphone \| not-run \|/);
  const full = await evaluateVoiceHardware({ results: performedFixture() });
  assert.match(renderVoiceHardware(full), /\| page hidden releases the microphone \| pass \|/);
  // The Windows capture seeds the same check names into results.json; the two
  // lists must not drift apart.
  const capture = readFileSync(new URL("../desktop/VoiceHardware.cs", import.meta.url), "utf8");
  assert.ok(capture.includes('"page hidden releases the microphone"'), "VoiceHardware.cs seed list must match MUTE_RELEASE_CHECKS");
});

test("the committed hardware fixture is sanitized: text only, no audio, no local paths", async () => {
  const raw = await readFile(new URL("../test-fixtures/voice-hardware/v1/results.json", import.meta.url), "utf8");
  assert.doesNotMatch(raw, /\.wav|\.mp3|\.ogg|base64|data:audio/i, "raw audio must never enter the fixture");
  assert.doesNotMatch(raw, /\/home\/|[A-Za-z]:\\Users\\/, "no absolute user paths in the sanitized fixture");
  const allowedTop = new Set(["kind", "schemaVersion", "corpusVersion", "performed", "status", "note", "device", "trials", "wakeWord", "muteRelease", "accessibility"]);
  for (const key of Object.keys(fixture)) assert.ok(allowedTop.has(key), `unexpected fixture key ${key} — keep the fixture minimal and sanitized`);
  for (const trial of fixture.trials) {
    assert.deepEqual(Object.keys(trial).sort(), ["heard", "id", "room"], "a trial carries recognized text only");
  }
});

test("docs/VOICE.md carries the physical-run protocol from issue #462", async () => {
  const doc = await readFile(new URL("../docs/VOICE.md", import.meta.url), "utf8");
  const section = doc.slice(doc.indexOf("## How accurate is it"));
  assert.match(section, /--room kitchen-noise\s+--wake 60/);
  assert.match(section, /all 48 prompts\s+in each room/i);
  assert.match(section, /at least eight trials per condition/i);
  assert.match(section, /page hidden releases the microphone/);
  assert.match(section, /false accepts per hour/i);
});
