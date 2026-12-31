/** Canonical voice session lifecycle states. */
export const VOICE_STATES = Object.freeze({
  IDLE: "IDLE",
  INITIALIZING: "INITIALIZING",
  REQUESTING_PERMISSION: "REQUESTING_PERMISSION",
  LISTENING: "LISTENING",
  TRANSCRIBING: "TRANSCRIBING",
  REVIEWING: "REVIEWING",
  PROCESSING: "PROCESSING",
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  SPEAKING: "SPEAKING",
  CANCELLING: "CANCELLING",
  CANCELLED: "CANCELLED",
  RECOVERING: "RECOVERING",
  ERROR: "ERROR",
});

/**
 * Prepare an assistant reply for speech synthesis without removing warnings,
 * uncertainty, permission prompts, or partial-completion counts.
 * Complete original text always remains visible in the chat thread.
 */
export function toSpokenText(rawText, { maxChars = 700 } = {}) {
  let s = String(rawText ?? "").replace(/\r\n/g, "\n").trim();
  if (!s) return "";
  // Replace fenced code blocks with a brief spoken note.
  s = s.replace(/```[\s\S]*?```/g, " Code block omitted; shown on screen. ");
  // Simplify markdown tables (header + separator rows) to a brief hint while keeping surrounding prose.
  s = s.replace(/(?:^|\n)\|[^\n]+\|\n\|[\s:|-]+\|(?:\n\|[^\n]+\|)*/g, "\n Table shown on screen. \n");
  // Replace raw URLs, absolute local paths, and long hex checksums/digests with brief spoken placeholders.
  s = s.replace(/https?:\/\/[^\s)]+/gi, "link shown on screen");
  s = s.replace(/(?:[A-Za-z]:\\|\/(?:home|Users|tmp|var|etc|opt|mnt)\/)[^\s,;)]+/g, "file path shown on screen");
  s = s.replace(/\b[a-f0-9]{32,}\b/gi, "checksum shown on screen");
  // Strip markdown formatting while keeping literal words.
  s = s.replace(/`([^`]+)`/g, "$1");
  s = s.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1");
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  s = s.replace(/^\s*[-*]\s+/gm, "");
  s = s.replace(/\s*\n+\s*/g, ". ").replace(/\.{2,}/g, ".").replace(/\s{2,}/g, " ").trim();
  if (s.length > maxChars) {
    const cut = s.slice(0, maxChars);
    const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    s = (lastStop > 120 ? cut.slice(0, lastStop + 1) : `${cut.trimEnd()}…`) + " Full reply is on screen.";
  }
  return s;
}

/**
 * Epoch-guarded lifecycle helper used by voice-chat.js and directly stress-tested
 * in Node (prevents stale recognition/playback callbacks from acting after cancel
 * or session replacement).
 */
export function createVoiceLifecycle() {
  let recognitionEpoch = 0;
  let playbackEpoch = 0;
  let requestEpoch = 0;
  let state = VOICE_STATES.IDLE;
  return {
    get state() { return state; },
    get recognitionEpoch() { return recognitionEpoch; },
    get playbackEpoch() { return playbackEpoch; },
    get requestEpoch() { return requestEpoch; },
    setState(next) {
      state = Object.hasOwn(VOICE_STATES, next) ? next : VOICE_STATES.IDLE;
      return state;
    },
    beginRecognition() {
      recognitionEpoch += 1;
      state = VOICE_STATES.INITIALIZING;
      return recognitionEpoch;
    },
    isCurrentRecognition(epoch) {
      return epoch === recognitionEpoch && state !== VOICE_STATES.CANCELLED && state !== VOICE_STATES.CANCELLING;
    },
    beginPlayback() {
      playbackEpoch += 1;
      state = VOICE_STATES.SPEAKING;
      return playbackEpoch;
    },
    isCurrentPlayback(epoch) {
      return epoch === playbackEpoch && state !== VOICE_STATES.CANCELLED && state !== VOICE_STATES.CANCELLING;
    },
    beginRequest() {
      requestEpoch += 1;
      state = VOICE_STATES.PROCESSING;
      return requestEpoch;
    },
    isCurrentRequest(epoch) {
      return epoch === requestEpoch && state !== VOICE_STATES.CANCELLED && state !== VOICE_STATES.CANCELLING;
    },
    cancelAll() {
      recognitionEpoch += 1;
      playbackEpoch += 1;
      requestEpoch += 1;
      state = VOICE_STATES.CANCELLED;
      return { recognitionEpoch, playbackEpoch, requestEpoch };
    },
  };
}

/** Voice-first client for the local Quasnooze chat API. */
export async function* readSse(response) {
  if (!response?.ok) throw new Error(`Assistant request failed (HTTP ${response?.status || "unknown"}).`);
  if (!response.body?.getReader) throw new Error("This browser cannot read the assistant response stream. Try the full chat panel.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", eventName = "message", data = [];
  const dispatch = () => {
    if (!data.length) { eventName = "message"; return null; }
    const item = { event: eventName, data: data.join("\n") };
    eventName = "message"; data = [];
    try { item.data = JSON.parse(item.data); } catch { /* retain plain SSE data for a useful error */ }
    return item;
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done }).replace(/\r\n/g, "\n");
      let newline;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line) { const item = dispatch(); if (item) yield item; continue; }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        const valueText = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") eventName = valueText;
        else if (field === "data") data.push(valueText);
      }
      if (done) break;
    }
    if (buffer) {
      if (buffer.startsWith("data:")) data.push(buffer.slice(5).replace(/^ /, ""));
      else if (buffer.startsWith("event:")) eventName = buffer.slice(6).replace(/^ /, "");
    }
    const item = dispatch();
    if (item) yield item;
  } finally {
    reader.releaseLock?.();
  }
}

// Imported by `node --test`, which exercises readSse in a bare V8 context with
// no DOM. Reading browser globals at module scope made the whole file fail to
// load under Node — `sessionStorage is not defined` — so the parser above is
// pure and the wiring below only runs where a document exists.
const hasDom = typeof document !== "undefined";
const $ = (id) => document.getElementById(id);
const storage = typeof sessionStorage === "undefined" ? null : sessionStorage;
const sessionId = storage?.getItem("quasnooze.voice.session") || `voice-${globalThis.crypto.randomUUID()}`;
storage?.setItem("quasnooze.voice.session", sessionId);
let activeRequest = null;
let recognition = null;
let recognitionConsented = storage?.getItem("quasnooze.voice.speech-consent") === "yes";
let listening = false;
let startingListening = false;
let sentThisUtterance = false;
const lifecycle = createVoiceLifecycle();
// Issue #171 — confidence of the speech behind the next send: undefined =
// typed, null = speech without a score (unknown, never confident), 0..1 =
// what the recogniser reported. sendMessage reads it once and clears it.
let speechOriginConfidence;
let lastAssistantText = "";
// Shared browser speech privacy policy (fail-closed, strict local TTS, cross-tab sync).
const privacyLib = globalThis.QuasnoozeSpeechPrivacy || null;
let calibrationPrefs = { localOnly: true };
let prefsLoaded = false;

function handlePrivacyUpdate(next) {
  calibrationPrefs = { ...next, localOnly: next?.localOnly !== false };
  prefsLoaded = Boolean(next?.prefsLoaded);
  if (hasDom && $("continue") && typeof calibrationPrefs.continuousMode === "boolean") {
    $("continue").checked = calibrationPrefs.continuousMode && calibrationPrefs.localOnly === false;
  }
  if (hasDom) {
    const pill = $("voicePrivacyPill");
    if (pill) {
      pill.textContent = calibrationPrefs.localOnly !== false
        ? "Local-only privacy · No audio saved"
        : "Browser speech enabled · Consent required";
    }
  }
  if (calibrationPrefs.localOnly !== false) {
    lifecycle.cancelAll();
    startingListening = false;
    if (listening && recognition) {
      try { recognition.abort(); } catch {}
      setListening(false);
      setStatus("Listening stopped: Local-only mode is enabled.", "error");
    }
    if (hasDom && window.speechSynthesis?.speaking) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
  }
}

const privacyCtrl = hasDom && privacyLib
  ? privacyLib.createPrivacyController({
      getHeaders: () => apiHeaders(false),
      onChange: handlePrivacyUpdate,
    })
  : null;

async function loadCalibrationPrefs() {
  if (privacyCtrl) {
    const st = await privacyCtrl.refresh();
    handlePrivacyUpdate(st);
    return;
  }
  try {
    const res = await fetch("/api/voice/calibration", { headers: apiHeaders() });
    if (res.ok) {
      const data = await res.json();
      if (data?.profile) {
        handlePrivacyUpdate({ ...data.profile, localOnly: data.profile.localOnly !== false, prefsLoaded: true });
        return;
      }
    }
  } catch { /* fail-closed */ }
  handlePrivacyUpdate({ localOnly: true, prefsLoaded: true });
}
const calibrationPrefsReady = privacyCtrl ? privacyCtrl.ready : (hasDom ? loadCalibrationPrefs() : Promise.resolve());
if (hasDom && !privacyCtrl) {
  window.addEventListener("storage", (e) => {
    if (e.key === "quasnooze.voice.calibration") void loadCalibrationPrefs();
  });
}

function apiHeaders(json = false) {
  const key = new URLSearchParams(location.search).get("key") || sessionStorage.getItem("pinch.key") || localStorage.getItem("pinch.key") || "";
  return { ...(json ? { "content-type": "application/json" } : {}), ...(key ? { "x-quasnooze-key": key } : {}) };
}
let speculativeClient = null;
let speculativeClientPromise = null;
let speculativeGeneration = 0;
let speculativeVoiceActive = false;
let speculativePrefetchEnabled = false;
async function getSpeculativeClient() {
  if (!speculativeClientPromise) {
    speculativeClientPromise = import("/speculative-client.js")
      .then(({ createSpeculativeClient }) => {
        speculativeClient = createSpeculativeClient({
          sessionId: () => sessionId,
          key: () => new URLSearchParams(location.search).get("key") || sessionStorage.getItem("pinch.key") || localStorage.getItem("pinch.key") || "",
          enabled: () => speculativePrefetchEnabled,
          cancel: (id, ownerSession) => fetch("/api/voice/speculative/cancel", {
            method: "POST",
            headers: apiHeaders(true),
            keepalive: true,
            body: JSON.stringify({ sessionId: ownerSession, id }),
          }).catch(() => {}),
        });
        return speculativeClient;
      })
      .catch(() => null);
  }
  return speculativeClientPromise;
}
function discardLoadedPreview(generation) {
  if (!speculativeClientPromise) return;
  void getSpeculativeClient().then((client) => {
    if (client && generation === speculativeGeneration) client.cancel();
  });
}
function armSpeculativePreview() {
  speculativeVoiceActive = false;
  speculativeGeneration += 1;
  const generation = speculativeGeneration;
  speculativeClient?.cancel();
  if (!speculativePrefetchEnabled) {
    discardLoadedPreview(generation);
    return;
  }
  speculativeVoiceActive = true;
  if (!speculativeClient) discardLoadedPreview(generation);
  else void getSpeculativeClient();
}
function closeSpeculativePreview({ preserveReady = false } = {}) {
  speculativeVoiceActive = false;
  speculativeGeneration += 1;
  if (preserveReady) return;
  const generation = speculativeGeneration;
  if (speculativeClient) speculativeClient.cancel();
  else discardLoadedPreview(generation);
}
function queueSpeculativePreview(text, confidence) {
  if (!speculativeVoiceActive || !speculativePrefetchEnabled) return Promise.resolve(null);
  const generation = speculativeGeneration;
  return getSpeculativeClient().then((client) => {
    if (!client || !speculativeVoiceActive || generation !== speculativeGeneration) return null;
    return client.schedule(text, confidence);
  }).catch(() => null);
}
function takeSpeculativePreview() {
  speculativeVoiceActive = false;
  speculativeGeneration += 1;
  const generation = speculativeGeneration;
  if (!speculativePrefetchEnabled) {
    closeSpeculativePreview();
    return null;
  }
  if (speculativeClient) return speculativeClient.take();
  discardLoadedPreview(generation);
  return null;
}
function cancelSpeculativePreview() {
  closeSpeculativePreview();
}
function addMessage(role, text, extra = "") {
  const empty = $("voiceEmpty");
  if (empty) empty.hidden = true;
  const node = document.createElement("div");
  node.className = `message ${role}${extra ? ` ${extra}` : ""}`;
  node.textContent = text;
  $("thread").append(node);
  $("thread").scrollTop = $("thread").scrollHeight;
  return node;
}
function setStatus(text, state = "ready", voiceState = null) {
  const status = $("status"); status.textContent = text; status.dataset.state = state;
  if (voiceState) {
    lifecycle.setState(voiceState);
    status.dataset.voiceState = lifecycle.state;
  }
  const mirror = $("voiceEmptyStatus"); if (mirror) mirror.textContent = text;
}
function setListening(value) {
  listening = value;
  $("mic").setAttribute("aria-pressed", String(value));
  $("mic").textContent = value ? "⏹️" : "🎙️";
  $("mic").title = value ? "Stop listening" : "Start voice input";
  if (value) setStatus("Listening · browser speech recognition (OS default mic)", "ready", VOICE_STATES.LISTENING);
}

function localVoice() {
  if (!("speechSynthesis" in window) || !window.SpeechSynthesisUtterance) return null;
  const voices = window.speechSynthesis.getVoices();
  const effectiveLocalOnly = prefsLoaded ? calibrationPrefs?.localOnly !== false : true;
  const preferredLang = calibrationPrefs?.language || $("message").lang || navigator.language || "en";
  if (privacyLib) {
    return privacyLib.pickPermittedVoice(voices, {
      localOnly: effectiveLocalOnly,
      prefsLoaded,
      preferredName: calibrationPrefs?.voiceName || "",
      preferredLang,
    });
  }
  if (calibrationPrefs?.voiceName) {
    const chosen = voices.find((v) => v.name === calibrationPrefs.voiceName);
    if (chosen && (chosen.localService === true || !effectiveLocalOnly)) return chosen;
    if (chosen && effectiveLocalOnly) return null;
  }
  return voices.find((voice) => voice.localService === true && voice.lang?.toLowerCase().startsWith(preferredLang.toLowerCase()))
    || voices.find((voice) => voice.localService === true) || null;
}
function speak(text, expectedRequestEpoch = null) {
  if (!$("speak").checked || !text || !window.speechSynthesis) return;
  if (expectedRequestEpoch !== null && !lifecycle.isCurrentRequest(expectedRequestEpoch)) return;
  const voice = localVoice();
  if (privacyLib) {
    const outCheck = privacyLib.evaluateSpeechOutput({
      localOnly: calibrationPrefs?.localOnly !== false,
      prefsLoaded,
      voice,
      selectedName: calibrationPrefs?.voiceName || "",
    });
    if (!outCheck.allowed) {
      setStatus(outCheck.reason, "error", VOICE_STATES.ERROR);
      return;
    }
  } else if (!voice || (calibrationPrefs?.localOnly !== false && voice.localService !== true)) {
    setStatus("No verified local speech voice available; reply remains on screen", "error", VOICE_STATES.ERROR);
    return;
  }
  const spoken = toSpokenText(text);
  if (!spoken) return;
  // Advance playback epoch BEFORE cancelling the previous utterance so its
  // asynchronous onend/onerror callback is ignored cleanly.
  const myEpoch = lifecycle.beginPlayback();
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(spoken);
  if (voice) utterance.voice = voice;
  if (typeof calibrationPrefs?.speechRate === "number") utterance.rate = calibrationPrefs.speechRate;
  if (typeof calibrationPrefs?.speechVolume === "number") utterance.volume = calibrationPrefs.speechVolume;
  if (calibrationPrefs?.language) utterance.lang = calibrationPrefs.language;
  const providerLabel = voice?.localService === true
    ? "Speaking · local device voice (OS default speaker)"
    : "Speaking · external/browser voice (explicit consent, OS default speaker)";
  utterance.onstart = () => {
    if (!lifecycle.isCurrentPlayback(myEpoch)) return;
    setStatus(providerLabel, "ready", VOICE_STATES.SPEAKING);
  };
  utterance.onerror = () => {
    if (!lifecycle.isCurrentPlayback(myEpoch)) return;
    setStatus("Speech playback failed; the reply is still on screen", "error", VOICE_STATES.ERROR);
  };
  utterance.onend = () => {
    if (!lifecycle.isCurrentPlayback(myEpoch)) return;
    if ($("continue").checked && calibrationPrefs?.localOnly === false) void startListening();
    else setStatus("Ready · connected to local assistant", "ready", VOICE_STATES.IDLE);
  };
  window.speechSynthesis.speak(utterance);
}
function recognitionConstructor() { return window.SpeechRecognition || window.webkitSpeechRecognition || null; }
async function startListening() {
  if (listening || startingListening) return;
  startingListening = true;
  const myEpoch = lifecycle.beginRecognition();
  try {
    // Always wait for privacy preferences before permitting recognition.
    await calibrationPrefsReady;
    if (!lifecycle.isCurrentRecognition(myEpoch)) return;
    if (calibrationPrefs?.localOnly !== false) {
      // Previously granted browser consent MUST NOT override local-only mode.
      setListening(false);
      setStatus("Local-only mode is enabled: browser SpeechRecognition is blocked (cannot guarantee on-device processing). Type instead, use the Windows native voice host, or adjust Voice Calibration.", "error", VOICE_STATES.ERROR);
      return;
    }
    const Recognition = recognitionConstructor();
    if (!Recognition) {
      setStatus("Speech recognition is unavailable in this browser. Type a message or use the Windows voice host.", "error", VOICE_STATES.ERROR);
      return;
    }
    if (!recognitionConsented) {
      const accepted = window.confirm("Browser speech recognition may send microphone audio to the browser’s speech provider. Continue? For on-device recognition, use the Windows voice host or a configured local transcription engine.");
      if (!accepted || !lifecycle.isCurrentRecognition(myEpoch)) return;
      recognitionConsented = true;
      sessionStorage.setItem("quasnooze.voice.speech-consent", "yes");
    }
    // Always create a fresh recognizer per session epoch so late callbacks
    // from a prior cancelled session cannot touch the new session.
    try { recognition?.abort(); } catch {}
    const instance = new Recognition();
    recognition = instance;
    instance.lang = calibrationPrefs?.language || localStorage.getItem("pinch.miclang") || navigator.language || "en-US";
    instance.interimResults = true;
    instance.continuous = false;
    instance.onresult = (event) => {
      if (!lifecycle.isCurrentRecognition(myEpoch) || recognition !== instance) return;
      let interim = "", finalText = "", finalScore = null, interimScore = null;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          finalText += result[0].transcript;
          // Issue #171: the recogniser's score travels with the transcript —
          // or null when the browser reports none (unknown, never confident).
          const score = Number(result[0].confidence);
          finalScore = Number.isFinite(score) && score >= 0 && score <= 1 ? score : null;
        } else {
          interim += result[0].transcript;
          const score = Number(result[0].confidence);
          interimScore = Number.isFinite(score) && score >= 0 && score <= 1 ? score : null;
        }
      }
      if (interim) {
        $("message").value = interim;
        setStatus("Listening · recognizing speech…", "ready", VOICE_STATES.TRANSCRIBING);
        void queueSpeculativePreview(interim, interimScore);
      }
      if (finalText.trim() && !sentThisUtterance) {
        sentThisUtterance = true;
        speechOriginConfidence = finalScore;
        $("message").value = finalText.trim();
        closeSpeculativePreview({ preserveReady: true });
        $("composer").requestSubmit();
      }
    };
    instance.onerror = (event) => {
      if (!lifecycle.isCurrentRecognition(myEpoch) || recognition !== instance) return;
      cancelSpeculativePreview();
      setListening(false);
      const explanations = {
        "not-allowed": "Microphone permission denied. Allow microphone access for this site and try again.",
        "service-not-allowed": "The browser speech service is unavailable or blocked. Use text input, the Windows voice host, or configure local transcription.",
        "audio-capture": "No microphone is available. Check the selected OS input device.",
        "network": "The browser speech service could not be reached. This does not indicate an Ollama problem; try text or another speech engine.",
        "no-speech": "No speech was detected. Check your microphone and try again.",
      };
      setStatus(explanations[event.error] || `Speech recognition failed (${event.error || "unknown error"}). Type your message or retry.`, "error", VOICE_STATES.ERROR);
    };
    instance.onend = () => {
      if (!lifecycle.isCurrentRecognition(myEpoch) || recognition !== instance) return;
      setListening(false);
      if (!sentThisUtterance) cancelSpeculativePreview();
      if (!sentThisUtterance && $("message").value.trim()) setStatus("Speech ended without a final transcript. Review the text and press Send.", "error", VOICE_STATES.REVIEWING);
      else if (!activeRequest) setStatus("Ready · connected to local assistant", "ready", VOICE_STATES.IDLE);
    };
    sentThisUtterance = false;
    armSpeculativePreview();
    try { instance.start(); } catch (error) {
      cancelSpeculativePreview();
      throw error;
    }
    setListening(true);
  } catch (error) {
    if (lifecycle.isCurrentRecognition(myEpoch)) {
      cancelSpeculativePreview();
      setListening(false);
      setStatus(`Could not start speech recognition: ${error.message || error}. Check microphone permissions, then retry.`, "error", VOICE_STATES.ERROR);
    }
  } finally {
    startingListening = false;
  }
}
function stopVoice() {
  void cancelSpeculativePreview();
  $("continue").checked = false;
  startingListening = false;
  lifecycle.cancelAll();
  // Use abort() rather than stop() so pending buffered audio cannot fire a
  // late final onresult that submits a request after cancellation.
  try { recognition?.abort(); } catch {}
  recognition = null;
  try { window.speechSynthesis?.cancel(); } catch {}
  activeRequest?.abort();
  activeRequest = null;
  setListening(false);
  setStatus("Voice stopped", "ready", VOICE_STATES.CANCELLED);
}
async function approve(id, allowed) {
  const response = await fetch("/api/approve", {
    method: "POST", headers: apiHeaders(true), body: JSON.stringify({ id, sessionId, allowed }),
  });
  if (!response.ok) throw new Error(`Approval response failed (HTTP ${response.status}).`);
}
async function sendMessage(text) {
  if (activeRequest) { cancelSpeculativePreview(); return; }
  const userText = text.trim();
  if (!userText) { cancelSpeculativePreview(); return; }
  const speculativeId = takeSpeculativePreview();
  // Issue #171: one send consumes the speech origin, so the confidence
  // travels with this transcript and never with a later typed message.
  const speechConfidence = speechOriginConfidence;
  speechOriginConfidence = undefined;
  addMessage("user", userText);
  $("message").value = "";
  const pending = addMessage("assistant", "Thinking with your configured model…", "pending");
  const controller = new AbortController(); activeRequest = controller;
  const myRequestEpoch = lifecycle.beginRequest();
  let answer = "", gotFinal = false;
  setStatus("Working · waiting for your local model", "checking", VOICE_STATES.PROCESSING);
  try {
    const response = await fetch("/api/chat", {
      method: "POST", headers: apiHeaders(true), signal: controller.signal,
      body: JSON.stringify({
        text: userText,
        sessionId,
        // Issue #171: absent for typed input, null for speech without a
        // score, the recogniser's number when it reported one.
        ...(speechConfidence !== undefined ? { confidence: speechConfidence } : {}),
        ...(speculativeId ? { speculativeId } : {}),
      }),
    });
    for await (const item of readSse(response)) {
      const data = item.data;
      if (item.event === "step" && data?.type === "approval") {
        setStatus("Approval required before running this action", "checking", VOICE_STATES.AWAITING_APPROVAL);
        const card = document.createElement("section"); card.className = "approval";
        const description = document.createElement("div"); description.textContent = `Approval required: ${data.description || "Review this action"}`;
        const allow = document.createElement("button"); allow.textContent = "Allow once";
        const deny = document.createElement("button"); deny.textContent = "Deny";
        allow.onclick = () => { allow.disabled = deny.disabled = true; approve(data.id, true).catch((error) => addMessage("assistant", error.message, "error")); };
        deny.onclick = () => { allow.disabled = deny.disabled = true; approve(data.id, false).catch((error) => addMessage("assistant", error.message, "error")); };
        card.append(description, allow, deny); $("thread").append(card);
      } else if (item.event === "step" && data?.type === "delta" && data.text) {
        answer += data.text; pending.textContent = answer; pending.classList.remove("pending");
      } else if (item.event === "final") {
        answer = String(data?.text || answer || "The assistant returned an empty reply."); gotFinal = true;
      } else if (item.event === "error") {
        throw new Error(data?.message || "The local assistant returned an error.");
      }
    }
    if (!lifecycle.isCurrentRequest(myRequestEpoch)) {
      pending.remove();
      return;
    }
    if (!gotFinal && !answer) throw new Error("The assistant stream ended before a final reply. Check the server output and model readiness.");
    pending.classList.remove("pending"); pending.textContent = answer;
    lastAssistantText = answer;
    storage?.setItem("quasnooze.voice.last", answer.slice(0, 220));
    speak(answer, myRequestEpoch);
    if (!$("speak").checked || !window.speechSynthesis || !localVoice()) {
      if ($("continue").checked && calibrationPrefs?.localOnly === false && lifecycle.isCurrentRequest(myRequestEpoch)) void startListening();
      else setStatus("Ready · connected to local assistant", "ready", VOICE_STATES.IDLE);
    }
  } catch (error) {
    pending.remove();
    if (error.name !== "AbortError") {
      addMessage("assistant", `${error.message}\n\nCheck that Quasnooze is running at localhost:7777 and that Ollama/model are ready (npm run doctor, then npm run brain).`, "error");
      setStatus(error.message, "error");
    }
  } finally {
    if (activeRequest === controller) activeRequest = null;
  }
}

if (hasDom) {
  $("composer").addEventListener("submit", (event) => { event.preventDefault(); void sendMessage($("message").value); });
  $("mic").addEventListener("click", () => { if (listening || startingListening) { stopVoice(); } else void startListening(); });
  $("voiceEmptyMic")?.addEventListener("click", () => { if (listening || startingListening) { stopVoice(); } else void startListening(); });
  for (const chip of document.querySelectorAll("[data-voice-prompt]")) {
    chip.addEventListener("click", () => {
      $("message").value = chip.dataset.voicePrompt || "";
      $("message").focus();
    });
  }
  const lastSummary = storage?.getItem("quasnooze.voice.last");
  if (lastSummary && $("voiceLastSummary")) {
    $("voiceLastSummary").textContent = `Last reply this session: ${lastSummary}`;
    $("voiceLastSummary").hidden = false;
  }
  $("stop").addEventListener("click", stopVoice);
  $("message").addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); $("composer").requestSubmit(); } });
  // Issue #171: a human typing means the next send is not speech.
    $("message").addEventListener("input", () => {
      speechOriginConfidence = undefined;
      void cancelSpeculativePreview();
    });
  window.addEventListener("pagehide", () => { cancelSpeculativePreview(); lifecycle.cancelAll(); try { recognition?.abort(); } catch {} recognition = null; try { window.speechSynthesis?.cancel(); } catch {} activeRequest?.abort(); activeRequest = null; });
  // Release listening cleanly if the active microphone disconnects or the browser drops offline.
  navigator.mediaDevices?.addEventListener?.("devicechange", async () => {
    if (!listening) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices?.();
      const hasMic = Array.isArray(devices) && devices.some((d) => d.kind === "audioinput");
      if (!hasMic) {
        lifecycle.cancelAll();
        try { recognition?.abort(); } catch {}
        recognition = null;
        setListening(false);
        setStatus("Microphone disconnected — listening stopped. Reconnect your mic or type your message.", "error", VOICE_STATES.ERROR);
      }
    } catch { /* ignore enumeration permission errors */ }
  });
  window.addEventListener("offline", () => {
    if (!listening) return;
    const isLocalOnly = calibrationPrefs?.localOnly !== false;
    if (!isLocalOnly) {
      lifecycle.cancelAll();
      try { recognition?.abort(); } catch {}
      recognition = null;
      setListening(false);
      setStatus("Offline — browser speech recognition is unavailable without a connection. Type instead or switch to local-only mode.", "error", VOICE_STATES.ERROR);
    }
  });

  async function checkReady() {
    try {
      const response = await fetch("/api/health", { headers: apiHeaders() });
      const health = await response.json();
      if (!response.ok) throw new Error(health.error || `Local server returned HTTP ${response.status}`);
      const wasSpeculativeEnabled = speculativePrefetchEnabled;
      speculativePrefetchEnabled = health.speculativePrefetch === true;
      if ((listening || startingListening) && wasSpeculativeEnabled !== speculativePrefetchEnabled) {
        if (speculativePrefetchEnabled) armSpeculativePreview();
        else closeSpeculativePreview();
      }
      if (health.provider === "mock") {
        setStatus("Connected to mock mode · configure Ollama for real AI", "error");
        $("setupNotice").hidden = false;
      } else {
        setStatus(`Local server ready · ${health.provider} · ${health.model || "model configured"}`, "ready");
      }
    } catch (error) {
      setStatus(`Local assistant is unreachable: ${error.message}`, "error");
      $("setupNotice").hidden = false;
    }
  }
  if ("speechSynthesis" in window) window.speechSynthesis.addEventListener?.("voiceschanged", () => {
    if ($("speak").checked && !localVoice()) setStatus("No installed local speech voice; replies will stay on screen", "error");
  });
  checkReady();
}
