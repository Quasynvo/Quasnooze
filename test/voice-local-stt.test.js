/**
 * voice-local-stt.test.js — on-device streaming STT (issue #181, ear-01).
 *
 * The engines are fake CLI binaries written to a temp dir at test time (node
 * scripts speaking whisper.cpp's `-oj` JSON-file protocol and sherpa-onnx's
 * stdout JSON). Nothing binary or model-shaped lives in the repo; what is
 * proven here is the *policy*: filesystem detection with typed refusals, PCM
 * accumulation behind the existing stream contract, partial cadence, stable
 * prefixes, timeouts that cannot hang, and — structurally — zero network
 * calls on the process transport.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const {
  LOCAL_STT_CODES,
  detectLocalEngine, resolveLocalStream, findBinary, localEngineDoctorLine,
  encodeWavPcm16, decodeWavPcm16, pcmDurationMs,
  transcribeLocalAudio, transcribeLocalStream,
} = await import("../src/voice/local-stt.js");
const { createStablePrefixTracker, STREAM_LIMITS } = await import("../src/voice/stream.js");
const providers = await import("../src/voice/providers.js");

const root = mkdtempSync(join(tmpdir(), "pinch-local-stt-"));
test.after(() => rmSync(root, { recursive: true, force: true }));
// The fake engines are shebang scripts, which Windows cannot launch directly.
const SHEBANG = { skip: process.platform === "win32" && "needs shebang scripts" };

function fakeWhisper(dir) {
  const bin = join(dir, "whisper-cli");
  writeFileSync(bin, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const args = process.argv.slice(2);
const get = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const wav = get("-f"); const prefix = get("-of");
const bytes = readFileSync(wav);
const counterPath = join(dirname(process.argv[1]), "whisper-count.txt");
let n = 0; try { n = Number(readFileSync(counterPath, "utf8")) || 0; } catch {}
writeFileSync(counterPath, String(n + 1));
if (process.env.FAKE_STT_SLEEP_MS) { const end = Date.now() + Number(process.env.FAKE_STT_SLEEP_MS); while (Date.now() < end) {} }
let text;
if (process.env.FAKE_STT_MODE === "length") text = "len-" + bytes.length;
else { const texts = JSON.parse(process.env.FAKE_STT_TEXTS_JSON || '["hello world"]'); text = texts[Math.min(n, texts.length - 1)]; }
writeFileSync(prefix + ".json", JSON.stringify({ transcription: [{ text }] }));
`);
  chmodSync(bin, 0o755);
  return bin;
}

function fakeSherpa(dir) {
  const bin = join(dir, "sherpa-onnx-offline");
  writeFileSync(bin, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const counterPath = join(dirname(process.argv[1]), "sherpa-count.txt");
let n = 0; try { n = Number(readFileSync(counterPath, "utf8")) || 0; } catch {}
writeFileSync(counterPath, String(n + 1));
const texts = JSON.parse(process.env.FAKE_STT_TEXTS_JSON || '["sherpa words"]');
console.log("recognising…");
console.log(JSON.stringify({ text: texts[Math.min(n, texts.length - 1)] }));
`);
  chmodSync(bin, 0o755);
  return bin;
}

function fakeModel(dir) {
  const model = join(dir, "ggml-fake.bin");
  writeFileSync(model, "not a real model — detection only needs presence");
  return model;
}

function fakeSherpaModel(dir) {
  const modelDir = join(dir, "sherpa-model");
  mkdirSync(modelDir, { recursive: true });
  for (const name of ["tokens.txt", "encoder-epoch-1.onnx", "decoder-epoch-1.onnx", "joiner-epoch-1.onnx"]) {
    writeFileSync(join(modelDir, name), "fake");
  }
  return modelDir;
}

/** 100 ms of PCM16 silence at 16 kHz. */
const framePcm = () => Buffer.alloc(3200);
const l16Frame = (pcm) => ({ audio: pcm.toString("base64"), mime: "audio/L16" });

function detectedWhisper(env = {}) {
  const dir = mkdtempSync(join(root, "w-"));
  const bin = fakeWhisper(dir);
  const model = fakeModel(dir);
  const detected = detectLocalEngine({ engine: "whisper-cpp-cli", binary: bin, model });
  assert.equal(detected.available, true, detected.detail);
  return { dir, bin, model, detected, env: { ...process.env, ...env } };
}

/* ─────────────────────────────── detection ─────────────────────────────── */

test("detection finds a configured binary + model; PATH lookup works for bare names", () => {
  const dir = mkdtempSync(join(root, "path-"));
  const pathBin = fakeWhisper(dir);
  const found = findBinary("whisper-cli", { env: { PATH: [dir, "/usr/bin", "/bin"].join(delimiter) } });
  assert.equal(found, pathBin);
  const detected = detectLocalEngine({ engine: "whisper-cpp-cli", binary: pathBin, model: fakeModel(dir) });
  assert.equal(detected.available, true);
  assert.equal(detected.binaryPath, pathBin);
});

test("missing binary: typed, actionable refusal — never a throw, never a hang", () => {
  const detected = detectLocalEngine({ engine: "whisper-cpp-cli", binary: join(root, "nope", "whisper-cli"), model: fakeModel(root) });
  assert.equal(detected.available, false);
  assert.equal(detected.code, LOCAL_STT_CODES.BINARY_MISSING);
  assert.equal(detected.reason, "binary-missing");
  assert.match(detected.detail, /QUASNOOZE_LOCAL_STT_MODEL/);
  assert.match(detected.detail, /whisper\.cpp/);

  const resolved = resolveLocalStream({ enabled: true, engine: "whisper-cpp-cli", binary: join(root, "nope"), model: fakeModel(root) });
  assert.equal(resolved.available, false);
  assert.equal(resolved.transport, "process");
  assert.equal(resolved.code, LOCAL_STT_CODES.BINARY_MISSING);

  const [status, message] = localEngineDoctorLine({ engine: "whisper-cpp-cli", binary: join(root, "nope"), model: fakeModel(root) });
  assert.equal(status, "warn");
  assert.match(message, /binary not found/);
});

test("missing model and unknown engine are distinct typed refusals; unconfigured is quiet", () => {
  const { bin } = detectedWhisper();
  const noModel = detectLocalEngine({ engine: "whisper-cpp-cli", binary: bin, model: join(root, "absent.bin") });
  assert.equal(noModel.code, LOCAL_STT_CODES.MODEL_MISSING);
  assert.match(noModel.detail, /not a readable file/);

  const unknown = detectLocalEngine({ engine: "watson-3000" });
  assert.equal(unknown.code, LOCAL_STT_CODES.UNSUPPORTED_ENGINE);

  const unset = resolveLocalStream({ enabled: false });
  assert.equal(unset.available, false);
  assert.equal(unset.reason, "disabled");

  const [status] = localEngineDoctorLine({ engine: "" });
  assert.equal(status, "skip");
});

test("sherpa-onnx detection requires a model directory with tokens + onnx parts", () => {
  const dir = mkdtempSync(join(root, "s-"));
  const bin = fakeSherpa(dir);
  const bad = detectLocalEngine({ engine: "sherpa-onnx-cli", binary: bin, model: dir });
  assert.equal(bad.available, false);
  assert.equal(bad.code, LOCAL_STT_CODES.MODEL_MISSING);

  const good = detectLocalEngine({ engine: "sherpa-onnx-cli", binary: bin, model: fakeSherpaModel(dir) });
  assert.equal(good.available, true, good.detail);
  assert.match(good.sherpaFiles.tokens, /tokens\.txt$/);
  assert.match(good.sherpaFiles.encoder, /encoder.*\.onnx$/);
});

/* ─────────────────────────────── WAV handling ─────────────────────────────── */

test("WAV encode→decode round-trips PCM; garbage is a typed refusal", () => {
  const pcm = Buffer.alloc(3200, 7);
  const decoded = decodeWavPcm16(encodeWavPcm16(pcm, { sampleRate: 16000 }));
  assert.equal(decoded.sampleRate, 16000);
  assert.deepEqual(Buffer.from(decoded.pcm), pcm);
  assert.equal(pcmDurationMs(pcm.length, 16000), 100);

  assert.throws(
    () => decodeWavPcm16(Buffer.from("definitely not a wav file at all......")),
    (error) => error.code === LOCAL_STT_CODES.UNSUPPORTED_AUDIO,
  );
});

test("stereo WAV is downmixed to mono instead of misread", () => {
  // 100 stereo frames: left sample 0x0101, right sample 0x0909.
  const stereo = Buffer.alloc(400);
  for (let i = 0; i < 100; i += 1) { stereo[i * 4] = 1; stereo[i * 4 + 1] = 1; stereo[i * 4 + 2] = 9; stereo[i * 4 + 3] = 9; }
  const wav = Buffer.from(encodeWavPcm16(stereo, { sampleRate: 16000 }));
  wav.writeUInt16LE(2, 22); // channels
  wav.writeUInt32LE(16000 * 4, 28); // byte rate
  wav.writeUInt16LE(4, 32); // block align
  const decoded = decodeWavPcm16(wav);
  assert.equal(decoded.channels, 1);
  assert.equal(decoded.pcm.length, 200);
  assert.ok(decoded.pcm.every((b) => b === 1), "only the left channel survives the downmix");
});

/* ─────────────────────────────── stable prefix ─────────────────────────────── */

test("stable prefix needs two agreeing hypotheses and never retracts", () => {
  const tracker = createStablePrefixTracker({ window: 3 });
  assert.equal(tracker.observe("the cat sat").stablePrefix, "");
  const second = tracker.observe("the cat sat down");
  assert.equal(second.stablePrefix, "the cat sat");
  assert.equal(second.tentative, "down");
  // A divergent hypothesis must not pull the committed prefix back.
  const third = tracker.observe("the dog runs fast");
  assert.equal(third.stablePrefix, "the cat sat");
  tracker.reset();
  assert.equal(tracker.observe("fresh start").stablePrefix, "");
});

/* ─────────────────────────────── streaming ─────────────────────────────── */

test("streaming: ordered partials at cadence, one final, stablePrefix on partials, zero network", SHEBANG, async () => {
  const { detected, env } = detectedWhisper({ FAKE_STT_TEXTS_JSON: '["the cat","the cat sat","the cat sat down"]' });
  const frames = Array.from({ length: 5 }, () => l16Frame(framePcm()));

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("network must not be used"); };
  let result;
  try {
    result = await transcribeLocalStream({ detected, frames, env, partialMs: 200 });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(fetchCalls, 0, "the process transport made a network call");
  assert.equal(result.text, "the cat sat down");
  assert.equal(result.failure, null);
  const types = result.events.map((e) => e.type);
  assert.deepEqual(types, ["partial", "partial", "final"]);
  const partials = result.events.filter((e) => e.type === "partial");
  assert.equal(partials[0].text, "the cat");
  assert.equal(partials[0].stablePrefix, "");
  assert.equal(partials[1].text, "the cat sat");
  assert.equal(partials[1].stablePrefix, "the cat");
  assert.equal(partials[1].tentative, "sat");
  assert.equal(result.events.filter((e) => e.type === "final").length, 1);
});

test("the final equals the whole-clip transcript over the same PCM (no WER regression by construction)", SHEBANG, async () => {
  const { detected, env } = detectedWhisper({ FAKE_STT_MODE: "length" });
  const frames = Array.from({ length: 4 }, (_, i) => l16Frame(Buffer.alloc(3200, i + 1)));
  const streamed = await transcribeLocalStream({ detected, frames, env });
  const whole = await transcribeLocalAudio(Buffer.concat(frames.map((f) => Buffer.from(f.audio, "base64"))), detected, { env });
  assert.equal(streamed.text, whole);
  assert.match(whole, /^len-\d+$/);
});

test("sherpa-onnx fake engine transcribes via stdout JSON", SHEBANG, async () => {
  const dir = mkdtempSync(join(root, "sh-"));
  const detected = detectLocalEngine({ engine: "sherpa-onnx-cli", binary: fakeSherpa(dir), model: fakeSherpaModel(dir) });
  assert.equal(detected.available, true, detected.detail);
  const text = await transcribeLocalAudio(framePcm(), detected, { env: { ...process.env, FAKE_STT_TEXTS_JSON: '["namaste india"]' } });
  assert.equal(text, "namaste india");
});

test("unsupported frame format (WebM) fails typed, with the accepted formats named", async () => {
  const { detected, env } = detectedWhisper();
  const frames = [{ audio: Buffer.from("webm-bytes").toString("base64"), mime: "audio/webm" }];
  const result = await transcribeLocalStream({ detected, frames, env });
  assert.equal(result.text, null);
  assert.equal(result.failure.code, LOCAL_STT_CODES.UNSUPPORTED_AUDIO);
  assert.match(result.failure.message, /audio\/wav.*audio\/L16|audio\/L16/);
});

test("a missing binary mid-stream surfaces as typed events, not a hang", async () => {
  const detected = detectLocalEngine({ engine: "whisper-cpp-cli", binary: join(root, "gone", "whisper-cli"), model: fakeModel(root) });
  assert.equal(detected.available, false);
  const frames = Array.from({ length: 3 }, () => l16Frame(framePcm()));
  const started = Date.now();
  const result = await transcribeLocalStream({ detected, frames, partialMs: 100 });
  assert.ok(Date.now() - started < 2000, "stream hung on a missing binary");
  assert.equal(result.text, null);
  assert.equal(result.failure.code, LOCAL_STT_CODES.BINARY_MISSING);
});

test("a hung engine is killed at the deadline: typed timeout, bounded wall clock", SHEBANG, async () => {
  const { detected, env } = detectedWhisper({ FAKE_STT_SLEEP_MS: "60000" });
  // Single final frame; the engine sleeps forever and must be SIGKILLed.
  const pcm = Buffer.alloc(16000);
  const started = Date.now();
  const result = await transcribeLocalStream({
    detected,
    frames: [l16Frame(pcm)],
    env,
    limits: { ...STREAM_LIMITS, timeoutMs: 200 },
  });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 3000, `timeout path took ${elapsed} ms`);
  assert.equal(result.text, null);
  assert.equal(result.failure.code, LOCAL_STT_CODES.TIMEOUT);
});

/* ─────────────────────────────── provider contract ─────────────────────────────── */

test("provider specs: process transport, cloudEgress false, selectable as the STT slot", () => {
  for (const id of ["whisper-cpp-cli", "sherpa-onnx-cli"]) {
    const spec = providers.VOICE_PROVIDER_SPECS[id];
    assert.ok(spec, `${id} spec missing`);
    assert.equal(spec.transport, "process");
    assert.equal(spec.cloudEgress, false);
    assert.equal(spec.streaming, true);
    const resolved = providers.resolveVoiceProviderConfig({ id });
    assert.equal(resolved.origin, null);
    assert.throws(
      () => providers.resolveVoiceProviderConfig({ id, endpoint: "http://127.0.0.1:9999" }),
      /child process.*no endpoint|takes no endpoint/,
    );
  }
  const selection = providers.validateVoiceProviderSelection({ stt: "whisper-cpp-cli" });
  assert.equal(selection.stt, "whisper-cpp-cli");
  assert.equal(selection.version, providers.VOICE_SELECTION_CONTRACT_VERSION);
});

test("probeVoiceProvider for process engines needs no fetch and reports typed reasons", async () => {
  const { bin, model } = detectedWhisper();
  const ok = await providers.probeVoiceProvider({ id: "whisper-cpp-cli", binary: bin, model });
  assert.equal(ok.available, true);
  assert.equal(ok.reason, null);

  const missing = await providers.probeVoiceProvider({ id: "whisper-cpp-cli", binary: join(root, "nope"), model });
  assert.equal(missing.available, false);
  assert.equal(missing.reason, "BINARY_MISSING");
  assert.match(missing.note, /not found/);
});
