import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = { console, setTimeout, clearTimeout, localStorage: undefined, addEventListener: () => {} };
ctx.globalThis = ctx;
vm.runInNewContext(readFileSync("public/speech-privacy.js", "utf8"), ctx, { filename: "public/speech-privacy.js" });
const privacy = ctx.QuasnoozeSpeechPrivacy;

test("evaluateSpeechInput fails closed while loading and blocks browser SR under localOnly", () => {
  // Fail-closed while loading even with prior consent
  const loading = privacy.evaluateSpeechInput({ localOnly: false, prefsLoaded: false, browserConsent: true, engine: "browser-sr" });
  assert.equal(loading.allowed, false);
  assert.equal(loading.mode, "blocked-loading");

  // Local-only overrides prior consent
  const blocked = privacy.evaluateSpeechInput({ localOnly: true, prefsLoaded: true, browserConsent: true, engine: "browser-sr" });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.mode, "blocked-local-only");

  // Explicit opt-out still needs consent
  const needsConsent = privacy.evaluateSpeechInput({ localOnly: false, prefsLoaded: true, browserConsent: false, engine: "browser-sr" });
  assert.equal(needsConsent.allowed, false);
  assert.equal(needsConsent.mode, "needs-consent");

  // Opt-out + consent allows browser SR
  const allowed = privacy.evaluateSpeechInput({ localOnly: false, prefsLoaded: true, browserConsent: true, engine: "browser-sr" });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.mode, "external-consented");

  // Local engines and typed fallback remain permitted under localOnly
  assert.equal(privacy.evaluateSpeechInput({ localOnly: true, prefsLoaded: true, engine: "local-whisper" }).allowed, true);
  assert.equal(privacy.evaluateSpeechInput({ localOnly: true, prefsLoaded: true, engine: "local-stream" }).allowed, true);
  assert.equal(privacy.evaluateSpeechInput({ localOnly: true, prefsLoaded: true, engine: "windows-native" }).allowed, true);
  assert.equal(privacy.evaluateSpeechInput({ localOnly: true, prefsLoaded: false, engine: "typed" }).allowed, true);
});

test("evaluateSpeechOutput strictly blocks unverified default and non-local voices under localOnly", () => {
  // Unverified system default (voice === null) MUST be blocked under localOnly
  const defaultBlocked = privacy.evaluateSpeechOutput({ localOnly: true, prefsLoaded: true, voice: null });
  assert.equal(defaultBlocked.allowed, false);
  assert.match(defaultBlocked.reason, /local/i);

  // Loading state blocks playback even with a local voice
  const loading = privacy.evaluateSpeechOutput({ localOnly: true, prefsLoaded: false, voice: { name: "Local", localService: true } });
  assert.equal(loading.allowed, false);

  // Remote voice blocked under localOnly
  const remoteBlocked = privacy.evaluateSpeechOutput({ localOnly: true, prefsLoaded: true, voice: { name: "Cloud Voice", localService: false }, selectedName: "Cloud Voice" });
  assert.equal(remoteBlocked.allowed, false);

  // Undefined localService is NOT treated as verified local
  const unknownBlocked = privacy.evaluateSpeechOutput({ localOnly: true, prefsLoaded: true, voice: { name: "Ambiguous" } });
  assert.equal(unknownBlocked.allowed, false);

  // Confirmed localService === true is allowed
  const localAllowed = privacy.evaluateSpeechOutput({ localOnly: true, prefsLoaded: true, voice: { name: "Microsoft David", localService: true } });
  assert.equal(localAllowed.allowed, true);
  assert.equal(localAllowed.localVerified, true);

  // Explicit opt-out allows default voice
  const optOutDefault = privacy.evaluateSpeechOutput({ localOnly: false, prefsLoaded: true, voice: null });
  assert.equal(optOutDefault.allowed, true);
  assert.equal(optOutDefault.localVerified, false);
});

test("pickPermittedVoice never substitutes or returns remote voice under localOnly", () => {
  const onlyRemote = [{ name: "Google UK", lang: "en-GB", localService: false }];
  assert.equal(privacy.pickPermittedVoice(onlyRemote, { localOnly: true, prefsLoaded: true }), null);

  const mixed = [
    { name: "Google US", lang: "en-US", localService: false },
    { name: "Windows Zira", lang: "en-US", localService: true },
  ];
  // Explicitly chosen remote voice is refused (no silent substitution)
  assert.equal(privacy.pickPermittedVoice(mixed, { localOnly: true, prefsLoaded: true, preferredName: "Google US" }), null);
  // Default request picks verified local voice only
  assert.equal(privacy.pickPermittedVoice(mixed, { localOnly: true, prefsLoaded: true })?.name, "Windows Zira");
  // Missing named voice falls back ONLY to verified local voice under localOnly
  assert.equal(privacy.pickPermittedVoice(mixed, { localOnly: true, prefsLoaded: true, preferredName: "Missing" })?.name, "Windows Zira");
  // Opt-out allows explicitly selected remote voice
  assert.equal(privacy.pickPermittedVoice(mixed, { localOnly: false, prefsLoaded: true, preferredName: "Google US" })?.name, "Google US");
});

test("selectVoiceProvider prefers local engines and never silently falls back to browser SR", () => {
  const localWins = privacy.selectVoiceProvider({
    localOnly: false,
    prefsLoaded: true,
    localTranscribeAvailable: true,
    browserSrAvailable: true,
    browserConsent: true,
  });
  assert.equal(localWins.id, "local-whisper");
  assert.equal(localWins.local, true);

  const fallback = privacy.selectVoiceProvider({
    localOnly: true,
    prefsLoaded: true,
    browserSrAvailable: true,
    browserConsent: true,
  });
  assert.equal(fallback.id, "typed");
  assert.equal(fallback.local, true);

  const consented = privacy.selectVoiceProvider({
    localOnly: false,
    prefsLoaded: true,
    browserSrAvailable: true,
    browserConsent: true,
  });
  assert.equal(consented.id, "browser-sr");
  assert.equal(consented.local, false);
});

test("createPrivacyController fails closed on fetch failure and notifies on privacy updates", async () => {
  const events = [];
  const ctrl = privacy.createPrivacyController({
    fetchFn: async () => { throw new Error("network down"); },
    onChange: (st) => events.push(st),
  });
  const st = await ctrl.ready;
  assert.equal(st.localOnly, true);
  assert.equal(st.prefsLoaded, true);
  assert.equal(events.length, 1);

  ctrl.applyLocal({ localOnly: false });
  assert.equal(ctrl.getState().localOnly, false);
  ctrl.applyLocal({ localOnly: true });
  assert.equal(ctrl.getState().localOnly, true);
  assert.equal(ctrl.canUseBrowserRecognition(true).allowed, false);
});

test("all three UI surfaces wire shared speech-privacy.js and enforce wake/TTS guards", () => {
  const indexHtml = readFileSync("public/index.html", "utf8");
  const voiceHtml = readFileSync("public/voice.html", "utf8");
  const voiceSetupHtml = readFileSync("public/voice-setup.html", "utf8");
  const voiceSetupJs = readFileSync("public/voice-setup.js", "utf8");
  const voiceChatJs = readFileSync("public/voice-chat.js", "utf8");

  assert.match(indexHtml, /<script src="\/speech-privacy\.js"><\/script>/);
  assert.match(indexHtml, /speechPrivacy\.canUseBrowserRecognition/);
  assert.match(indexHtml, /wakeMode && st\.prefsLoaded && st\.localOnly === false && browserSrConsented/);
  assert.match(voiceHtml, /<script src="\/speech-privacy\.js"><\/script>/);
  assert.match(voiceSetupHtml, /<script src="\/speech-privacy\.js"><\/script>/);
  assert.match(voiceSetupJs, /evaluateSpeechOutput/);
  assert.match(voiceSetupJs, /broadcastPrefsUpdate/);
  assert.match(voiceChatJs, /evaluateSpeechOutput/);
  assert.match(voiceChatJs, /calibrationPrefs\?\.localOnly === false/);
});
