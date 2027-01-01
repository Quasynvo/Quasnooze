/**
 * public/voice-setup.js — Interactive 6-step voice setup & calibration wizard.
 *
 * Uses real MediaDevices / AnalyserNode / SpeechSynthesis / SpeechRecognition
 * APIs only — zero fake audio levels, zero raw recording storage, and zero
 * execution of calibration phrases against real user data.
 */

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = "quasnooze.voice.calibration";
const TOTAL_STEPS = 6;

const DEFAULT_PHRASES = [
  { id: "core-time", group: "core", text: "What time is it?" },
  { id: "core-remind", group: "core", text: "Remind me tomorrow at 9 AM." },
  { id: "core-docs", group: "core", text: "Open my Documents folder." },
  { id: "core-task", group: "core", text: "Create a task to review my project." },
  { id: "core-notes", group: "core", text: "Search for my meeting notes." },
  { id: "core-timer", group: "core", text: "Set a timer for fifteen minutes." },
  { id: "in-name-time", group: "indian_english", text: "Call Ranjith at 9:30 AM on 15 January." },
  { id: "in-gst", group: "indian_english", text: "Open the Q4 GST invoice PDF." },
  { id: "in-city", group: "indian_english", text: "Schedule sync with Priya in Chennai at 4:45 PM." },
  { id: "in-tech", group: "indian_english", text: "Run npm test in Quasnooze." },
];

const STEP_LABELS = [
  "Privacy & Microphone Permission",
  "Device Selection",
  "Live Microphone Test",
  "Speech Recognition Calibration",
  "Speaker & Voice Output",
  "Calibration Summary",
];

let step = 0;
let allPhrases = DEFAULT_PHRASES;
let phraseIndex = 0;
let micStream = null;
let audioCtx = null;
let analyser = null;
let rafId = 0;
let reducedTimerId = 0;
const REDUCED_MOTION_TICK_MS = 250;
const reducedMotionQuery = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
let recognition = null;
let sessionEpoch = 0;
let speakStartCancelAt = null;
let activeUtterance = null;
const results = [];

const state = {
  inputDeviceId: "",
  inputDeviceLabel: "",
  outputDeviceId: "",
  outputDeviceLabel: "",
  language: "en-IN",
  voiceName: "",
  speechRate: 1,
  speechVolume: 1,
  localOnly: true,
  continuousMode: false,
  indianEnglishPack: true,
  noiseFloorDb: null,
  inputQuality: "untested",
  recognitionAccuracy: null,
  manualAccuracy: null,
  physicalMicCount: 0,
  manualCount: 0,
  avgLatencyMs: null,
  phrasesTested: 0,
  phraseResults: [],
  evidence: "untested",
};

function updateRecognitionPrivacyUi() {
  const notice = $("recPrivacyNotice");
  const btn = $("recordPhraseBtn");
  if (!notice || !btn) return;
  if (state.localOnly !== false) {
    notice.hidden = false;
    notice.className = "notice";
    notice.textContent = "Local-only mode is enabled: browser SpeechRecognition is blocked because it cannot guarantee on-device processing. Use the Windows native voice host, type below to test transcript diff scoring, or explicitly uncheck Local-only in Step 1.";
    btn.disabled = true;
    btn.title = "Blocked while Local-only mode is enabled";
  } else {
    notice.hidden = false;
    notice.className = "notice info";
    notice.textContent = "External browser speech recognition is permitted by your Step 1 choice. Note: browser SpeechRecognition uses your OS default microphone.";
    btn.disabled = false;
    btn.title = "Listen using browser SpeechRecognition (OS default microphone)";
  }
}

function apiHeaders(json = false) {
  const key = new URLSearchParams(location.search).get("key") || sessionStorage.getItem("pinch.key") || localStorage.getItem("pinch.key") || "";
  return { ...(json ? { "content-type": "application/json" } : {}), ...(key ? { "x-quasnooze-key": key } : {}) };
}

function activePhrases() {
  return state.indianEnglishPack ? allPhrases : allPhrases.filter((p) => p.group === "core");
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function scoreTranscript(expected, actual) {
  const exp = tokenize(expected);
  const act = tokenize(actual);
  const m = exp.length;
  const n = act.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = exp[i - 1] === act[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const edits = dp[m][n];
  const wer = m === 0 ? (n === 0 ? 0 : 1) : edits / m;
  const accuracy = Number((Math.max(0, Math.min(1, 1 - wer)) * 100).toFixed(1));
  const diff = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && exp[i - 1] === act[j - 1]) {
      diff.push({ kind: "match", label: exp[i - 1] });
      i--; j--;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      diff.push({ kind: "sub", label: `${exp[i - 1]}→${act[j - 1]}` });
      i--; j--;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      diff.push({ kind: "miss", label: exp[i - 1] });
      i--;
    } else {
      diff.push({ kind: "extra", label: `+${act[j - 1]}` });
      j--;
    }
  }
  diff.reverse();
  return { wer: Number(wer.toFixed(4)), accuracy, edits, diff };
}

function setLiveMic(live, text) {
  const pill = $("liveMicPill");
  pill.dataset.live = String(live);
  $("liveMicLabel").textContent = text || (live ? "MIC ON" : "MIC OFF");
}

function goToStep(next) {
  step = Math.max(0, Math.min(TOTAL_STEPS - 1, next));
  if (step !== 2) stopMicTest();
  for (let i = 0; i < TOTAL_STEPS; i++) {
    $(`step-${i}`).hidden = i !== step;
    const tab = document.querySelector(`.step-tab[data-step="${i}"]`);
    if (i === step) tab.setAttribute("aria-current", "step");
    else tab.removeAttribute("aria-current");
    if (i < step) tab.classList.add("done");
  }
  $("wizardStatus").textContent = `Step ${step + 1} of ${TOTAL_STEPS} · ${STEP_LABELS[step]}`;
  $("prevBtn").disabled = step === 0;
  $("nextBtn").disabled = step === TOTAL_STEPS - 1;
  $("nextBtn").textContent = step === TOTAL_STEPS - 2 ? "Review summary →" : "Next step →";
  if (step === 1) refreshDevices();
  if (step === 3) renderPhrase();
  if (step === 4) loadVoices();
  if (step === 5) renderSummary();
}

async function checkPermissionStatus() {
  const box = $("permStatusBox");
  if (!navigator.mediaDevices?.getUserMedia) {
    box.className = "notice err";
    box.textContent = "This browser does not support microphone capture. You can still type or use the Windows desktop host.";
    return;
  }
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({ name: "microphone" });
      box.className = status.state === "granted" ? "notice ok" : status.state === "denied" ? "notice err" : "notice info";
      box.textContent = `Microphone permission: ${status.state.toUpperCase()}.`;
      return;
    }
  } catch {}
  box.className = "notice info";
  box.textContent = "Microphone permission: prompt when you click Check / Request Microphone.";
}

async function requestMicPermission() {
  const box = $("permStatusBox");
  if (!navigator.mediaDevices?.getUserMedia) {
    box.className = "notice err";
    box.textContent = "Microphone capture unavailable in this browser. Continue with typing fallback.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    box.className = "notice ok";
    box.textContent = "Microphone permission: GRANTED. Audio stream immediately released.";
    setLiveMic(false, "MIC OFF");
    await refreshDevices();
  } catch (err) {
    box.className = "notice err";
    box.textContent = `Microphone permission refused or unavailable (${err.name}). Check browser/Windows privacy settings or skip to typing.`;
  }
}

async function refreshDevices() {
  const inSel = $("inputDevice");
  const outSel = $("outputDevice");
  if (!navigator.mediaDevices?.enumerateDevices) {
    $("deviceHint").textContent = "Device enumeration unavailable in this browser.";
    return;
  }
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    const inputs = list.filter((d) => d.kind === "audioinput");
    const outputs = list.filter((d) => d.kind === "audiooutput");
    inSel.replaceChildren(new Option("System default microphone", ""));
    inputs.forEach((d, idx) => inSel.append(new Option(d.label || `Microphone ${idx + 1}`, d.deviceId)));
    inSel.value = inputs.some((d) => d.deviceId === state.inputDeviceId) ? state.inputDeviceId : "";
    outSel.replaceChildren(new Option("System default speaker", ""));
    outputs.forEach((d, idx) => outSel.append(new Option(d.label || `Speaker ${idx + 1}`, d.deviceId)));
    outSel.value = outputs.some((d) => d.deviceId === state.outputDeviceId) ? state.outputDeviceId : "";
    $("deviceHint").textContent = `Detected ${inputs.length} microphone(s) and ${outputs.length} speaker(s).`;
  } catch {
    $("deviceHint").textContent = "Could not enumerate audio devices.";
  }
}

function drawIdleWaveform() {
  const canvas = $("waveform");
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#09111f";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = "#29364d";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, canvas.height / 2);
  ctx.lineTo(canvas.width, canvas.height / 2);
  ctx.stroke();
}

function computeRmsDb(buf) {
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    sumSq += v * v;
    if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  const rms = Math.sqrt(sumSq / buf.length);
  return { rms, peak, rmsDb: rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(1)) : -96 };
}

// Reduced motion comes from the OS query OR the app's own motion switch (app-shell.js
// sets data-motion="reduced"). Read live on every tick, so toggling either takes effect
// without a reload.
function prefersReducedMotion() {
  return document.documentElement.getAttribute("data-motion") === "reduced" || !!reducedMotionQuery?.matches;
}

function stopMicTest() {
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  if (reducedTimerId) { clearTimeout(reducedTimerId); reducedTimerId = 0; }
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  analyser = null;
  setLiveMic(false, "MIC OFF");
  $("startMicTestBtn").disabled = false;
  $("sampleNoiseBtn").disabled = true;
  $("stopMicTestBtn").disabled = true;
  drawIdleWaveform();
}

async function startMicTest() {
  stopMicTest();
  if (!navigator.mediaDevices?.getUserMedia) {
    $("noiseAdvice").className = "notice err";
    $("noiseAdvice").textContent = "Microphone capture unavailable in this browser.";
    return;
  }
  try {
    const constraints = state.inputDeviceId ? { audio: { deviceId: { exact: state.inputDeviceId } } } : { audio: true };
    micStream = await navigator.mediaDevices.getUserMedia(constraints);
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const src = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    src.connect(analyser);

    setLiveMic(true, "MIC ON");
    $("startMicTestBtn").disabled = true;
    $("sampleNoiseBtn").disabled = false;
    $("stopMicTestBtn").disabled = false;
    $("noiseAdvice").className = "notice ok";
    $("noiseAdvice").textContent = "Live microphone active. Speak naturally or stay quiet to measure background noise.";

    const canvas = $("waveform");
    const ctx = canvas.getContext("2d");
    const data = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (!analyser) return;
      analyser.getFloatTimeDomainData(data);
      const { rmsDb, peak } = computeRmsDb(data);
      const pct = Math.max(0, Math.min(100, Math.round(((rmsDb + 60) / 60) * 100)));
      $("levelMeter").value = pct;
      $("levelDb").textContent = `${rmsDb} dBFS (peak ${Math.round(peak * 100)}%)`;

      const reduced = prefersReducedMotion();
      ctx.fillStyle = "#09111f";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (reduced) {
        // Static state: one level bar instead of a moving waveform.
        ctx.fillStyle = peak >= 0.98 ? "#fb7185" : "#6ee7f9";
        ctx.fillRect(0, canvas.height * 0.4, canvas.width * (pct / 100), canvas.height * 0.2);
        reducedTimerId = setTimeout(tick, REDUCED_MOTION_TICK_MS);
        return;
      }
      ctx.strokeStyle = peak >= 0.98 ? "#fb7185" : "#6ee7f9";
      ctx.lineWidth = 2;
      ctx.beginPath();
      const slice = canvas.width / data.length;
      for (let i = 0; i < data.length; i++) {
        const y = (data[i] * 0.45 + 0.5) * canvas.height;
        if (i === 0) ctx.moveTo(0, y);
        else ctx.lineTo(i * slice, y);
      }
      ctx.stroke();
      rafId = requestAnimationFrame(tick);
    };
    tick();
  } catch (err) {
    $("noiseAdvice").className = "notice err";
    $("noiseAdvice").textContent = `Could not start microphone (${err.name}). Check device connection and permissions.`;
    stopMicTest();
  }
}

async function sampleBackgroundNoise() {
  if (!analyser) return;
  $("noiseAdvice").className = "notice info";
  $("noiseAdvice").textContent = "Measuring background noise for 2 seconds… please stay quiet.";
  const readings = [];
  const data = new Float32Array(analyser.fftSize);
  const start = Date.now();
  while (Date.now() - start < 2000 && analyser) {
    analyser.getFloatTimeDomainData(data);
    readings.push(computeRmsDb(data));
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!readings.length) return;
  const avgDb = Number((readings.reduce((s, r) => s + r.rmsDb, 0) / readings.length).toFixed(1));
  const maxPeak = Math.max(...readings.map((r) => r.peak));
  state.noiseFloorDb = avgDb;
  if (maxPeak >= 0.98) {
    state.inputQuality = "clipping";
    $("noiseAdvice").className = "notice err";
    $("noiseAdvice").textContent = `Noise peak hit clipping (${avgDb} dBFS). Lower input gain or reduce nearby noise.`;
  } else if (avgDb < -52) {
    state.inputQuality = "silent";
    $("noiseAdvice").className = "notice";
    $("noiseAdvice").textContent = `Measured ${avgDb} dBFS — very quiet or muted mic. Speak once to verify live movement.`;
  } else if (avgDb > -28) {
    state.inputQuality = "noisy";
    $("noiseAdvice").className = "notice";
    $("noiseAdvice").textContent = `Measured ${avgDb} dBFS — elevated room noise. Move closer to the mic or reduce fan/background audio.`;
  } else {
    state.inputQuality = "good";
    $("noiseAdvice").className = "notice ok";
    $("noiseAdvice").textContent = `Measured ${avgDb} dBFS — background noise looks healthy for speech recognition.`;
  }
}

function renderPhrase() {
  const list = activePhrases();
  if (phraseIndex >= list.length) phraseIndex = 0;
  const phrase = list[phraseIndex];
  $("phraseCounter").textContent = `Phrase ${phraseIndex + 1} of ${list.length}${phrase.group === "indian_english" ? " · Indian English / tech" : " · Core"}`;
  $("phraseTarget").textContent = phrase.text;
  updateRecognitionPrivacyUi();
}

function recomputeEvidenceStats() {
  const mic = results.filter((r) => r.source === "physical-mic");
  const manual = results.filter((r) => r.source === "manual-transcript");
  const avg = (arr, k) => {
    const vals = arr.map((x) => x[k]).filter((v) => typeof v === "number" && Number.isFinite(v));
    return vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : null;
  };
  state.phraseResults = results.slice();
  state.phrasesTested = mic.length + manual.length;
  state.physicalMicCount = mic.length;
  state.manualCount = manual.length;
  // NEVER blend manual transcript scores into physical-mic recognition accuracy.
  state.recognitionAccuracy = avg(mic, "accuracy");
  state.manualAccuracy = avg(manual, "accuracy");
  const micLat = avg(mic, "latencyMs");
  state.avgLatencyMs = micLat === null ? null : Math.round(micLat);
  if (mic.length > 0 && manual.length === 0) state.evidence = "physical-mic";
  else if (manual.length > 0 && mic.length === 0) state.evidence = "manual-transcript";
  else if (mic.length > 0 && manual.length > 0) state.evidence = "mixed";
  else state.evidence = "untested";
}

function applyTranscriptScore(actual, latencyMs = null, source = "manual-transcript") {
  const phrase = activePhrases()[phraseIndex];
  const scored = scoreTranscript(phrase.text, actual);
  const diffBox = $("diffLine");
  diffBox.replaceChildren();
  for (const tok of scored.diff) {
    const el = document.createElement("span");
    el.className = `tok ${tok.kind}`;
    el.textContent = tok.label;
    diffBox.append(el);
  }
  const sourceLabel = source === "physical-mic" ? "physical mic" : "manual transcript check";
  $("phraseScore").textContent = `Accuracy: ${scored.accuracy}% (WER ${(scored.wer * 100).toFixed(1)}%, ${scored.edits} edit${scored.edits === 1 ? "" : "s"}, ${sourceLabel})${latencyMs !== null ? ` · ${latencyMs} ms` : ""} · Dry-run only (nothing executed).`;
  const existingIdx = results.findIndex((r) => r.id === phrase.id);
  const entry = { id: phrase.id, accuracy: scored.accuracy, latencyMs, source };
  if (existingIdx >= 0) results[existingIdx] = entry;
  else results.push(entry);
  recomputeEvidenceStats();
}

function listenForPhrase() {
  // ENFORCE LOCAL-ONLY AT EXECUTION TIME (cannot be bypassed by stale consent).
  if (state.localOnly !== false) {
    updateRecognitionPrivacyUi();
    $("phraseScore").textContent = "Blocked: Local-only mode is enabled. Browser SpeechRecognition cannot guarantee on-device processing. Use Windows native voice host, type below, or explicitly uncheck Local-only in Step 1.";
    return;
  }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    $("phraseScore").textContent = "Browser SpeechRecognition unavailable here. Type what you heard to test diff scoring, or use the Windows voice host.";
    return;
  }
  const accepted = window.confirm("Browser speech recognition may send microphone audio to an external provider and always uses your OS default microphone. Continue?");
  if (!accepted) return;

  const epoch = ++sessionEpoch;
  if (recognition) { try { recognition.stop(); } catch {} }
  recognition = new SR();
  recognition.lang = state.language;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  const started = Date.now();
  setLiveMic(true, "LISTENING (BROWSER)");
  $("recordPhraseBtn").disabled = true;
  recognition.onresult = (ev) => {
    if (epoch !== sessionEpoch) return;
    const res = ev.results[ev.results.length - 1];
    const text = res[0]?.transcript || "";
    $("transcriptInput").value = text;
    if (res.isFinal) {
      applyTranscriptScore(text, Date.now() - started, "physical-mic");
    }
  };
  recognition.onerror = (ev) => {
    if (epoch !== sessionEpoch) return;
    $("phraseScore").textContent = `Speech engine error: ${ev.error}. You can retry or use typed fallback.`;
  };
  recognition.onend = () => {
    if (epoch !== sessionEpoch) return;
    setLiveMic(false, "MIC OFF");
    updateRecognitionPrivacyUi();
  };
  recognition.start();
}

function loadVoices() {
  const sel = $("voiceSelect");
  if (!("speechSynthesis" in window)) {
    $("speakFeedback").textContent = "Speech synthesis unavailable in this browser.";
    return;
  }
  const voices = window.speechSynthesis.getVoices();
  sel.replaceChildren(new Option("System default voice", ""));
  for (const v of voices) {
    const tag = v.localService ? "local" : "browser/external";
    sel.append(new Option(`${v.name} (${v.lang} · ${tag})`, v.name));
  }
  if (voices.some((v) => v.name === state.voiceName)) sel.value = state.voiceName;
}

function testSpeak() {
  if (!("speechSynthesis" in window)) {
    $("speakFeedback").textContent = "Speech synthesis unavailable in this browser.";
    return;
  }
  window.speechSynthesis.cancel();
  speakStartCancelAt = null;
  const privacy = globalThis.QuasnoozeSpeechPrivacy;
  const voices = window.speechSynthesis.getVoices();
  const explicitMatch = state.voiceName
    ? voices.find((v) => v && v.name === state.voiceName) || null
    : null;
  const selectedVoice = privacy
    ? privacy.pickPermittedVoice(voices, {
        localOnly: state.localOnly !== false,
        prefsLoaded: true,
        preferredName: state.voiceName || "",
        preferredLang: state.language || "",
      })
    : (explicitMatch && (state.localOnly === false || explicitMatch.localService === true)
        ? explicitMatch
        : (state.localOnly === false
            ? null
            : voices.find((v) => v && v.localService === true) || null));

  const decision = privacy
    ? privacy.evaluateSpeechOutput({
        localOnly: state.localOnly !== false,
        prefsLoaded: true,
        voice: explicitMatch && state.localOnly !== false && explicitMatch.localService !== true ? explicitMatch : selectedVoice,
        selectedName: state.voiceName || "",
      })
    : (state.localOnly !== false && (!selectedVoice || selectedVoice.localService !== true)
        ? { allowed: false, reason: "Blocked: no verified local synthesis voice (localService === true) is available under Local-only mode." }
        : {
            allowed: true,
            voice: selectedVoice,
            label: selectedVoice
              ? (selectedVoice.localService === true ? "local device voice (OS default speaker)" : "external/browser voice (explicit consent, OS default speaker)")
              : "system default voice (explicit consent, OS default speaker)",
          });

  if (!decision.allowed) {
    $("speakFeedback").textContent = decision.reason;
    return;
  }

  const u = new SpeechSynthesisUtterance("Quasnooze voice output is ready. Press Stop immediately to test interruption.");
  u.rate = state.speechRate;
  u.volume = state.speechVolume;
  u.lang = state.language;
  if (decision.voice) u.voice = decision.voice;
  activeUtterance = u;
  const voiceTag = decision.label;
  u.onstart = () => {
    if (activeUtterance !== u) return;
    $("speakFeedback").textContent = `Speaking (${voiceTag})…`;
  };
  u.onend = () => {
    if (activeUtterance !== u) return;
    if (speakStartCancelAt !== null) {
      const endMs = Math.round(performance.now() - speakStartCancelAt);
      speakStartCancelAt = null;
      $("speakFeedback").textContent = `Engine reported playback ended ${endMs} ms after cancel request (audible stop may vary by OS audio buffer).`;
    } else {
      $("speakFeedback").textContent = "Playback finished.";
    }
    activeUtterance = null;
  };
  u.onerror = () => {
    if (activeUtterance !== u) return;
    if (speakStartCancelAt !== null) {
      const endMs = Math.round(performance.now() - speakStartCancelAt);
      speakStartCancelAt = null;
      $("speakFeedback").textContent = `Cancellation acknowledged ${endMs} ms after request (audible stop not independently verified).`;
    } else {
      $("speakFeedback").textContent = "Playback failed or was interrupted.";
    }
    activeUtterance = null;
  };
  window.speechSynthesis.speak(u);
}

function stopSpeak() {
  if (!("speechSynthesis" in window)) return;
  const t0 = performance.now();
  speakStartCancelAt = t0;
  window.speechSynthesis.cancel();
  const callMs = Math.round(performance.now() - t0);
  $("speakFeedback").textContent = `Cancel requested (${callMs} ms JS call; audible stop not independently measured by browser API).`;
}

function renderSummary() {
  const grid = $("summaryGrid");
  grid.replaceChildren();
  const micText = state.physicalMicCount > 0 && state.recognitionAccuracy !== null
    ? `${state.recognitionAccuracy}% physical mic (${state.physicalMicCount} phrase${state.physicalMicCount === 1 ? "" : "s"})`
    : "NOT TESTED on physical mic";
  const manualText = state.manualCount > 0 && state.manualAccuracy !== null
    ? `${state.manualAccuracy}% manual transcript check (${state.manualCount} phrase${state.manualCount === 1 ? "" : "s"})`
    : "None";
  const items = [
    ["Microphone", state.inputDeviceLabel ? `${state.inputDeviceLabel} (meter only; recognition uses OS default)` : "Default / not selected"],
    ["Input quality & noise", state.noiseFloorDb !== null ? `${state.noiseFloorDb} dBFS (${state.inputQuality})` : "NOT TESTED"],
    ["Physical mic accuracy", micText],
    ["Manual transcript check", manualText],
    ["Response latency", state.avgLatencyMs !== null ? `${state.avgLatencyMs} ms avg (mic recognition)` : "NOT MEASURED"],
    ["Speech output", `${state.voiceName || "System default"} · ${state.speechRate}× · ${Math.round(state.speechVolume * 100)}% (OS default speaker)`],
    ["Evidence provenance", state.evidence],
    ["Privacy mode", state.localOnly ? "Local-only enforced (blocks browser SpeechRecognition & external TTS; no raw recordings)" : "External browser speech allowed by explicit choice (no raw recordings)"],
  ];
  for (const [k, v] of items) {
    const kv = document.createElement("div");
    kv.className = "kv";
    const kd = document.createElement("div");
    kd.className = "k";
    kd.textContent = k;
    const vd = document.createElement("div");
    vd.className = "v";
    vd.textContent = v;
    kv.append(kd, vd);
    grid.append(kv);
  }
}

async function saveSettings() {
  const fb = $("saveFeedback");
  fb.hidden = false;
  try {
    const res = await fetch("/api/voice/calibration", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify(state),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(body.profile));
    fb.className = "notice ok";
    fb.textContent = "Saved locally to Quasnooze (data/voice-calibration.json). Voice Chat & main chat will apply these privacy preferences immediately.";
    globalThis.QuasnoozeSpeechPrivacy?.broadcastPrefsUpdate(state);
    void loadVoiceProviders();
  } catch (err) {
    fb.className = "notice err";
    fb.textContent = `Could not save settings: ${err.message}`;
  }
}

async function loadVoiceProviders() {
  const el = $("voiceProviderPanel");
  if (!el) return;
  try {
    const res = await fetch("/api/voice/providers", { headers: apiHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const list = Array.isArray(data.providers) ? data.providers : [];
    const active = list.find((p) => p.available && p.local && p.id !== "typed");
    const items = list.map((p) => `${p.available ? "✓" : "○"} ${p.label}`).join(" · ");
    el.textContent = active
      ? `Active local engine: ${active.label}. Available: ${items}. Never silently falls back to an external provider.`
      : `No local speech-to-text server detected. Typed fallback stays active. Available: ${items}. ${data.setupGuidance || ""}`.trim();
  } catch {
    el.textContent = "Voice provider check unavailable. Typed fallback remains ready.";
  }
}

async function loadInitial() {
  try {
    const res = await fetch("/api/voice/calibration", { headers: apiHeaders() });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.phrases) && data.phrases.length) allPhrases = data.phrases;
      if (data.profile) Object.assign(state, data.profile);
    }
  } catch {}
  $("localOnly").checked = state.localOnly !== false;
  $("continuousMode").checked = Boolean(state.continuousMode);
  $("indianPack").checked = Boolean(state.indianEnglishPack);
  $("calibLang").value = state.language || "en-IN";
  $("speechRate").value = String(state.speechRate ?? 1);
  $("rateLabel").textContent = `${Number(state.speechRate ?? 1).toFixed(2)}×`;
  $("speechVolume").value = String(state.speechVolume ?? 1);
  $("volLabel").textContent = `${Math.round(Number(state.speechVolume ?? 1) * 100)}%`;
  drawIdleWaveform();
  checkPermissionStatus();
  renderPhrase();
  void loadVoiceProviders();
}

// Event bindings
document.querySelectorAll(".step-tab").forEach((btn) => {
  btn.addEventListener("click", () => goToStep(Number(btn.dataset.step)));
});
$("prevBtn").onclick = () => goToStep(step - 1);
$("nextBtn").onclick = () => goToStep(step + 1);
$("checkPermBtn").onclick = requestMicPermission;
$("skipTypingBtn").onclick = () => { location.href = "/index.html"; };
$("localOnly").onchange = (e) => {
  state.localOnly = e.target.checked;
  if (state.localOnly && recognition) {
    sessionEpoch++;
    try { recognition.stop(); } catch {}
    setLiveMic(false, "MIC OFF");
  }
  if (state.localOnly && window.speechSynthesis?.speaking) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
  globalThis.QuasnoozeSpeechPrivacy?.broadcastPrefsUpdate(state);
  updateRecognitionPrivacyUi();
};
$("continuousMode").onchange = (e) => { state.continuousMode = e.target.checked; };
$("refreshDevicesBtn").onclick = refreshDevices;
$("inputDevice").onchange = (e) => {
  state.inputDeviceId = e.target.value;
  state.inputDeviceLabel = e.target.selectedOptions[0]?.textContent || "";
};
$("outputDevice").onchange = (e) => {
  state.outputDeviceId = e.target.value;
  state.outputDeviceLabel = e.target.selectedOptions[0]?.textContent || "";
};
$("startMicTestBtn").onclick = startMicTest;
$("sampleNoiseBtn").onclick = sampleBackgroundNoise;
$("stopMicTestBtn").onclick = stopMicTest;
$("calibLang").onchange = (e) => { state.language = e.target.value; };
$("indianPack").onchange = (e) => { state.indianEnglishPack = e.target.checked; phraseIndex = 0; renderPhrase(); };
$("recordPhraseBtn").onclick = listenForPhrase;
$("nextPhraseBtn").onclick = () => { phraseIndex = (phraseIndex + 1) % activePhrases().length; $("transcriptInput").value = ""; $("diffLine").replaceChildren(); $("phraseScore").textContent = "Not scored yet."; renderPhrase(); };
$("scoreTranscriptBtn").onclick = () => {
  const val = $("transcriptInput").value.trim();
  if (!val) { $("phraseScore").textContent = "Enter or speak a transcript first."; return; }
  applyTranscriptScore(val, null, "manual-transcript");
};
$("voiceSelect").onchange = (e) => { state.voiceName = e.target.value; };
$("speechRate").oninput = (e) => { state.speechRate = Number(e.target.value); $("rateLabel").textContent = `${state.speechRate.toFixed(2)}×`; };
$("speechVolume").oninput = (e) => { state.speechVolume = Number(e.target.value); $("volLabel").textContent = `${Math.round(state.speechVolume * 100)}%`; };
$("testSpeakBtn").onclick = testSpeak;
$("stopSpeakBtn").onclick = stopSpeak;
$("saveCalibBtn").onclick = saveSettings;
$("repeatCalibBtn").onclick = () => { phraseIndex = 0; results.length = 0; goToStep(0); };

navigator.mediaDevices?.addEventListener?.("devicechange", () => { if (step === 1) refreshDevices(); });
if ("speechSynthesis" in window) window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
window.addEventListener("beforeunload", stopMicTest);

loadInitial();
