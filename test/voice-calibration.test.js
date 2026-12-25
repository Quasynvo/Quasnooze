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
  assert.match(summary.recognition, /manual-transcript/);
  assert.match(summary.privacy, /no raw recordings retained/i);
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
