/**
 * src/voice/calibration.js — pure, zero-dependency voice calibration logic.
 *
 * Evaluates transcript accuracy (WER / word diff), real audio RMS/peak/noise
 * levels, calibration profile validation (explicitly refusing raw audio blobs),
 * and honest summary generation (never fabricating physical-microphone evidence).
 */

export const CALIBRATION_PHRASES = Object.freeze([
  { id: "core-time", group: "core", text: "What time is it?", intent: "clock" },
  { id: "core-remind", group: "core", text: "Remind me tomorrow at 9 AM.", intent: "reminder" },
  { id: "core-docs", group: "core", text: "Open my Documents folder.", intent: "open_folder" },
  { id: "core-task", group: "core", text: "Create a task to review my project.", intent: "add_task" },
  { id: "core-notes", group: "core", text: "Search for my meeting notes.", intent: "search_docs" },
  { id: "core-timer", group: "core", text: "Set a timer for fifteen minutes.", intent: "timer" },
  { id: "in-name-time", group: "indian_english", text: "Call Ranjith at 9:30 AM on 15 January.", intent: "contact_reminder" },
  { id: "in-gst", group: "indian_english", text: "Open the Q4 GST invoice PDF.", intent: "search_docs" },
  { id: "in-city", group: "indian_english", text: "Schedule sync with Priya in Chennai at 4:45 PM.", intent: "schedule" },
  { id: "in-tech", group: "indian_english", text: "Run npm test in Quasnooze.", intent: "dev_command" },
]);

const REJECTED_AUDIO_KEYS = new Set(["audio", "recording", "pcm", "wav", "blob", "rawAudio", "samples", "base64Audio"]);

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Compute Levenshtein word alignment, WER, accuracy %, and diff tokens.
 */
export function scoreTranscript(expected, actual) {
  const exp = tokenize(expected);
  const act = tokenize(actual);
  const m = exp.length;
  const n = act.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (exp[i - 1] === act[j - 1]) dp[i][j] = dp[i - 1][j - 1];
      else dp[i][j] = 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const distance = dp[m][n];
  const wer = m === 0 ? (n === 0 ? 0 : 1) : distance / m;
  const accuracy = Math.max(0, Math.min(1, 1 - wer));

  const diff = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && exp[i - 1] === act[j - 1]) {
      diff.push({ kind: "match", word: exp[i - 1] });
      i--; j--;
    } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
      diff.push({ kind: "substitution", expected: exp[i - 1], actual: act[j - 1] });
      i--; j--;
    } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      diff.push({ kind: "missing", word: exp[i - 1] });
      i--;
    } else {
      diff.push({ kind: "extra", word: act[j - 1] });
      j--;
    }
  }
  diff.reverse();

  return {
    expectedTokens: m,
    actualTokens: n,
    edits: distance,
    wer: Number(wer.toFixed(4)),
    accuracy: Number((accuracy * 100).toFixed(1)),
    exact: distance === 0,
    diff,
  };
}

/**
 * Assess normalized float audio samples (-1..1) for silence, low level, clipping,
 * and background noise floor.
 */
export function assessAudioLevels(samples) {
  if (!samples || typeof samples.length !== "number" || samples.length === 0) {
    return {
      status: "no_signal",
      rms: 0,
      rmsDb: -96,
      peak: 0,
      clipping: false,
      silent: true,
      lowVolume: true,
      recommendation: "No audio samples received. Check microphone selection and OS permissions.",
    };
  }
  let sumSq = 0;
  let peak = 0;
  let clipCount = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Number(samples[i]) || 0;
    const abs = Math.abs(v);
    sumSq += v * v;
    if (abs > peak) peak = abs;
    if (abs >= 0.98) clipCount++;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  const rmsDb = rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(1)) : -96;
  const clipping = clipCount >= Math.max(1, Math.floor(samples.length * 0.002));
  const silent = rmsDb < -52;
  const lowVolume = !silent && rmsDb < -36;
  const loudNoise = !clipping && rmsDb > -18;

  let status = "good";
  let recommendation = "Input level looks healthy for speech recognition.";
  if (clipping) {
    status = "clipping";
    recommendation = "Audio is clipping. Lower your microphone input gain or step slightly back.";
  } else if (silent) {
    status = "silent";
    recommendation = "Microphone looks silent or muted. Check hardware mute switch and selected input device.";
  } else if (lowVolume) {
    status = "low_volume";
    recommendation = "Input volume is low. Move closer or raise microphone boost in system sound settings.";
  } else if (loudNoise) {
    status = "noisy";
    recommendation = "Signal is very loud. Verify there is no loud fan or background music near the mic.";
  }

  return {
    status,
    rms: Number(rms.toFixed(5)),
    rmsDb,
    peak: Number(peak.toFixed(4)),
    clipping,
    silent,
    lowVolume,
    recommendation,
  };
}

/**
 * Centralized speech-provider privacy decision shared by server validation,
 * tests, and documentation (mirrored in browser UI scripts).
 * Defaults fail-closed to restrictive local-only when prefs haven't loaded.
 */
export function evaluateSpeechPrivacy({
  localOnly = true,
  prefsLoaded = false,
  browserConsent = false,
  voiceLocalService = null,
  kind = "recognition",
} = {}) {
  const effectiveLocalOnly = prefsLoaded ? localOnly !== false : true;
  if (kind === "recognition") {
    if (effectiveLocalOnly) {
      return {
        allowed: false,
        provider: "blocked-by-local-only",
        location: "none",
        reason: prefsLoaded
          ? "Local-only mode is enabled. Browser SpeechRecognition may send microphone audio to an external provider and cannot guarantee on-device processing. Use the Windows native voice host, type instead, or explicitly allow browser speech in Voice Setup."
          : "Voice privacy preferences are still loading; defaulting to local-only protection. Try again once preferences finish loading.",
      };
    }
    if (!browserConsent) {
      return {
        allowed: false,
        provider: "awaiting-consent",
        location: "browser-external",
        reason: "Explicit consent is required before sending microphone audio to the browser speech provider.",
      };
    }
    return {
      allowed: true,
      provider: "browser-speech-recognition",
      location: "browser-external",
      reason: "External browser speech recognition allowed by explicit user choice.",
    };
  }
  // synthesis
  if (voiceLocalService === true) {
    return {
      allowed: true,
      provider: "local-speech-synthesis",
      location: "local-device",
      reason: "Using an installed local speech synthesis voice.",
    };
  }
  if (effectiveLocalOnly) {
    return {
      allowed: false,
      provider: "blocked-by-local-only",
      location: "none",
      reason: "Local-only mode blocks external/non-local speech synthesis voices. Install a local OS voice or explicitly allow external speech in Voice Setup.",
    };
  }
  return {
    allowed: true,
    provider: "external-speech-synthesis",
    location: "browser-external",
    reason: "Using browser/external speech synthesis voice (allowed by explicit user choice).",
  };
}

/**
 * Compute separated evidence stats so manual transcript checks NEVER contaminate
 * physical microphone accuracy or masquerade as hardware verification.
 */
export function summarizeCalibrationEvidence(phraseResults = []) {
  const list = Array.isArray(phraseResults) ? phraseResults : [];
  const mic = list.filter((r) => r && r.source === "physical-mic");
  const manual = list.filter((r) => r && r.source === "manual-transcript");
  const avg = (arr, key) => {
    const vals = arr.map((x) => x[key]).filter((v) => typeof v === "number" && Number.isFinite(v));
    return vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : null;
  };
  let evidence = "untested";
  if (mic.length > 0 && manual.length === 0) evidence = "physical-mic";
  else if (manual.length > 0 && mic.length === 0) evidence = "manual-transcript";
  else if (mic.length > 0 && manual.length > 0) evidence = "mixed";
  return {
    evidence,
    physicalMicCount: mic.length,
    physicalMicAccuracy: avg(mic, "accuracy"),
    physicalMicAvgLatencyMs: avg(mic, "latencyMs"),
    manualCount: manual.length,
    manualAccuracy: avg(manual, "accuracy"),
    totalScored: mic.length + manual.length,
  };
}

/**
 * Validate and sanitize a user voice calibration profile before persistence.
 * Refuses any raw audio recording fields by design (privacy-first).
 */
export function validateCalibrationProfile(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Voice calibration settings must be a JSON object.");
  }
  for (const key of Object.keys(input)) {
    if (REJECTED_AUDIO_KEYS.has(key)) {
      throw new Error(`Raw audio field "${key}" is rejected. Quasnooze does not retain microphone recordings.`);
    }
  }
  const language = typeof input.language === "string" && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(input.language.trim())
    ? input.language.trim()
    : "en-IN";
  const rateRaw = Number(input.speechRate);
  const speechRate = Number.isFinite(rateRaw) ? Math.min(2, Math.max(0.5, Number(rateRaw.toFixed(2)))) : 1;
  const volRaw = Number(input.speechVolume);
  const speechVolume = Number.isFinite(volRaw) ? Math.min(1, Math.max(0, Number(volRaw.toFixed(2)))) : 1;
  const noiseRaw = input.noiseFloorDb === null || input.noiseFloorDb === undefined ? null : Number(input.noiseFloorDb);
  const noiseFloorDb = noiseRaw !== null && Number.isFinite(noiseRaw) ? Math.min(0, Math.max(-96, Number(noiseRaw.toFixed(1)))) : null;
  const accRaw = input.recognitionAccuracy === null || input.recognitionAccuracy === undefined ? null : Number(input.recognitionAccuracy);
  const recognitionAccuracy = accRaw !== null && Number.isFinite(accRaw) ? Math.min(100, Math.max(0, Number(accRaw.toFixed(1)))) : null;
  const latRaw = input.avgLatencyMs === null || input.avgLatencyMs === undefined ? null : Number(input.avgLatencyMs);
  const avgLatencyMs = latRaw !== null && Number.isFinite(latRaw) && latRaw >= 0 ? Math.round(latRaw) : null;
  const phraseResults = Array.isArray(input.phraseResults)
    ? input.phraseResults.slice(0, 50).filter((r) => r && typeof r.id === "string" && ["physical-mic", "manual-transcript"].includes(r.source)).map((r) => ({
        id: r.id.slice(0, 64),
        source: r.source,
        accuracy: Math.min(100, Math.max(0, Number(r.accuracy) || 0)),
        latencyMs: typeof r.latencyMs === "number" && Number.isFinite(r.latencyMs) && r.latencyMs >= 0 ? Math.round(r.latencyMs) : null,
      }))
    : [];
  const stats = phraseResults.length ? summarizeCalibrationEvidence(phraseResults) : null;
  const allowedEvidence = ["physical-mic", "manual-transcript", "mixed", "browser-fixture", "untested"];
  const evidence = stats
    ? stats.evidence
    : allowedEvidence.includes(input.evidence) ? input.evidence : "untested";

  return {
    version: 2,
    inputDeviceId: typeof input.inputDeviceId === "string" ? input.inputDeviceId.slice(0, 200) : "",
    inputDeviceLabel: typeof input.inputDeviceLabel === "string" ? input.inputDeviceLabel.slice(0, 200) : "",
    outputDeviceId: typeof input.outputDeviceId === "string" ? input.outputDeviceId.slice(0, 200) : "",
    outputDeviceLabel: typeof input.outputDeviceLabel === "string" ? input.outputDeviceLabel.slice(0, 200) : "",
    language,
    voiceName: typeof input.voiceName === "string" ? input.voiceName.slice(0, 200) : "",
    speechRate,
    speechVolume,
    localOnly: input.localOnly !== false,
    continuousMode: Boolean(input.continuousMode),
    indianEnglishPack: Boolean(input.indianEnglishPack),
    noiseFloorDb,
    inputQuality: ["good", "low_volume", "clipping", "silent", "noisy", "no_signal", "untested"].includes(input.inputQuality)
      ? input.inputQuality
      : "untested",
    recognitionAccuracy: stats ? stats.physicalMicAccuracy : (evidence === "physical-mic" ? recognitionAccuracy : null),
    manualAccuracy: stats ? stats.manualAccuracy : (evidence === "manual-transcript" ? recognitionAccuracy : null),
    physicalMicCount: stats ? stats.physicalMicCount : (evidence === "physical-mic" ? Math.max(0, Math.floor(Number(input.phrasesTested) || 0)) : 0),
    manualCount: stats ? stats.manualCount : (evidence === "manual-transcript" ? Math.max(0, Math.floor(Number(input.phrasesTested) || 0)) : 0),
    avgLatencyMs: stats ? stats.physicalMicAvgLatencyMs : avgLatencyMs,
    phrasesTested: stats ? stats.totalScored : Math.max(0, Math.min(50, Math.floor(Number(input.phrasesTested) || 0))),
    phraseResults,
    evidence,
    deviceRoutingLimitations: {
      recognitionUsesOsDefaultMic: true,
      speechSynthesisUsesOsDefaultSpeaker: true,
    },
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Build an honest human + machine calibration summary.
 */
export function buildCalibrationSummary(profile) {
  const p = profile || {};
  const micTested = (p.physicalMicCount || 0) > 0 && typeof p.recognitionAccuracy === "number";
  const manualTested = (p.manualCount || 0) > 0 && typeof p.manualAccuracy === "number";
  const recognitionLabel = micTested
    ? `${p.recognitionAccuracy}% physical mic (${p.physicalMicCount} phrase${p.physicalMicCount === 1 ? "" : "s"})`
    : "NOT TESTED on physical mic";
  const manualLabel = manualTested
    ? `${p.manualAccuracy}% manual transcript check (${p.manualCount} phrase${p.manualCount === 1 ? "" : "s"})`
    : "None";
  const noiseLabel =
    typeof p.noiseFloorDb === "number" ? `${p.noiseFloorDb} dBFS (${p.inputQuality || "assessed"})` : "NOT MEASURED";
  const privacyLabel = p.localOnly !== false
    ? "Local-only enforced: browser SpeechRecognition & non-local TTS voices are blocked (no raw recordings retained)"
    : "External browser speech provider allowed by explicit user choice (no raw recordings retained)";
  return {
    microphone: p.inputDeviceLabel || (p.inputDeviceId ? "Selected for live meter (browser recognition uses OS default)" : "Default / not selected"),
    inputQuality: p.inputQuality || "untested",
    noiseFloor: noiseLabel,
    recognition: recognitionLabel,
    manualTranscriptCheck: manualLabel,
    speechOutput: p.voiceName ? `${p.voiceName} (${p.speechRate ?? 1}x, vol ${Math.round((p.speechVolume ?? 1) * 100)}%, OS default speaker)` : "System default voice (OS default speaker)",
    latency: typeof p.avgLatencyMs === "number" ? `${p.avgLatencyMs} ms avg (mic recognition)` : "NOT MEASURED",
    privacy: privacyLabel,
    evidence: p.evidence || "untested",
    physicalMicVerified: p.evidence === "physical-mic",
  };
}
