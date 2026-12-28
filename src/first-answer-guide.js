/**
 * first-answer-guide.js — Deterministic onboarding state machine guiding users
 * from scripted demo mode to their first verified real local AI answer (issue #356).
 *
 * Reuses formatModelDownloadEstimate() so custom tags never show a misleading
 * download size estimate.
 */
import { formatModelDownloadEstimate, recommendOllamaModel } from "./model-choice.js";

export function evaluateFirstAnswerStep({
  totalMemBytes = 0,
  freeDiskBytes = null,
  ollamaReachable = false,
  installedModels = [],
  selectedModel = "",
  firstRealAnswerVerified = false,
} = {}) {
  const rec = recommendOllamaModel({ totalMemBytes, freeDiskBytes });
  const chosen = String(selectedModel || installedModels[0] || rec.model).trim();
  const installed = Array.isArray(installedModels) ? installedModels.map(String) : [];

  if (!ollamaReachable) {
    return {
      step: "CHECK_OLLAMA",
      ready: false,
      mode: "DEMO_MODE",
      recommendedModel: rec.model,
      estimatedDownload: formatModelDownloadEstimate(rec.model, rec),
      title: "Start Ollama on your computer",
      detail: "Quasnooze is running in offline/demo mode. Install and start Ollama to unlock real private answers.",
      nextCommand: "ollama serve",
      diskWarning: rec.diskWarning,
    };
  }

  if (!installed.includes(chosen)) {
    return {
      step: "PULL_MODEL",
      ready: false,
      mode: "LOCAL_CONNECTED_NO_MODEL",
      selectedModel: chosen,
      recommendedModel: rec.model,
      estimatedDownload: formatModelDownloadEstimate(chosen, rec),
      title: `Download ${chosen}`,
      detail: `Selected model is not installed yet (${formatModelDownloadEstimate(chosen, rec)}). Re-running resumes interrupted downloads.`,
      nextCommand: `ollama pull ${chosen}`,
      diskWarning: rec.diskWarning,
    };
  }

  if (!firstRealAnswerVerified) {
    return {
      step: "VERIFY_FIRST_ANSWER",
      ready: true,
      mode: "LOCAL_MODEL_READY",
      selectedModel: chosen,
      recommendedModel: rec.model,
      estimatedDownload: "already installed",
      title: "Send one test prompt to confirm live inference",
      detail: `${chosen} is installed locally. Send a short question to verify end-to-end generation.`,
      nextCommand: "npm run brain",
      diskWarning: null,
    };
  }

  return {
    step: "FIRST_VERIFIED_ANSWER",
    ready: true,
    mode: "LIVE_VERIFIED",
    selectedModel: chosen,
    recommendedModel: rec.model,
    estimatedDownload: "already installed",
    title: "Local AI is verified and ready",
    detail: `${chosen} answered live on this machine with zero cloud account required.`,
    nextCommand: null,
    diskWarning: null,
  };
}
