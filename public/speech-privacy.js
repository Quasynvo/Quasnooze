/**
 * public/speech-privacy.js — Single shared browser speech privacy policy &
 * local voice provider selector for EVERY Quasnooze UI surface:
 *   - index.html (main chat, dictation, wake mode, speech-out)
 *   - voice.html / voice-chat.js (live voice conversation)
 *   - voice-setup.html / voice-setup.js (calibration wizard)
 *   - onboarding.html / onboarding.js (first-run setup)
 *
 * Zero dependencies, no bundler required. Exposes globalThis.QuasnoozeSpeechPrivacy
 * (and module.exports when loaded under CommonJS for tests).
 */
(function initSpeechPrivacy(root) {
  "use strict";

  const STORAGE_KEY = "quasnooze.voice.calibration";
  const CONSENT_KEY = "quasnooze.voice.speech-consent";

  const DEFAULT_PREFS = Object.freeze({
    localOnly: true,
    prefsLoaded: false,
    voiceName: "",
    language: "",
    speechRate: 1,
    speechVolume: 1,
    continuousMode: false,
  });

  /**
   * Evaluate whether a speech INPUT engine is permitted under current policy.
   * Fail-closed: until prefsLoaded === true, external/browser recognition is blocked.
   * Local-only mode ALWAYS overrides any previously granted browser consent.
   */
  function evaluateSpeechInput({
    localOnly = true,
    prefsLoaded = false,
    browserConsent = false,
    engine = "browser-sr",
  } = {}) {
    if (engine === "typed") {
      return { allowed: true, mode: "typed", reason: "Typed input stays local until sent to your configured assistant." };
    }
    if (engine === "windows-native" || engine === "local-stream" || engine === "local-whisper") {
      return { allowed: true, mode: "local", reason: `Using local speech engine (${engine}).` };
    }
    if (!prefsLoaded) {
      return {
        allowed: false,
        mode: "blocked-loading",
        reason: "Privacy preferences are still loading (fail-closed). Browser speech recognition is blocked until loaded.",
      };
    }
    if (localOnly !== false) {
      return {
        allowed: false,
        mode: "blocked-local-only",
        reason: "Local-only mode is enabled: browser SpeechRecognition is blocked because it cannot guarantee on-device processing. Use a local voice engine, typed input, or explicitly disable Local-only in Voice Calibration.",
      };
    }
    if (!browserConsent) {
      return {
        allowed: false,
        mode: "needs-consent",
        reason: "Explicit consent is required before starting browser SpeechRecognition (may send audio to your browser vendor).",
      };
    }
    return {
      allowed: true,
      mode: "external-consented",
      reason: "Browser SpeechRecognition allowed by explicit opt-out of Local-only and user consent (uses OS default microphone).",
    };
  }

  /**
   * Evaluate whether a speech OUTPUT (speechSynthesis) voice is permitted.
   * Strict under local-only mode: requires an EXPLICITLY CONFIRMED local voice
   * (voice && voice.localService === true). NEVER falls back to an unverified
   * system default voice while local-only mode is active or prefs are loading.
   */
  function evaluateSpeechOutput({
    localOnly = true,
    prefsLoaded = false,
    voice = null,
    selectedName = "",
  } = {}) {
    const strictLocal = !prefsLoaded || localOnly !== false;
    if (!strictLocal) {
      if (voice) {
        return {
          allowed: true,
          voice,
          localVerified: voice.localService === true,
          label: voice.localService === true
            ? "local device voice (OS default speaker)"
            : "external/browser voice (explicit consent, OS default speaker)",
          reason: voice.localService === true
            ? "Confirmed local synthesis voice."
            : "Non-local synthesis voice allowed by explicit opt-out of Local-only.",
        };
      }
      return {
        allowed: true,
        voice: null,
        localVerified: false,
        label: "system default voice (explicit consent, OS default speaker)",
        reason: "System default voice allowed because Local-only is explicitly disabled.",
      };
    }

    if (!prefsLoaded) {
      return {
        allowed: false,
        voice: null,
        localVerified: false,
        label: "blocked (loading privacy preferences)",
        reason: "Privacy preferences are still loading (fail-closed). Speech playback is blocked until verified.",
      };
    }

    if (voice && voice.localService === true) {
      return {
        allowed: true,
        voice,
        localVerified: true,
        label: "local device voice (OS default speaker)",
        reason: "Confirmed local synthesis voice (localService === true).",
      };
    }

    if (selectedName && voice && voice.localService !== true) {
      return {
        allowed: false,
        voice: null,
        localVerified: false,
        label: "blocked (non-local voice)",
        reason: `Blocked: selected voice "${selectedName}" is not verified as local while Local-only mode is enabled.`,
      };
    }

    return {
      allowed: false,
      voice: null,
      localVerified: false,
      label: "blocked (no verified local voice)",
      reason: "Blocked: no verified local synthesis voice (localService === true) is available. Quasnooze will not fall back to an unverified system default voice under Local-only mode.",
    };
  }

  /**
   * Select a permitted synthesis voice from getVoices().
   * Under local-only mode, ONLY returns a voice where localService === true.
   */
  function pickPermittedVoice(voices, {
    localOnly = true,
    prefsLoaded = false,
    preferredName = "",
    preferredLang = "",
  } = {}) {
    const list = Array.isArray(voices) ? voices : [];
    const strictLocal = !prefsLoaded || localOnly !== false;
    const wantedLang = String(preferredLang || "").toLowerCase().split("-")[0];

    if (preferredName) {
      const named = list.find((v) => v && v.name === preferredName);
      if (named) {
        if (!strictLocal || named.localService === true) return named;
        return null; // Never substitute silently when the user picked a non-local voice under local-only.
      }
      if (strictLocal) {
        // Selected voice isn't installed: fall through to an explicitly verified local voice only.
        return list.find((v) => v && v.localService === true && wantedLang && String(v.lang || "").toLowerCase().startsWith(wantedLang))
          || list.find((v) => v && v.localService === true)
          || null;
      }
      return null;
    }

    const localMatch = (wantedLang
      ? list.find((v) => v && v.localService === true && String(v.lang || "").toLowerCase().startsWith(wantedLang))
      : null) || list.find((v) => v && v.localService === true) || null;

    if (strictLocal) return localMatch;
    if (localMatch) return localMatch;
    return (wantedLang
      ? list.find((v) => v && String(v.lang || "").toLowerCase().startsWith(wantedLang))
      : null) || list[0] || null;
  }

  /**
   * Choose the best available voice input provider honestly.
   * NEVER silently switches from a local engine to an external browser provider.
   */
  function selectVoiceProvider({
    localOnly = true,
    prefsLoaded = false,
    windowsNativeAvailable = false,
    localStreamAvailable = false,
    localTranscribeAvailable = false,
    browserSrAvailable = false,
    browserConsent = false,
    preferredProvider = "auto",
  } = {}) {
    const strictLocal = !prefsLoaded || localOnly !== false;
    const canBrowser = !strictLocal && browserSrAvailable && browserConsent;

    if (preferredProvider === "typed") {
      return {
        id: "typed",
        label: "Typed input",
        local: true,
        usesOsDefaultDevice: false,
        available: true,
        reason: "Always available; nothing is captured from your microphone.",
      };
    }

    if (preferredProvider === "local-stream" && localStreamAvailable) {
      return {
        id: "local-stream",
        label: "Local streaming STT",
        local: true,
        usesOsDefaultDevice: false,
        available: true,
        reason: "Streaming audio stays on this machine (loopback endpoint).",
      };
    }

    if (preferredProvider === "local-whisper" && localTranscribeAvailable) {
      return {
        id: "local-whisper",
        label: "Local transcription (Whisper)",
        local: true,
        usesOsDefaultDevice: false,
        available: true,
        reason: "Recorded clips are sent to your local WHISPER_URL endpoint only.",
      };
    }

    if (preferredProvider === "windows-native" && windowsNativeAvailable) {
      return {
        id: "windows-native",
        label: "Windows native recognition",
        local: true,
        usesOsDefaultDevice: true,
        available: true,
        reason: "On-device Windows System.Speech via the Quasnooze companion host.",
      };
    }

    if (preferredProvider === "browser-sr") {
      if (canBrowser) {
        return {
          id: "browser-sr",
          label: "Browser speech recognition (external consent)",
          local: false,
          usesOsDefaultDevice: true,
          available: true,
          reason: "Browser SpeechRecognition may send audio to your browser vendor (OS default mic).",
        };
      }
      return {
        id: "typed",
        label: "Typed fallback (browser SR blocked)",
        local: true,
        usesOsDefaultDevice: false,
        available: true,
        reason: strictLocal
          ? "Local-only mode blocks browser SpeechRecognition."
          : !browserSrAvailable
            ? "Browser SpeechRecognition is unavailable in this browser."
            : "Explicit consent is required for browser SpeechRecognition.",
      };
    }

    // Automatic preference: always local engines first, never silent external fallback.
    if (localStreamAvailable) {
      return {
        id: "local-stream",
        label: "Local streaming STT",
        local: true,
        usesOsDefaultDevice: false,
        available: true,
        reason: "Configured local streaming endpoint keeps audio on this machine.",
      };
    }
    if (localTranscribeAvailable) {
      return {
        id: "local-whisper",
        label: "Local transcription (Whisper)",
        local: true,
        usesOsDefaultDevice: false,
        available: true,
        reason: "Configured local WHISPER_URL keeps audio on this machine.",
      };
    }
    if (windowsNativeAvailable) {
      return {
        id: "windows-native",
        label: "Windows native recognition",
        local: true,
        usesOsDefaultDevice: true,
        available: true,
        reason: "Run the Windows companion tray app for on-device System.Speech recognition.",
      };
    }
    if (canBrowser) {
      return {
        id: "browser-sr",
        label: "Browser speech recognition (external consent)",
        local: false,
        usesOsDefaultDevice: true,
        available: true,
        reason: "Allowed because Local-only is disabled and consent was granted (OS default mic).",
      };
    }
    return {
      id: "typed",
      label: "Typed input (no local STT engine active)",
      local: true,
      usesOsDefaultDevice: false,
      available: true,
      reason: strictLocal
        ? "Local-only mode is active and no local transcription server is configured. Use typed input, launch the Windows companion, or configure WHISPER_URL."
        : "Browser SpeechRecognition needs consent or is unavailable. Type your message instead.",
    };
  }

  /**
   * Broadcast a privacy preference update across same-origin tabs/pages so
   * every open surface immediately stops incompatible recognition or playback.
   */
  function broadcastPrefsUpdate(prefs) {
    try {
      const payload = JSON.stringify({
        localOnly: prefs?.localOnly !== false,
        voiceName: prefs?.voiceName || "",
        language: prefs?.language || "",
        continuousMode: Boolean(prefs?.continuousMode),
        updatedAt: Date.now(),
      });
      root.localStorage?.setItem(STORAGE_KEY, payload);
    } catch {
      /* private mode / quota errors must not break UI */
    }
  }

  /**
   * Read the most recent privacy snapshot without async latency.
   * Always fails closed to localOnly: true if absent or malformed.
   */
  function readCachedPrefs() {
    try {
      const raw = root.localStorage?.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      return {
        ...DEFAULT_PREFS,
        ...parsed,
        localOnly: parsed.localOnly !== false,
      };
    } catch {
      return null;
    }
  }

  /**
   * Create a live privacy controller backed by GET /api/voice/calibration.
   * Notifies subscribers on load and on every cross-tab storage change.
   */
  function createPrivacyController({ fetchFn, getHeaders, onChange } = {}) {
    let state = { ...DEFAULT_PREFS };
    const listeners = new Set();
    if (typeof onChange === "function") listeners.add(onChange);

    function emit() {
      const snap = { ...state };
      for (const fn of listeners) {
        try { fn(snap); } catch { /* listener errors must not break others */ }
      }
    }

    async function refresh() {
      try {
        const doFetch = fetchFn || root.fetch?.bind(root);
        if (!doFetch) {
          state = { ...DEFAULT_PREFS, prefsLoaded: true };
          emit();
          return { ...state };
        }
        const headers = typeof getHeaders === "function" ? getHeaders() : {};
        const res = await doFetch("/api/voice/calibration", { headers });
        if (res && res.ok) {
          const data = await res.json();
          if (data && data.profile && typeof data.profile === "object") {
            state = {
              ...DEFAULT_PREFS,
              ...data.profile,
              localOnly: data.profile.localOnly !== false,
              prefsLoaded: true,
            };
          } else {
            state = { ...DEFAULT_PREFS, prefsLoaded: true };
          }
        } else {
          // Fail-closed: preserve restrictive local-only on HTTP failure.
          state = { ...DEFAULT_PREFS, prefsLoaded: true };
        }
      } catch {
        // Fail-closed on network or parse errors.
        state = { ...DEFAULT_PREFS, prefsLoaded: true };
      }
      emit();
      return { ...state };
    }

    function applyLocal(patch) {
      if (!patch || typeof patch !== "object") return { ...state };
      state = {
        ...state,
        ...patch,
        localOnly: patch.localOnly === undefined ? state.localOnly : patch.localOnly !== false,
        prefsLoaded: true,
      };
      emit();
      return { ...state };
    }

    const ready = refresh();

    if (typeof root.addEventListener === "function") {
      root.addEventListener("storage", (event) => {
        if (event && event.key === STORAGE_KEY) {
          const cached = readCachedPrefs();
          if (cached) applyLocal(cached);
          void refresh();
        }
      });
    }

    return {
      ready,
      refresh,
      applyLocal,
      getState: () => ({ ...state }),
      subscribe(fn) {
        if (typeof fn === "function") listeners.add(fn);
        return () => listeners.delete(fn);
      },
      canUseBrowserRecognition(browserConsent = false) {
        return evaluateSpeechInput({
          localOnly: state.localOnly,
          prefsLoaded: state.prefsLoaded,
          browserConsent,
          engine: "browser-sr",
        });
      },
      checkSpeechOutput(voice, selectedName = "") {
        return evaluateSpeechOutput({
          localOnly: state.localOnly,
          prefsLoaded: state.prefsLoaded,
          voice,
          selectedName,
        });
      },
      pickVoice(voices, opts = {}) {
        return pickPermittedVoice(voices, {
          localOnly: state.localOnly,
          prefsLoaded: state.prefsLoaded,
          preferredName: opts.preferredName ?? state.voiceName,
          preferredLang: opts.preferredLang ?? state.language,
        });
      },
    };
  }

  const api = {
    STORAGE_KEY,
    CONSENT_KEY,
    DEFAULT_PREFS,
    evaluateSpeechInput,
    evaluateSpeechOutput,
    pickPermittedVoice,
    selectVoiceProvider,
    broadcastPrefsUpdate,
    readCachedPrefs,
    createPrivacyController,
  };

  root.QuasnoozeSpeechPrivacy = api;
  if (typeof module !== "undefined" && module && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
