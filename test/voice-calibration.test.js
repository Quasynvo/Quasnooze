import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CALIBRATION_PHRASES,
  scoreTranscript,
  assessAudioLevels,
  evaluateSpeechPrivacy,
  summarizeCalibrationEvidence,
  validateCalibrationProfile,
  buildCalibrationSummary,
} from "../src/voice/calibration.js";

test("scoreTranscript computes exact accuracy, WER and word diffs including Indian English phrases", () => {
  const exact = scoreTranscript("What time is it?", "what time is it");
  assert.equal(exact.exact, true);
  assert.equal(exact.accuracy, 100);
  assert.equal(exact.wer, 0);

  const sub = scoreTranscript("Call Ranjith at 9:30 AM on 15 January.", "Call Ranjit at 9:30 AM on 15 January");
  assert.equal(sub.exact, false);
  assert.equal(sub.edits, 1);
  assert.ok(sub.diff.some((d) => d.kind === "substitution" && d.expected === "ranjith" && d.actual === "ranjit"));

  const missing = scoreTranscript("Open the Q4 GST invoice PDF.", "Open invoice PDF");
  assert.equal(missing.edits, 3);
  assert.ok(missing.diff.some((d) => d.kind === "missing"));

  const extra = scoreTranscript("Open my Documents folder.", "please open my Documents folder now");
  assert.equal(extra.edits, 2);
  assert.ok(extra.diff.some((d) => d.kind === "extra"));
  assert.ok(CALIBRATION_PHRASES.some((p) => p.group === "core"));
  assert.ok(CALIBRATION_PHRASES.some((p) => p.group === "indian_english"));
});

test("assessAudioLevels distinguishes silence, low volume, normal, noisy and clipping", () => {
  assert.equal(assessAudioLevels([]).status, "no_signal");
  assert.equal(assessAudioLevels(new Float32Array(256)).status, "silent");

  const low = new Float32Array(256).fill(0.006);
  assert.equal(assessAudioLevels(low).status, "low_volume");

  const normal = new Float32Array(256).fill(0.08);
  assert.equal(assessAudioLevels(normal).status, "good");

  const noisy = new Float32Array(256).fill(0.25);
  assert.equal(assessAudioLevels(noisy).status, "noisy");

  const clipped = new Float32Array(256).fill(0.99);
  assert.equal(assessAudioLevels(clipped).status, "clipping");
  assert.equal(assessAudioLevels(clipped).clipping, true);
});

// A constant-amplitude buffer has an RMS equal to that amplitude, so it lands on the requested dBFS.
const samplesAtDb = (db) => new Float32Array(256).fill(10 ** (db / 20));

test("assessAudioLevels classifies each dBFS threshold just below, at and just above", () => {
  // rmsDb is reported to one decimal place, so 0.1 dB is the smallest visible step.
  const cases = [
    [-52.1, "silent"], [-52, "low_volume"], [-51.9, "low_volume"],
    [-36.1, "low_volume"], [-36, "good"], [-35.9, "good"],
    [-18.1, "good"], [-18, "good"], [-17.9, "noisy"],
  ];
  for (const [db, status] of cases) {
    const result = assessAudioLevels(samplesAtDb(db));
    assert.equal(result.rmsDb, db, `${db} dBFS: rmsDb`);
    assert.equal(result.status, status, `${db} dBFS: status`);
  }
});

test("assessAudioLevels counts clipped samples against the length-scaled threshold", () => {
  const withSpikes = (length, count, spike = 0.98) => new Float32Array(length).fill(0.1).fill(spike, 0, count);
  const isClipping = (samples) => assessAudioLevels(samples).clipping;

  // 2000 samples need floor(2000 * 0.002) = 4 clipped samples.
  assert.equal(isClipping(withSpikes(2000, 3)), false);
  assert.equal(isClipping(withSpikes(2000, 4)), true);
  // 1999 * 0.002 = 3.998 rounds down to 3.
  assert.equal(isClipping(withSpikes(1999, 2)), false);
  assert.equal(isClipping(withSpikes(1999, 3)), true);
  // Short buffers floor to 0, so the minimum of one sample applies.
  assert.equal(isClipping(withSpikes(100, 0)), false);
  assert.equal(isClipping(withSpikes(100, 1)), true);
  // The amplitude limit applies to negative peaks too.
  assert.equal(isClipping(withSpikes(100, 1, -0.98)), true);
  assert.equal(isClipping(withSpikes(100, 1, 0.979)), false);
});

test("assessAudioLevels gives clipping precedence over noisy, and silent over low volume", () => {
  const loudAndClipped = assessAudioLevels(new Float32Array(256).fill(0.99));
  assert.ok(loudAndClipped.rmsDb > -18, "fixture must also be loud enough to count as noisy");
  assert.equal(loudAndClipped.status, "clipping");

  const silent = assessAudioLevels(samplesAtDb(-60));
  assert.equal(silent.status, "silent");
  assert.equal(silent.silent, true);
  assert.equal(silent.lowVolume, false);
});

test("assessAudioLevels reports no_signal for absent or empty input", () => {
  for (const input of [null, undefined, [], new Float32Array(0)]) {
    const { recommendation, ...result } = assessAudioLevels(input);
    assert.deepEqual(result, {
      status: "no_signal",
      rms: 0,
      rmsDb: -96,
      peak: 0,
      clipping: false,
      silent: true,
      lowVolume: true,
    });
    assert.match(recommendation, /no audio samples/i);
  }
});

test("assessAudioLevels classifies one-sample buffers", () => {
  const statusOf = (amplitude) => assessAudioLevels(Float32Array.of(amplitude)).status;
  assert.equal(statusOf(0), "silent");
  assert.equal(statusOf(10 ** (-45 / 20)), "low_volume");
  assert.equal(statusOf(10 ** (-27 / 20)), "good");
  assert.equal(statusOf(0.5), "noisy");
  assert.equal(statusOf(1), "clipping");
});

test("validateCalibrationProfile clamps values and refuses raw audio recordings", () => {
  assert.throws(() => validateCalibrationProfile({ rawAudio: "data:audio/wav;base64,..." }), /raw audio field/i);
  assert.throws(() => validateCalibrationProfile({ recording: [1, 2, 3] }), /raw audio field/i);
  assert.throws(() => validateCalibrationProfile(null), /JSON object/i);

  const clean = validateCalibrationProfile({
    language: "en-IN",
    speechRate: 99,
    speechVolume: -5,
    noiseFloorDb: -42.5,
    localOnly: true,
    evidence: "manual-transcript",
    phrasesTested: 2,
    recognitionAccuracy: 90,
  });
  assert.equal(clean.speechRate, 2);
  assert.equal(clean.speechVolume, 0);
  assert.equal(clean.localOnly, true);

  const summary = buildCalibrationSummary(clean);
  assert.equal(summary.physicalMicVerified, false);
  assert.match(summary.recognition, /NOT TESTED on physical mic/i);
  assert.match(summary.manualTranscriptCheck, /90%.*manual transcript check/i);
  assert.match(summary.privacy, /no raw recordings retained/i);
});

test("evaluateSpeechPrivacy enforces local-only, fails closed while loading, and overrides stale consent", () => {
  // Unloaded prefs fail closed even with prior consent
  const loading = evaluateSpeechPrivacy({ prefsLoaded: false, localOnly: false, browserConsent: true, kind: "recognition" });
  assert.equal(loading.allowed, false);
  assert.equal(loading.provider, "blocked-by-local-only");

  // localOnly: true blocks browser SpeechRecognition even when browserConsent: true
  const blocked = evaluateSpeechPrivacy({ prefsLoaded: true, localOnly: true, browserConsent: true, kind: "recognition" });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason, /Local-only mode is enabled/i);

  // localOnly: false still requires explicit consent
  const noConsent = evaluateSpeechPrivacy({ prefsLoaded: true, localOnly: false, browserConsent: false, kind: "recognition" });
  assert.equal(noConsent.allowed, false);
  assert.equal(noConsent.provider, "awaiting-consent");

  // localOnly: false + explicit consent allows external browser recognition honestly labeled
  const allowed = evaluateSpeechPrivacy({ prefsLoaded: true, localOnly: false, browserConsent: true, kind: "recognition" });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.location, "browser-external");

  // Synthesis: local voice allowed in localOnly; non-local voice blocked
  assert.equal(evaluateSpeechPrivacy({ prefsLoaded: true, localOnly: true, voiceLocalService: true, kind: "synthesis" }).allowed, true);
  assert.equal(evaluateSpeechPrivacy({ prefsLoaded: true, localOnly: true, voiceLocalService: false, kind: "synthesis" }).allowed, false);
  const extTts = evaluateSpeechPrivacy({ prefsLoaded: true, localOnly: false, voiceLocalService: false, kind: "synthesis" });
  assert.equal(extTts.allowed, true);
  assert.equal(extTts.location, "browser-external");
});

test("mixed physical-mic and manual-transcript evidence never blends or mislabels physicalMicVerified", () => {
  const stats = summarizeCalibrationEvidence([
    { id: "core-time", source: "physical-mic", accuracy: 80, latencyMs: 400 },
    { id: "core-remind", source: "manual-transcript", accuracy: 100, latencyMs: null },
  ]);
  assert.equal(stats.evidence, "mixed");
  assert.equal(stats.physicalMicCount, 1);
  assert.equal(stats.physicalMicAccuracy, 80); // NOT 90!
  assert.equal(stats.manualCount, 1);
  assert.equal(stats.manualAccuracy, 100);

  const profile = validateCalibrationProfile({
    localOnly: true,
    phraseResults: [
      { id: "core-time", source: "physical-mic", accuracy: 80, latencyMs: 400 },
      { id: "core-remind", source: "manual-transcript", accuracy: 100, latencyMs: null },
    ],
  });
  assert.equal(profile.evidence, "mixed");
  assert.equal(profile.recognitionAccuracy, 80);
  assert.equal(profile.manualAccuracy, 100);
  assert.equal(buildCalibrationSummary(profile).physicalMicVerified, false);
});

test("browser voice scripts enforce localOnly, honest provider labels, and honest cancellation wording", () => {
  const setupJs = readFileSync("public/voice-setup.js", "utf8");
  const chatJs = readFileSync("public/voice-chat.js", "utf8");
  const setupHtml = readFileSync("public/voice-setup.html", "utf8");

  assert.match(setupJs, /if \(state\.localOnly !== false\)/, "voice-setup.js must enforce localOnly before starting SpeechRecognition");
  assert.match(chatJs, /await calibrationPrefsReady/, "voice-chat.js must await privacy prefs before recognition");
  assert.match(chatJs, /if \(calibrationPrefs\?\.localOnly !== false\)/, "voice-chat.js must block recognition when localOnly is enabled");
  assert.match(chatJs, /external\/browser voice/, "voice-chat.js must label external TTS voices honestly");
  assert.match(setupJs, /audible stop not independently measured/, "voice-setup.js must not conflate cancel() call time with audible stop");
  assert.match(setupHtml, /OS default microphone and speaker/, "voice-setup.html must disclose browser device routing limitations");
});

test("GET/POST /api/voice/calibration persists settings to disk and rejects raw audio blobs", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "quasnooze-voice-cal-"));
  const wsDir = mkdtempSync(join(tmpdir(), "quasnooze-voice-ws-"));
  const port = await new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["src/index.js"], {
    env: {
      ...process.env,
      QUASNOOZE_HOST: "127.0.0.1",
      QUASNOOZE_PORT: String(port),
      QUASNOOZE_DATA: dataDir,
      QUASNOOZE_WORKSPACE: wsDir,
      QUASNOOZE_KEY: "",
      PINCH_KEY: "",
      LLM_PROVIDER: "ollama",
      OLLAMA_URL: "http://127.0.0.1:1",
    },
    stdio: "ignore",
  });
  try {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }

    const initial = await (await fetch(`${base}/api/voice/calibration`)).json();
    assert.equal(initial.profile, null);
    assert.ok(initial.phrases.length >= 10);

    const rejected = await fetch(`${base}/api/voice/calibration`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ audio: "should-fail" }),
    });
    assert.equal(rejected.status, 400);

    const savedRes = await fetch(`${base}/api/voice/calibration`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ language: "en-IN", speechRate: 1.15, speechVolume: 0.85, localOnly: true, evidence: "manual-transcript", phrasesTested: 1, recognitionAccuracy: 100 }),
    });
    assert.equal(savedRes.status, 200);
    const saved = await savedRes.json();
    assert.equal(saved.profile.speechRate, 1.15);
    assert.equal(saved.summary.physicalMicVerified, false);

    const onDisk = JSON.parse(readFileSync(join(dataDir, "voice-calibration.json"), "utf8"));
    assert.equal(onDisk.language, "en-IN");
    assert.equal(onDisk.speechRate, 1.15);
    assert.equal(onDisk.speechVolume, 0.85);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});
