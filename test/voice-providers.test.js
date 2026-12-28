import test from "node:test";
import assert from "node:assert/strict";
import {
  VOICE_PROVIDER_SPECS,
  SUPPORTED_VOICE_LANGUAGES,
  listVoiceProviders,
  resolveVoiceProviderConfig,
  probeVoiceProvider,
  validateWakePhrase,
  splitSpeechSentences,
  parseTimerCommand,
  formatTimerCountdown,
  createVoiceProviderRegistry,
} from "../src/voice/providers.js";

test("all built-in and optional voice adapters enforce zero cloud egress", () => {
  const all = listVoiceProviders();
  assert.ok(all.length >= 10);
  for (const spec of all) {
    assert.equal(spec.cloudEgress, false, `${spec.id} must have cloudEgress: false`);
  }
  assert.ok(listVoiceProviders({ kind: "wake" }).some((p) => p.id === "openwakeword"));
  assert.ok(listVoiceProviders({ kind: "stt" }).some((p) => p.id === "whisper-cpp"));
  assert.ok(listVoiceProviders({ kind: "stt" }).some((p) => p.id === "faster-whisper"));
  assert.ok(listVoiceProviders({ kind: "tts" }).some((p) => p.id === "piper"));
  assert.ok(listVoiceProviders({ kind: "tts" }).some((p) => p.id === "kokoro"));
});

test("Indic languages are represented across optional local STT/TTS adapters", () => {
  for (const lang of ["en-IN", "hi", "ta", "te", "kn", "ml"]) {
    assert.ok(SUPPORTED_VOICE_LANGUAGES.includes(lang));
    assert.ok(listVoiceProviders({ kind: "stt", language: lang }).length >= 1);
  }
  assert.ok(listVoiceProviders({ kind: "tts", language: "ta" }).some((p) => p.id === "piper"));
  assert.ok(listVoiceProviders({ kind: "tts", language: "hi" }).some((p) => p.id === "kokoro"));
});

test("provider config strictly refuses non-loopback endpoints and unknown IDs", () => {
  assert.throws(() => resolveVoiceProviderConfig({ id: "unknown-cloud" }), /Unknown local voice provider/);
  assert.throws(() => resolveVoiceProviderConfig({ id: "whisper-cpp", endpoint: "https://api.openai.com" }), /non-loopback/);
  assert.throws(() => resolveVoiceProviderConfig({ id: "piper", endpoint: "http://192.168.1.5:5000" }), /non-loopback/);
  const ok = resolveVoiceProviderConfig({ id: "whisper-cpp", endpoint: "http://127.0.0.1:8080/v1", language: "ta" });
  assert.equal(ok.origin, "http://127.0.0.1:8080");
  assert.equal(ok.cloudEgress, false);
  assert.equal(ok.languageSupported, true);
});

test("probeVoiceProvider fails closed on unreachable, HTTP errors, and timeouts", async () => {
  const builtin = await probeVoiceProvider({ id: "system-speech-stt" });
  assert.equal(builtin.available, false);
  assert.equal(builtin.reason, "HOST_MANAGED");

  const down = await probeVoiceProvider({
    id: "piper",
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.equal(down.available, false);
  assert.equal(down.reason, "UNREACHABLE");

  const badStatus = await probeVoiceProvider({
    id: "kokoro",
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.equal(badStatus.available, false);
  assert.equal(badStatus.reason, "HTTP_503");

  const up = await probeVoiceProvider({
    id: "faster-whisper",
    fetchImpl: async (url) => {
      assert.equal(url, "http://127.0.0.1:8000/health");
      return { ok: true, status: 200 };
    },
  });
  assert.equal(up.available, true);
  assert.equal(up.reason, null);
});

test("validateWakePhrase allows safe custom names and rejects reserved approval words", () => {
  assert.deepEqual(validateWakePhrase("Hey Nova"), { ok: true, phrase: "hey nova", core: "nova", error: null });
  assert.deepEqual(validateWakePhrase("  Quasnooze  "), { ok: true, phrase: "quasnooze", core: "quasnooze", error: null });
  assert.equal(validateWakePhrase("allow").ok, false);
  assert.equal(validateWakePhrase("hey yes").ok, false);
  assert.equal(validateWakePhrase("hey").ok, false);
  assert.equal(validateWakePhrase("a").ok, false);
  assert.equal(validateWakePhrase("hey; rm -rf").ok, false);
  assert.equal(validateWakePhrase("one two three four").ok, false);
});

test("splitSpeechSentences splits cleanly for streaming neural TTS and strips control chars", () => {
  assert.deepEqual(splitSpeechSentences(""), []);
  const chunks = splitSpeechSentences("First sentence.\nSecond sentence! Third sentence? नमस्ते।");
  assert.equal(chunks.length, 4);
  assert.equal(chunks[0], "First sentence.");
  assert.equal(chunks[3], "नमस्ते।");

  const long = splitSpeechSentences("word ".repeat(80), { maxChunkChars: 60, maxChunks: 4 });
  assert.equal(long.length, 4);
  for (const c of long) assert.ok(c.length <= 60);
});

test("timer parsing and Signal Ribbon countdown formatting work cleanly", () => {
  assert.deepEqual(parseTimerCommand("set timer for 5 minutes"), { durationMs: 300_000, label: "Timer" });
  assert.deepEqual(parseTimerCommand("timer 90 seconds for tea"), { durationMs: 90_000, label: "tea" });
  assert.equal(parseTimerCommand("set timer for 0 seconds"), null);
  assert.equal(parseTimerCommand("open calculator"), null);

  assert.equal(formatTimerCountdown(0), "00:00");
  assert.equal(formatTimerCountdown(65_000), "01:05");
  assert.equal(formatTimerCountdown(3_661_000), "1:01:01");
});

test("voice provider registry selects local adapters and resets cleanly to built-in defaults", () => {
  const reg = createVoiceProviderRegistry();
  assert.equal(reg.getActive().stt, "system-speech-stt");
  reg.select("whisper-cpp", { endpoint: "http://127.0.0.1:8080", language: "hi" });
  reg.select("piper", { endpoint: "http://localhost:5000", language: "ta" });
  assert.equal(reg.getActive().stt, "whisper-cpp");
  assert.equal(reg.getActive().tts, "piper");
  assert.equal(reg.getActive().endpoints.piper, "http://localhost:5000");
  assert.throws(() => reg.select("whisper-cpp", { endpoint: "https://example.com" }), /non-loopback/);
  reg.reset();
  assert.equal(reg.getActive().stt, "system-speech-stt");
  assert.equal(reg.getActive().tts, "system-speech-tts");
  assert.ok(VOICE_PROVIDER_SPECS["sherpa-onnx-stt"]);
});
