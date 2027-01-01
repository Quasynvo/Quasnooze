import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const data = mkdtempSync(join(tmpdir(), "pinch-voice-contract-"));
process.env.PINCH_DATA = data;
process.env.PINCH_WORKSPACE = data;
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_KEY = "voice-contract-key";

const {
  validateVoiceProviderSelection,
  buildVoiceSelectionMessage,
  listVoiceProviders,
  createVoiceProviderRegistry,
  DEFAULT_VOICE_SELECTION,
  VOICE_SELECTION_CONTRACT_VERSION,
} = await import("../src/voice/providers.js");
const { DesktopRuntime } = await import("../src/desktop.js");
const { createQuasnoozeServer } = await import("../src/server.js");
const { ensureData } = await import("../src/store.js");
ensureData();

const server = createQuasnoozeServer();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const headers = { "x-pinch-key": "voice-contract-key", "content-type": "application/json" };

after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  rmSync(data, { recursive: true, force: true });
});

test("selection validation defaults to the built-in engines and pins kinds to slots", () => {
  const defaults = validateVoiceProviderSelection({});
  assert.deepEqual(
    { wake: defaults.wake, stt: defaults.stt, tts: defaults.tts, language: defaults.language },
    { wake: "system-speech-wake", stt: "system-speech-stt", tts: "system-speech-tts", language: "en-IN" },
  );
  assert.equal(defaults.version, VOICE_SELECTION_CONTRACT_VERSION);

  assert.throws(() => validateVoiceProviderSelection({ tts: "bogus-engine" }), /Unknown local voice provider/);
  assert.throws(() => validateVoiceProviderSelection({ tts: "whisper-cpp" }), /is a stt engine; it cannot be selected as tts/);
  assert.throws(() => validateVoiceProviderSelection({ stt: "piper" }), /is a tts engine; it cannot be selected as stt/);
  assert.throws(() => validateVoiceProviderSelection("piper"), /must be an object/);
  assert.throws(() => validateVoiceProviderSelection(null), /must be an object/);

  const custom = validateVoiceProviderSelection({ tts: "piper", language: "ta" });
  assert.equal(custom.tts, "piper");
  assert.equal(custom.wake, DEFAULT_VOICE_SELECTION.wake);
  assert.equal(custom.language, "ta");
});

test("selection wire message is versioned and carries the validated ids plus resolved endpoints (#455)", () => {
  const message = buildVoiceSelectionMessage({ tts: "kokoro", language: "hi" });
  assert.deepEqual(message, {
    op: "voice-selection",
    version: VOICE_SELECTION_CONTRACT_VERSION,
    wake: "system-speech-wake",
    stt: "system-speech-stt",
    tts: "kokoro",
    language: "hi",
    wakeEndpoint: null,
    sttEndpoint: null,
    ttsEndpoint: "http://127.0.0.1:8880",
  });
  // A loopback TTS selection carries its endpoint so the companion can route
  // synthesis to it; built-ins carry null (in-process, no endpoint).
  assert.equal(buildVoiceSelectionMessage({ tts: "piper" }).ttsEndpoint, "http://127.0.0.1:5000");
  assert.equal(buildVoiceSelectionMessage({}).ttsEndpoint, null);
  assert.throws(() => buildVoiceSelectionMessage({ wake: "piper" }), /cannot be selected as wake/);
});

function fakeRuntime(voiceSelectionImpl) {
  const sends = [];
  const rt = new DesktopRuntime({ agent: async () => ({ text: "ok" }) });
  rt.bridge = {
    send: (m) => sends.push(m),
    ...(voiceSelectionImpl ? { voiceSelection: voiceSelectionImpl } : {}),
  };
  return { rt, sends };
}

test("confirmed selection is applied to the registry and recorded in state", async () => {
  const seen = [];
  const { rt } = fakeRuntime(async (message) => {
    seen.push(message);
    return { text: "Selected voice engines confirmed." };
  });
  const result = await rt.selectVoiceProviders({ tts: "system-speech-tts", language: "en-IN" });
  assert.equal(result.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].op, "voice-selection");
  assert.equal(seen[0].version, VOICE_SELECTION_CONTRACT_VERSION);
  assert.equal(rt.voiceProviders.getActive().tts, "system-speech-tts");
  assert.equal(rt.state.voiceSelection.status, "selected");
  assert.equal(result.selection.status, "selected");
});

test("companion refusal leaves the registry untouched — no silent fallback", async () => {
  const { rt } = fakeRuntime(async () => {
    const err = new Error("The selected tts engine \"piper\" is not built into this companion.");
    err.code = "ENGINE_UNAVAILABLE";
    throw err;
  });
  await assert.rejects(
    () => rt.selectVoiceProviders({ tts: "piper" }),
    (err) => err.status === 422 && err.code === "ENGINE_UNAVAILABLE",
  );
  assert.equal(rt.voiceProviders.getActive().tts, "system-speech-tts", "registry must keep the previously active engine");
  assert.equal(rt.state.voiceSelection.status, "unavailable");
  assert.equal(rt.state.voiceSelection.tts, "piper", "state records what was requested, not a substitute");
  assert.equal(rt.state.voiceSelection.code, "ENGINE_UNAVAILABLE");
});

test("selection without a companion, or on an old companion build, fails explicitly", async () => {
  const { rt } = fakeRuntime(null);
  rt.bridge = null;
  await assert.rejects(() => rt.selectVoiceProviders({}), (err) => err.status === 503);

  const legacy = fakeRuntime(null); // bridge.send only, no voiceSelection method
  await assert.rejects(
    () => legacy.rt.selectVoiceProviders({}),
    (err) => err.status === 503 && err.code === "UNSUPPORTED",
  );
  assert.equal(legacy.rt.state.voiceSelection.status, "unavailable");
  assert.equal(legacy.rt.voiceProviders.getActive().tts, "system-speech-tts");
});

test("invalid selection input is a 400 before anything reaches the companion", async () => {
  let calls = 0;
  const { rt } = fakeRuntime(async () => { calls += 1; return { text: "ok" }; });
  await assert.rejects(() => rt.selectVoiceProviders({ stt: "piper" }), (err) => err.status === 400);
  assert.equal(calls, 0);
});

test("a new request interrupts companion speech before processing (simulated events)", async () => {
  const { rt, sends } = fakeRuntime(async () => ({ text: "ok" }));
  rt.update({ phase: "speaking" });
  sends.length = 0;
  const reply = await rt.request("what time is it");
  assert.equal(reply.ok, true);
  assert.equal(sends[0]?.op, "stop-voice", "stop-voice must be the first bridge message of the interrupting request");

  sends.length = 0;
  rt.update({ phase: "ready" });
  sends.length = 0;
  await rt.request("what time is it");
  assert.ok(!sends.some((m) => m.op === "stop-voice"), "no interruption needed when nothing is speaking");
});

test("HTTP /api/desktop accepts exactly one voiceSelection field and types its failures", async () => {
  const post = (body, hdrs = headers) => fetch(base + "/api/desktop", {
    method: "POST", headers: hdrs, body: JSON.stringify(body),
  });

  assert.equal((await post({ voiceSelection: { tts: "bogus-engine" } })).status, 400);
  assert.equal((await post({ voiceSelection: { tts: "whisper-cpp" } })).status, 400);
  assert.equal((await post({ voiceSelection: { tts: "piper" }, text: "hi" })).status, 400);
  assert.equal((await post({ voiceSelection: null })).status, 400);

  // Valid selection, but no companion is attached in this test server.
  const noHost = await post({ voiceSelection: { tts: "piper" } });
  assert.equal(noHost.status, 503);
  assert.match((await noHost.json()).error, /not running|not applied/i);

  assert.equal((await post({ voiceSelection: {} }, { "content-type": "application/json" })).status, 401);
});

test("provider catalog surfaces CPU/GPU/memory requirements per engine (#455)", () => {
  const adapters = listVoiceProviders();
  assert.ok(adapters.length >= 10, "catalog covers wake/stt/tts engines");
  for (const spec of adapters) {
    assert.ok(spec.requirements, `${spec.id} must declare requirements`);
    for (const field of ["cpu", "gpu", "memory"]) {
      assert.equal(typeof spec.requirements[field], "string", `${spec.id}.requirements.${field} must be a string`);
      assert.ok(spec.requirements[field].length > 0, `${spec.id}.requirements.${field} must not be empty`);
    }
  }
  const snapshot = createVoiceProviderRegistry().snapshot();
  assert.ok(snapshot.providers.every((p) => p.requirements?.cpu), "registry snapshot must carry requirements to the panel");
});

test("voice preview speaks through the selected engine via the speaking op (#455)", async () => {
  const { rt, sends } = fakeRuntime();
  const out = rt.previewVoice("  hey   Quasnooze, test one two  ");
  assert.equal(out.ok, true);
  assert.equal(out.text, "hey Quasnooze, test one two");
  assert.equal(out.tts, "system-speech-tts", "preview reports the currently selected TTS engine");
  assert.deepEqual(sends.at(-1), { op: "speaking", text: "hey Quasnooze, test one two" });

  assert.throws(() => rt.previewVoice("   "), (err) => err.status === 400 && err.code === "BAD_REQUEST");
  assert.throws(() => rt.previewVoice(""), (err) => err.status === 400);

  const bare = new DesktopRuntime({ agent: async () => ({ text: "ok" }) });
  assert.throws(() => bare.previewVoice("hello"), (err) => err.status === 503 && err.code === "UNREACHABLE" && /not running/.test(err.message));
});

test("HTTP /api/desktop accepts one voicePreview field and types its failures (#455)", async () => {
  const post = (body) => fetch(base + "/api/desktop", {
    method: "POST", headers, body: JSON.stringify(body),
  });
  assert.equal((await post({ voicePreview: "   " })).status, 400);
  assert.equal((await post({ voicePreview: "hello", text: "hi" })).status, 400, "exactly one field still enforced");
  const noHost = await post({ voicePreview: "hello Quasnooze" });
  assert.equal(noHost.status, 503, "no companion attached in this test server");
  assert.match((await noHost.json()).error, /not running/i);
});

test("Companion.cs routes TTS through the selected loopback engine and honors language (#455)", () => {
  const cs = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  // Selection is honored by construction, not just recorded.
  assert.match(cs, /\bSpeakLoopback\(spoken\)/, "SpeakPrompt must branch to the loopback TTS path");
  assert.ok(cs.includes('"/tts"') && cs.includes('"/v1/audio/speech"'), "Piper and Kokoro request shapes must both exist");
  assert.match(cs, /IsLoopbackEndpoint\(ttsEndpoint\)/, "loopback TTS selection requires a validated loopback endpoint");
  assert.match(cs, /SelectedTtsEndpoint = loopbackTts/, "selection must store the routed endpoint");
  assert.match(cs, /PickCultureName\(infos\.Select\(x => x\.Culture\.Name\), SelectedLanguage\)/, "recognizer culture must honor the selected language");
  // Unavailable sidecars refuse explicitly; no silent engine substitution.
  assert.match(cs, /Nothing was substituted/, "refusals must say nothing was substituted");
  assert.match(cs, /LoopbackTtsUnavailable/, "speak-time sidecar failure must surface explicitly");
  assert.doesNotMatch(cs.slice(cs.indexOf("static bool SpeakLoopback"), cs.indexOf("static void LoopbackTtsUnavailable")), /SpeechSynthesizer|SpeakAsync\(/, "loopback path must not fall back to System.Speech");
});
