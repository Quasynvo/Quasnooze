/**
 * src/onboarding.js — Hardware diagnostics, voice provider detection,
 * onboarding step persistence validation, and consent-gated Ollama setup.
 *
 * Zero external runtime dependencies. Strictly local-first and honest:
 * unavailable probes return null/"unknown", never fabricated numbers.
 */
import { existsSync, statfsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import { join } from "node:path";
import { recommendOllamaModel } from "./model-choice.js";
import { resolveStream } from "./voice/stream.js";
import { resolveLocalStream } from "./voice/local-stt.js";

const execFileAsync = promisify(execFile);

export const ONBOARDING_STEPS = Object.freeze([
  { id: "welcome", title: "Welcome", optional: false },
  { id: "privacy", title: "Privacy", optional: false },
  { id: "diagnostics", title: "System diagnostics", optional: false },
  { id: "ai", title: "AI configuration", optional: true },
  { id: "voice", title: "Voice setup", optional: true },
  { id: "permissions", title: "Permissions", optional: false },
  { id: "first_command", title: "First interaction", optional: false },
  { id: "complete", title: "Complete", optional: false },
]);

const VALID_STEP_IDS = new Set(ONBOARDING_STEPS.map((s) => s.id));

export function defaultOnboardingState() {
  return {
    version: 1,
    completed: false,
    currentStep: 0,
    completedSteps: [],
    skippedSteps: [],
    privacy: {
      localOnly: true,
      allowExternalAi: false,
      allowExternalSpeech: false,
      telemetry: false,
    },
    permissions: {
      fileAccess: false,
      workspaceAccess: true,
      appControl: false,
      memoryStorage: true,
      voiceAccess: false,
      externalConnectivity: false,
    },
    selectedModel: null,
    selectedVoiceProvider: "auto",
    firstCommandVerified: false,
    firstCommandSummary: null,
    updatedAt: null,
  };
}

export function validateOnboardingPatch(raw, existing = defaultOnboardingState()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Send a JSON onboarding object.");
  }
  const next = structuredClone({ ...defaultOnboardingState(), ...existing });

  if (typeof raw.completed === "boolean") next.completed = raw.completed;
  if (typeof raw.currentStep === "number" && Number.isInteger(raw.currentStep)) {
    next.currentStep = Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, raw.currentStep));
  }
  if (Array.isArray(raw.completedSteps)) {
    next.completedSteps = [...new Set(raw.completedSteps.filter((id) => VALID_STEP_IDS.has(String(id))))];
  }
  if (Array.isArray(raw.skippedSteps)) {
    next.skippedSteps = [...new Set(raw.skippedSteps.filter((id) => VALID_STEP_IDS.has(String(id))))];
  }
  if (raw.privacy && typeof raw.privacy === "object") {
    for (const k of ["localOnly", "allowExternalAi", "allowExternalSpeech"]) {
      if (typeof raw.privacy[k] === "boolean") next.privacy[k] = raw.privacy[k];
    }
    // Telemetry is always off in Quasnooze.
    next.privacy.telemetry = false;
  }
  if (raw.permissions && typeof raw.permissions === "object") {
    for (const k of ["fileAccess", "workspaceAccess", "appControl", "memoryStorage", "voiceAccess", "externalConnectivity"]) {
      if (typeof raw.permissions[k] === "boolean") next.permissions[k] = raw.permissions[k];
    }
  }
  if (raw.selectedModel === null) {
    next.selectedModel = null;
  } else if (typeof raw.selectedModel === "string") {
    const m = raw.selectedModel.trim();
    if (m && !/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,199}$/.test(m)) {
      throw new Error("Invalid model name.");
    }
    next.selectedModel = m || null;
  }
  if (typeof raw.selectedVoiceProvider === "string") {
    const allowed = new Set(["auto", "windows-native", "local-stream", "local-whisper", "browser-sr", "typed"]);
    if (!allowed.has(raw.selectedVoiceProvider)) throw new Error("Unsupported voice provider.");
    next.selectedVoiceProvider = raw.selectedVoiceProvider;
  }
  if (typeof raw.firstCommandVerified === "boolean") {
    next.firstCommandVerified = raw.firstCommandVerified;
  }
  if (typeof raw.firstCommandSummary === "string") {
    next.firstCommandSummary = raw.firstCommandSummary.slice(0, 240);
  }
  next.updatedAt = new Date().toISOString();
  return next;
}

/**
 * Detect available speech input providers honestly using existing server config.
 */
export function detectVoiceProviders({ config, calibration, rootDir }) {
  const localOnly = calibration?.localOnly !== false;
  const companionPath = join(rootDir, "desktop", "Companion.cs");
  const windowsNativeAvailable = process.platform === "win32" && existsSync(companionPath);
  const stream = resolveStream({ enabled: config.voiceStream, url: config.voiceStreamUrl });
  const localTranscribeAvailable = Boolean(config.whisperUrl);
  // On-device process STT (issue #181): filesystem detection only, never launched to probe.
  const localProcess = resolveLocalStream({
    enabled: Boolean(config.localSttEngine),
    engine: config.localSttEngine || "",
    binary: config.localSttBinary || null,
    model: config.localSttModel || null,
  });

  const providers = [
    {
      id: "windows-native",
      label: "Windows native recognition",
      local: true,
      available: windowsNativeAvailable,
      usesOsDefaultDevice: true,
      privacy: "On-device Windows System.Speech (audio stays on this PC).",
      setup: windowsNativeAvailable
        ? "Launch Quasnooze Desktop (tray app) to activate native voice."
        : "Available on Windows 10/11 via the Quasnooze Desktop app.",
    },
    {
      id: "local-stream",
      label: "Local streaming STT",
      local: true,
      available: Boolean(stream.available),
      usesOsDefaultDevice: false,
      privacy: "Audio streams only to your configured loopback endpoint.",
      setup: stream.available
        ? "Configured and ready."
        : "Set VOICE_STREAM=1 and a loopback VOICE_STREAM_URL to enable streaming local STT.",
    },
    {
      id: "local-process-stt",
      label: "On-device streaming STT",
      local: true,
      available: Boolean(localProcess.available),
      usesOsDefaultDevice: false,
      privacy: "Zero network: transcribed by a local child process; no server, no uploads.",
      setup: localProcess.available
        ? `Detected ${localProcess.binaryPath} (${localProcess.engine}); model ${localProcess.modelPath}.`
        : localProcess.reason === "disabled"
          ? "Optional, nothing bundled: install whisper.cpp or sherpa-onnx, set QUASNOOZE_LOCAL_STT_ENGINE + QUASNOOZE_LOCAL_STT_MODEL."
          : localProcess.detail,
    },
    {
      id: "local-whisper",
      label: "Local transcription (Whisper)",
      local: true,
      available: localTranscribeAvailable,
      usesOsDefaultDevice: false,
      privacy: "Clips stay on your local Whisper-compatible server.",
      setup: localTranscribeAvailable
        ? "Configured via WHISPER_URL."
        : "Start a local Whisper-compatible server and set WHISPER_URL (e.g. http://127.0.0.1:8080/inference).",
    },
    {
      id: "browser-sr",
      label: "Browser speech recognition",
      local: false,
      available: !localOnly,
      usesOsDefaultDevice: true,
      privacy: "May send audio to your browser vendor. Blocked while Local-only mode is enabled.",
      setup: localOnly
        ? "Blocked by Local-only privacy mode. Uncheck Local-only in Voice Calibration to opt in."
        : "Permitted by explicit opt-out of Local-only; still prompts for consent before capture.",
    },
    {
      id: "typed",
      label: "Typed fallback",
      local: true,
      available: true,
      usesOsDefaultDevice: false,
      privacy: "Always local; no microphone capture.",
      setup: "Always ready.",
    },
  ];

  const activeLocal = providers.find((p) => p.available && p.local && p.id !== "typed");
  return {
    localOnly,
    activeLocalProvider: activeLocal?.id || null,
    providers,
    setupGuidance: activeLocal
      ? ""
      : "Tip: install/launch the Windows Desktop companion or configure a local WHISPER_URL server for offline dictation.",
  };
}

function getFreeDiskBytes(targetPath) {
  try {
    const st = statfsSync(targetPath);
    if (!st || typeof st.bavail !== "number" || typeof st.bsize !== "number") return null;
    return st.bavail * st.bsize;
  } catch {
    return null;
  }
}

let cachedGpuInfo = null;
let gpuProbeInFlight = null;
async function detectGpuBestEffort() {
  if (cachedGpuInfo) return cachedGpuInfo;
  if (process.platform === "win32") {
    if (!gpuProbeInFlight) {
      gpuProbeInFlight = execFileAsync(
        "powershell",
        ["-NoProfile", "-Command", "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"],
        { encoding: "utf8", timeout: 4000, windowsHide: true },
      )
        .then(({ stdout }) => {
          const names = String(stdout || "").trim().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          cachedGpuInfo = names.length ? { detected: true, names } : { detected: false, names: [] };
          return cachedGpuInfo;
        })
        .catch(() => {
          cachedGpuInfo = { detected: false, names: [], note: "GPU probe unavailable" };
          return cachedGpuInfo;
        })
        .finally(() => { gpuProbeInFlight = null; });
    }
    return gpuProbeInFlight;
  }
  cachedGpuInfo = { detected: false, names: [], note: "GPU probe runs automatically on Windows 10/11." };
  return cachedGpuInfo;
}

/**
 * Probe local Ollama daemon without modifying anything.
 */
export async function probeOllama(ollamaHost = "http://127.0.0.1:11434") {
  const base = String(ollamaHost || "http://127.0.0.1:11434").replace(/\/+$/, "");
  // Never probe unexpected remote hosts during local diagnostics.
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return { reachable: false, models: [], error: "Invalid OLLAMA_HOST URL." };
  }
  const host = parsed.hostname;
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!isLoopback) {
    return { reachable: false, models: [], error: "Non-local OLLAMA_HOST skipped during local diagnostics." };
  }

  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return { reachable: false, models: [], error: `Ollama returned HTTP ${res.status}.` };
    const data = await res.json();
    const models = Array.isArray(data?.models)
      ? data.models.map((m) => ({
          name: m.name,
          sizeBytes: typeof m.size === "number" ? m.size : null,
          modifiedAt: m.modified_at || null,
        }))
      : [];
    return { reachable: true, host: base, models };
  } catch {
    return { reachable: false, host: base, models: [], error: "Ollama is not running on this machine." };
  }
}

/**
 * Classify local Ollama readiness honestly without equating service reachability
 * to verified model inference.
 */
export function classifyOllamaState(ollama, selectedModel = null) {
  if (!ollama || ollama.reachable !== true) {
    return {
      code: "SERVICE_UNAVAILABLE",
      serviceReachable: false,
      modelInstalled: false,
      modelSelected: Boolean(selectedModel),
      inferenceVerified: false,
      message: "Your local AI service is not running. Tasks and reminders are still available.",
    };
  }
  const models = Array.isArray(ollama.models) ? ollama.models : [];
  if (models.length === 0) {
    return {
      code: "NO_MODELS_INSTALLED",
      serviceReachable: true,
      modelInstalled: false,
      modelSelected: Boolean(selectedModel),
      inferenceVerified: false,
      message: "Quasnooze found Ollama, but no model is installed.",
    };
  }
  const names = models.map((m) => String(m?.name || "")).filter(Boolean);
  if (selectedModel && !names.some((n) => n === selectedModel || n.split(":")[0] === selectedModel)) {
    return {
      code: "SELECTED_MODEL_MISSING",
      serviceReachable: true,
      modelInstalled: false,
      modelSelected: true,
      inferenceVerified: false,
      message: `Your selected model (${selectedModel}) is not installed in Ollama. Tasks and reminders are still available.`,
    };
  }
  const active = selectedModel || names[0];
  return {
    code: "MODEL_AVAILABLE",
    serviceReachable: true,
    modelInstalled: true,
    modelSelected: Boolean(selectedModel),
    inferenceVerified: false,
    message: `Model installed: ${active}. Inference is verified after your first completed reply.`,
  };
}

export async function collectSystemDiagnostics({ config, calibration, rootDir, includeGpu = true, selectedModel = null }) {
  const totalMemBytes = os.totalmem();
  const freeMemBytes = os.freemem();
  const freeDiskBytes = getFreeDiskBytes(config.dataDir || rootDir);
  const cpus = os.cpus();
  const recommendation = recommendOllamaModel({ totalMemBytes, freeDiskBytes });
  const ollama = await probeOllama(config.llm?.ollamaUrl || config.ollamaUrl || "http://127.0.0.1:11434");
  const ollamaState = classifyOllamaState(ollama, selectedModel || config.llm?.model || null);
  const gpu = includeGpu ? await detectGpuBestEffort() : (cachedGpuInfo || { detected: false, names: [], skipped: true });
  const voice = detectVoiceProviders({ config, calibration, rootDir });

  return {
    generatedAt: new Date().toISOString(),
    os: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      type: os.type(),
    },
    node: process.version,
    cpu: {
      cores: cpus.length,
      model: cpus[0]?.model || "unknown",
    },
    memory: {
      totalGb: Number((totalMemBytes / 1024 ** 3).toFixed(1)),
      freeGb: Number((freeMemBytes / 1024 ** 3).toFixed(1)),
    },
    storage: {
      dataDir: config.dataDir,
      freeGb: freeDiskBytes !== null ? Number((freeDiskBytes / 1024 ** 3).toFixed(1)) : null,
    },
    gpu,
    ollama,
    ollamaState,
    recommendation,
    audioDevices: {
      note: "Microphone & speaker enumeration runs in your browser (Step 5) or native Windows host.",
    },
    voice,
    deterministicReady: true,
    unsignedDevBuild: process.env.QUASNOOZE_PACKAGED_UNSIGNED === "1",
  };
}
