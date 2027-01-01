/**
 * voice/providers.js — Pluggable local wake-word, STT, and TTS provider contract.
 *
 * Zero runtime dependencies. Lets optional local neural engines (openWakeWord,
 * sherpa-onnx, whisper.cpp, faster-whisper, Piper, Kokoro) attach cleanly
 * without modifying desktop/Companion.cs's SpeechSessionGate or approval gates.
 *
 * Non-negotiable safety invariants:
 *  - Loopback-only IPC (reuses assertLoopbackHostEndpoint from native-hosts.js).
 *  - Zero silent cloud fallback: every built-in spec has cloudEgress: false.
 *  - Never reports a provider as available without a real local probe.
 *  - Custom wake phrases never weaken auth or allow approval words.
 *  - Sentence-boundary TTS splitter supports instant barge-in via AbortSignal.
 */

import { assertLoopbackHostEndpoint } from "./native-hosts.js";
import { detectLocalEngine } from "./local-stt.js";

export const VOICE_PROVIDER_KINDS = Object.freeze(["wake", "stt", "tts"]);

export const SUPPORTED_VOICE_LANGUAGES = Object.freeze([
  "en",
  "en-IN",
  "en-US",
  "hi",
  "hi-Latn",
  "ta",
  "ta-Latn",
  "te",
  "kn",
  "ml",
]);

export const VOICE_PROVIDER_SPECS = Object.freeze({
  // ── Wake-word engines ──────────────────────────────────────────────────────
  "system-speech-wake": Object.freeze({
    id: "system-speech-wake",
    kind: "wake",
    label: "Windows System.Speech Grammar Wake",
    transport: "in-process",
    defaultEndpoint: null,
    builtin: true,
    cloudEgress: false,
    supportsCustomWakePhrase: true,
    supportsOneShotCommand: true,
    languages: Object.freeze(["en-IN", "en-US", "en"]),
    statusNote: "Active built-in Windows host (compiled in CI; physical mic acceptance pending).",
    requirements: Object.freeze({ cpu: "Included with Windows", gpu: "Not required", memory: "Included with Windows" }),
  }),
  openwakeword: Object.freeze({
    id: "openwakeword",
    kind: "wake",
    label: "openWakeWord (local loopback)",
    transport: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:43121",
    builtin: false,
    cloudEgress: false,
    supportsCustomWakePhrase: true,
    supportsOneShotCommand: false,
    languages: Object.freeze(["en", "en-IN", "en-US"]),
    statusNote: "Optional local neural keyword spotter adapter; requires user-installed sidecar.",
    requirements: Object.freeze({ cpu: "Very low (keyword spotting)", gpu: "Not required", memory: "Lightweight; model files user-installed" }),
  }),
  "sherpa-onnx-wake": Object.freeze({
    id: "sherpa-onnx-wake",
    kind: "wake",
    label: "sherpa-onnx KWS (local loopback)",
    transport: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:43122",
    builtin: false,
    cloudEgress: false,
    supportsCustomWakePhrase: true,
    supportsOneShotCommand: true,
    languages: Object.freeze(["en", "en-IN", "hi", "ta", "te", "kn", "ml"]),
    statusNote: "Optional multilingual keyword spotting adapter; requires local ONNX model.",
    requirements: Object.freeze({ cpu: "Low", gpu: "Optional", memory: "ONNX model user-installed" }),
  }),

  // ── Speech-to-text (STT) engines ───────────────────────────────────────────
  "system-speech-stt": Object.freeze({
    id: "system-speech-stt",
    kind: "stt",
    label: "Windows System.Speech Dictation",
    transport: "in-process",
    defaultEndpoint: null,
    builtin: true,
    cloudEgress: false,
    streaming: false,
    languages: Object.freeze(["en-IN", "en-US", "en"]),
    statusNote: "Active built-in Windows host (zero external deps; physical mic pending).",
    requirements: Object.freeze({ cpu: "Included with Windows", gpu: "Not required", memory: "Included with Windows" }),
  }),
  "whisper-cpp": Object.freeze({
    id: "whisper-cpp",
    kind: "stt",
    label: "whisper.cpp Server (local loopback)",
    transport: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:8080",
    builtin: false,
    cloudEgress: false,
    streaming: true,
    languages: SUPPORTED_VOICE_LANGUAGES,
    statusNote: "Optional local Whisper HTTP endpoint; supports EN/IN-EN/TA/HI/TE/KN/ML.",
    requirements: Object.freeze({ cpu: "Low to moderate", gpu: "Optional (Metal/CUDA builds)", memory: "Model-dependent ggml file, user-installed" }),
  }),
  "faster-whisper": Object.freeze({
    id: "faster-whisper",
    kind: "stt",
    label: "faster-whisper Server (local loopback)",
    transport: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:8000",
    builtin: false,
    cloudEgress: false,
    streaming: true,
    languages: SUPPORTED_VOICE_LANGUAGES,
    statusNote: "Optional OpenAI-compatible local server for fast GPU/CPU transcription.",
    requirements: Object.freeze({ cpu: "Moderate", gpu: "Recommended for speed", memory: "Model-dependent, user-installed" }),
  }),
  "sherpa-onnx-stt": Object.freeze({
    id: "sherpa-onnx-stt",
    kind: "stt",
    label: "sherpa-onnx ASR (local loopback)",
    transport: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:43123",
    builtin: false,
    cloudEgress: false,
    streaming: true,
    languages: SUPPORTED_VOICE_LANGUAGES,
    statusNote: "Optional streaming local ASR adapter with Indic model support (#366).",
    requirements: Object.freeze({ cpu: "Low", gpu: "Optional", memory: "ONNX model pack user-installed" }),
  }),
  // ── On-device CLI engines (issue #181): a local child process, zero network ──
  "whisper-cpp-cli": Object.freeze({
    id: "whisper-cpp-cli",
    kind: "stt",
    label: "whisper.cpp (on-device CLI)",
    transport: "process",
    defaultEndpoint: null,
    builtin: false,
    cloudEgress: false,
    streaming: true,
    languages: SUPPORTED_VOICE_LANGUAGES,
    statusNote: "User-installed whisper-cli + ggml model, spawned per utterance; zero network, never bundled.",
    requirements: Object.freeze({ cpu: "Low to moderate", gpu: "Optional", memory: "ggml model user-installed" }),
  }),
  "sherpa-onnx-cli": Object.freeze({
    id: "sherpa-onnx-cli",
    kind: "stt",
    label: "sherpa-onnx (on-device CLI)",
    transport: "process",
    defaultEndpoint: null,
    builtin: false,
    cloudEgress: false,
    streaming: true,
    languages: SUPPORTED_VOICE_LANGUAGES,
    statusNote: "User-installed sherpa-onnx-offline + model pack, spawned per utterance; zero network, never bundled.",
    requirements: Object.freeze({ cpu: "Low", gpu: "Optional", memory: "Model pack user-installed" }),
  }),

  // ── Text-to-speech (TTS) engines ───────────────────────────────────────────
  "system-speech-tts": Object.freeze({
    id: "system-speech-tts",
    kind: "tts",
    label: "Windows System.Speech Synthesizer",
    transport: "in-process",
    defaultEndpoint: null,
    builtin: true,
    cloudEgress: false,
    streamingSentences: false,
    languages: Object.freeze(["en-IN", "en-US", "en"]),
    statusNote: "Active built-in Windows host (plain text only, no SSML).",
    requirements: Object.freeze({ cpu: "Included with Windows", gpu: "Not required", memory: "Included with Windows" }),
  }),
  piper: Object.freeze({
    id: "piper",
    kind: "tts",
    label: "Piper Neural TTS (local loopback)",
    transport: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:5000",
    builtin: false,
    cloudEgress: false,
    streamingSentences: true,
    languages: Object.freeze(["en", "en-IN", "en-US", "hi", "ta", "te", "ml"]),
    statusNote: "Optional lightweight local neural TTS with sentence-level streaming.",
    requirements: Object.freeze({ cpu: "Low (fast local CPU synthesis)", gpu: "Not required", memory: "Voice model user-installed (tens of MB per voice)" }),
  }),
  kokoro: Object.freeze({
    id: "kokoro",
    kind: "tts",
    label: "Kokoro Neural TTS (local loopback)",
    transport: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:8880",
    builtin: false,
    cloudEgress: false,
    streamingSentences: true,
    languages: Object.freeze(["en", "en-US", "en-IN", "hi"]),
    statusNote: "Optional expressive local neural TTS adapter; zero cloud upload.",
    requirements: Object.freeze({ cpu: "Moderate", gpu: "Optional", memory: "Kokoro server + voices, user-installed" }),
  }),
});

const RESERVED_WAKE_WORDS = new Set([
  "hey", "hi", "ok", "okay", "hello", "yes", "yeah", "yep", "no", "nope",
  "allow", "approve", "approved", "confirm", "confirmed", "accept", "grant",
  "continue", "proceed", "run", "execute", "delete", "send", "stop", "mute",
]);

/**
 * Validate a custom wake phrase (shared contract with desktop/Companion.cs).
 * Returns { ok: boolean, phrase: string, core: string, error: string|null }.
 */
export function validateWakePhrase(raw) {
  const collapsed = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (collapsed.length < 3 || collapsed.length > 32) {
    return { ok: false, phrase: "", core: "", error: "Wake phrase must be 3 to 32 characters." };
  }
  if (!/^[A-Za-z][A-Za-z '.-]*[A-Za-z]$/.test(collapsed)) {
    return { ok: false, phrase: "", core: "", error: "Use plain letters and spaces only." };
  }
  const normalized = collapsed.replace(/[.-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  const parts = normalized.split(" ");
  if (parts.length > 3) {
    return { ok: false, phrase: "", core: "", error: "Keep the wake phrase to 1–3 words." };
  }
  if (parts.length === 1 && RESERVED_WAKE_WORDS.has(parts[0])) {
    return { ok: false, phrase: "", core: "", error: `"${parts[0]}" is too generic or reserved for safety.` };
  }
  if (parts.length >= 2 && RESERVED_WAKE_WORDS.has(parts[parts.length - 1]) && ["yes", "allow", "approve", "confirm", "delete", "send"].includes(parts[parts.length - 1])) {
    return { ok: false, phrase: "", core: "", error: "Wake phrase cannot end with an approval or action word." };
  }
  const core = (parts[0] === "hey" || parts[0] === "ok" || parts[0] === "okay") && parts.length > 1
    ? parts.slice(1).join(" ")
    : normalized;
  if (core.length < 3 || RESERVED_WAKE_WORDS.has(core)) {
    return { ok: false, phrase: "", core: "", error: "Choose a distinct assistant name (at least 3 letters)." };
  }
  return { ok: true, phrase: normalized, core, error: null };
}

/** List provider specs filtered by kind (`wake` | `stt` | `tts`) and optional language tag. */
export function listVoiceProviders({ kind = null, language = null } = {}) {
  const lang = language ? String(language).trim() : null;
  const baseLang = lang ? lang.split("-")[0].toLowerCase() : null;
  return Object.values(VOICE_PROVIDER_SPECS).filter((spec) => {
    if (kind && spec.kind !== kind) return false;
    if (lang) {
      return spec.languages.some(
        (candidate) => candidate.toLowerCase() === lang.toLowerCase()
          || (baseLang && candidate.toLowerCase() === baseLang),
      );
    }
    return true;
  });
}

/** Validate a custom provider configuration. Refuses cloud or non-loopback endpoints. */
export function resolveVoiceProviderConfig({ id, endpoint = null, language = "en-IN" } = {}) {
  const spec = VOICE_PROVIDER_SPECS[String(id || "")];
  if (!spec) {
    throw new TypeError(`Unknown local voice provider "${id}".`);
  }
  if (spec.cloudEgress) {
    throw new Error(`Refused provider "${spec.id}": cloud egress is prohibited.`);
  }
  let origin = null;
  if (spec.transport === "http-loopback") {
    const candidate = endpoint ?? spec.defaultEndpoint;
    origin = assertLoopbackHostEndpoint(candidate);
  } else if (spec.transport === "process") {
    // A process engine has no URL to configure — its binary and model are
    // the configuration (QUASNOOZE_LOCAL_STT_*). Accepting an endpoint here
    // would silently invent a network surface the engine does not have.
    if (endpoint !== null && endpoint !== "") {
      throw new TypeError(`Voice provider "${spec.id}" is a local child process and takes no endpoint.`);
    }
  } else if (endpoint !== null && endpoint !== "") {
    origin = assertLoopbackHostEndpoint(endpoint);
  }
  const lang = String(language || "en-IN");
  const langSupported = spec.languages.some((l) => l.toLowerCase() === lang.toLowerCase()
    || l.toLowerCase() === lang.split("-")[0].toLowerCase());
  return Object.freeze({
    id: spec.id,
    kind: spec.kind,
    label: spec.label,
    transport: spec.transport,
    origin,
    language: lang,
    languageSupported: langSupported,
    cloudEgress: false,
    builtin: spec.builtin,
  });
}

/**
 * Versioned JS↔companion voice-provider selection contract (issue #402).
 *
 * validateVoiceProviderSelection is the single validation entry point: every
 * id is resolved through resolveVoiceProviderConfig (unknown ids and cloud
 * egress are refused there) and cross-checked against its kind slot, so a
 * TTS id can never land in the STT slot. Defaults are the built-in
 * System.Speech engines — selecting them explicitly reproduces today's
 * behavior, but now traceably: the selection is sent to the native host,
 * which must confirm it or refuse it by name. There is no silent fallback.
 */
export const VOICE_SELECTION_CONTRACT_VERSION = 1;

export const DEFAULT_VOICE_SELECTION = Object.freeze({
  wake: "system-speech-wake",
  stt: "system-speech-stt",
  tts: "system-speech-tts",
  language: "en-IN",
});

export function validateVoiceProviderSelection(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Voice provider selection must be an object with wake/stt/tts provider ids.");
  }
  const language = String(input.language || DEFAULT_VOICE_SELECTION.language).slice(0, 32);
  const selection = { language };
  for (const kind of ["wake", "stt", "tts"]) {
    const id = String(input[kind] || DEFAULT_VOICE_SELECTION[kind]);
    const resolved = resolveVoiceProviderConfig({ id, language });
    if (resolved.kind !== kind) {
      throw new TypeError(`Voice provider "${resolved.id}" is a ${resolved.kind} engine; it cannot be selected as ${kind}.`);
    }
    selection[kind] = resolved.id;
  }
  return Object.freeze({ version: VOICE_SELECTION_CONTRACT_VERSION, ...selection });
}

/**
 * Wire message for the native companion (`voice-selection` op). Carries each
 * kind's resolved loopback origin (null for in-process/process engines) so
 * the companion routes speech through the selected engine's actual transport
 * instead of merely recording the choice (#455).
 */
export function buildVoiceSelectionMessage(selection) {
  const valid = validateVoiceProviderSelection(selection);
  const origin = (kind) => resolveVoiceProviderConfig({ id: valid[kind], language: valid.language }).origin;
  return Object.freeze({
    op: "voice-selection",
    version: valid.version,
    wake: valid.wake,
    stt: valid.stt,
    tts: valid.tts,
    language: valid.language,
    wakeEndpoint: origin("wake"),
    sttEndpoint: origin("stt"),
    ttsEndpoint: origin("tts"),
  });
}

/**
 * Probe an optional local voice sidecar cleanly. Fails closed to `available: false`
 * without falling back to any remote or cloud endpoint.
 */
export async function probeVoiceProvider({
  id,
  endpoint = null,
  language = "en-IN",
  fetchImpl = null,
  timeoutMs = 1500,
  binary = null,
  model = null,
  env = process.env,
} = {}) {
  const resolved = resolveVoiceProviderConfig({ id, endpoint, language });
  if (resolved.transport === "process") {
    // Availability is a filesystem fact, probed without spawning or network.
    const detected = detectLocalEngine({ engine: resolved.id, binary, model, env });
    return Object.freeze({
      ...resolved,
      available: detected.available,
      reason: detected.available ? null : (detected.code === "LOCAL_STT_BINARY_MISSING" ? "BINARY_MISSING" : detected.code === "LOCAL_STT_MODEL_MISSING" ? "MODEL_MISSING" : "UNCONFIGURED"),
      note: detected.detail,
    });
  }
  if (resolved.transport === "in-process") {
    return Object.freeze({
      ...resolved,
      available: false,
      reason: "HOST_MANAGED",
      note: "Managed by the native desktop companion process.",
    });
  }
  if (typeof fetchImpl !== "function") {
    return Object.freeze({
      ...resolved,
      available: false,
      reason: "NO_PROBE_TRANSPORT",
      note: "No probe transport supplied.",
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(100, Math.min(timeoutMs, 10_000)));
  try {
    const res = await fetchImpl(`${resolved.origin}/health`, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });
    if (!res.ok) {
      return Object.freeze({
        ...resolved,
        available: false,
        reason: `HTTP_${res.status}`,
        note: `Local ${resolved.id} sidecar returned HTTP ${res.status}.`,
      });
    }
    return Object.freeze({
      ...resolved,
      available: true,
      reason: null,
      note: `Local ${resolved.id} sidecar reachable at ${resolved.origin}.`,
    });
  } catch (err) {
    return Object.freeze({
      ...resolved,
      available: false,
      reason: err?.name === "AbortError" ? "TIMEOUT" : "UNREACHABLE",
      note: `Local ${resolved.id} sidecar is not reachable; zero cloud fallback used.`,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Split streaming/final assistant text into natural sentence chunks for
 * concurrent local neural TTS (Piper / Kokoro) with bounded chunk lengths.
 * Strips control chars and never emits SSML/markup.
 */
export function splitSpeechSentences(text, { maxChunkChars = 220, maxChunks = 16 } = {}) {
  const clean = String(text ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return [];
  const rawParts = clean.match(/[^.!?\u0964]+(?:[.!?\u0964]+|$)/g) || [clean];
  const chunks = [];
  for (const part of rawParts) {
    let remaining = part.trim();
    while (remaining.length > 0 && chunks.length < maxChunks) {
      if (remaining.length <= maxChunkChars) {
        chunks.push(remaining);
        break;
      }
      let cut = remaining.lastIndexOf(" ", maxChunkChars);
      if (cut < Math.floor(maxChunkChars * 0.4)) cut = maxChunkChars;
      chunks.push(remaining.slice(0, cut).trim());
      remaining = remaining.slice(cut).trim();
    }
    if (chunks.length >= maxChunks) break;
  }
  return chunks;
}

/** Format a remaining duration (ms) as a compact Signal Ribbon timer chip label. */
export function formatTimerCountdown(remainingMs) {
  const totalSec = Math.max(0, Math.ceil(Number(remainingMs) / 1000));
  if (!Number.isFinite(totalSec)) return "00:00";
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

/** Parse simple spoken timer commands like "set timer for 5 minutes" or "timer 90 seconds". */
export function parseTimerCommand(input) {
  const lower = String(input ?? "").trim().replace(/[.!?]+$/, "").toLowerCase();
  const match = /^(?:set (?:a )?timer(?: for)?|timer(?: for)?)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)(?:\s+(?:for|called|named)\s+(.+))?$/.exec(lower);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2];
  const mult = unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1_000;
  const durationMs = Math.round(amount * mult);
  if (durationMs < 1_000 || durationMs > 24 * 3_600_000) return null;
  const label = match[3] ? match[3].trim().slice(0, 40) : "Timer";
  return { durationMs, label };
}

/**
 * Create an in-memory registry for pluggable local voice adapters.
 * Keeps zero implicit network calls and refuses cloud egress entries.
 */
export function createVoiceProviderRegistry() {
  const active = {
    wake: "system-speech-wake",
    stt: "system-speech-stt",
    tts: "system-speech-tts",
  };
  const endpoints = {};

  return {
    getActive() {
      return Object.freeze({ ...active, endpoints: { ...endpoints } });
    },
    select(id, { endpoint = null, language = "en-IN" } = {}) {
      const resolved = resolveVoiceProviderConfig({ id, endpoint, language });
      active[resolved.kind] = resolved.id;
      if (resolved.origin) endpoints[resolved.id] = resolved.origin;
      return resolved;
    },
    reset() {
      active.wake = "system-speech-wake";
      active.stt = "system-speech-stt";
      active.tts = "system-speech-tts";
      for (const k of Object.keys(endpoints)) delete endpoints[k];
    },
    snapshot(language = "en-IN") {
      return Object.freeze({
        cloudEgress: false,
        active: { ...active },
        providers: listVoiceProviders({ language }).map((s) => ({
          id: s.id,
          kind: s.kind,
          label: s.label,
          builtin: s.builtin,
          transport: s.transport,
          endpoint: endpoints[s.id] || s.defaultEndpoint,
          cloudEgress: s.cloudEgress,
          requirements: s.requirements,
        })),
      });
    },
  };
}
