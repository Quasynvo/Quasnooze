/**
 * src/beta-feedback.js — Local-first private beta feedback log and redacted export builder.
 *
 * Feedback stays strictly in data/beta-feedback.json unless the owner explicitly
 * exports and shares a previewed JSON package. Zero automatic network uploads or
 * public GitHub issue creation.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { arch, platform, release } from "node:os";
import { dirname, join } from "node:path";

export const FEEDBACK_CATEGORIES = Object.freeze([
  { id: "something_didnt_work", label: "Something did not work" },
  { id: "misunderstood_request", label: "AI misunderstood my request" },
  { id: "incorrect_answer", label: "Incorrect answer" },
  { id: "incorrect_action", label: "Incorrect computer action" },
  { id: "slow_performance", label: "Slow performance" },
  { id: "confusing_ui", label: "Confusing interface" },
  { id: "voice_recognition", label: "Voice recognition problem" },
  { id: "installation", label: "Installation problem" },
  { id: "missing_capability", label: "Missing capability" },
  { id: "general_suggestion", label: "General suggestion" },
]);

const VALID_CATEGORY_IDS = new Set(FEEDBACK_CATEGORIES.map((c) => c.id));
const MAX_ENTRIES = 200;
const MAX_TEXT = 2000;

export const EXCLUDED_BY_DEFAULT = Object.freeze([
  "Personal conversations",
  "Raw microphone recordings",
  "Document contents",
  "Credentials and API keys",
  "Full personal filesystem paths",
  "Private memories",
  "Environment variable values",
]);

/** Redact obvious secrets and full user filesystem paths from user-supplied text. */
export function redactBetaText(input) {
  let text = String(input ?? "").slice(0, MAX_TEXT);
  // Bearer/API tokens
  text = text.replace(/\b(sk-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]{20,}|xox[baprs]-[a-zA-Z0-9-]{12,})/g, "[REDACTED_TOKEN]");
  text = text.replace(/(bearer\s+)[a-zA-Z0-9._-]{16,}/gi, "$1[REDACTED_TOKEN]");
  // Key=value credentials
  text = text.replace(/(\b(?:PINCH_KEY|QUASNOOZE_KEY|API_KEY|OPENAI_API_KEY|TELEGRAM_TOKEN|DISCORD_TOKEN|PASSWORD|SECRET)\s*[=:]\s*)[^\s,;]+/gi, "$1[REDACTED]");
  // Windows and POSIX user home paths
  text = text.replace(/[A-Za-z]:\\Users\\[^\\/\s]+(?:\\[^\\/\s]+)*/g, "<USER_PATH>");
  text = text.replace(/\/(?:Users|home)\/[^/\s]+(?:\/[^/\s]+)*/g, "<USER_PATH>");
  return text.trim();
}

function writeAtomicJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, filePath);
}

export function createBetaFeedbackStore(dataDir) {
  const filePath = join(dataDir, "beta-feedback.json");

  function load() {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function save(entries) {
    writeAtomicJson(filePath, entries.slice(-MAX_ENTRIES));
  }

  function add(raw = {}, meta = {}) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Send a JSON feedback object.");
    }
    const category = String(raw.category || "").trim();
    if (!VALID_CATEGORY_IDS.has(category)) {
      throw new Error("Choose a valid feedback category.");
    }
    const steps = String(raw.steps || "").trim();
    if (steps.length < 3 || steps.length > MAX_TEXT) {
      throw new Error("Describe what happened (3–2,000 characters).");
    }
    const includeDiagnostics = raw.includeDiagnostics === true;
    const entry = {
      id: `fb-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
      createdAt: new Date().toISOString(),
      category,
      steps: steps.slice(0, MAX_TEXT),
      expected: String(raw.expected || "").trim().slice(0, 600),
      includeDiagnostics,
      selectedModel: typeof meta.model === "string" ? meta.model.slice(0, 120) : null,
      appVersion: typeof meta.appVersion === "string" ? meta.appVersion.slice(0, 40) : "1.0.0",
    };
    const entries = load();
    entries.push(entry);
    save(entries);
    return entry;
  }

  function remove(id) {
    const entries = load();
    const next = entries.filter((e) => e.id !== String(id || ""));
    save(next);
    return entries.length - next.length;
  }

  function clear() {
    save([]);
  }

  /**
   * Build a strictly allowlisted, previewable export package.
   * Never includes conversations, raw audio, documents, memories, secrets, or raw paths.
   */
  function buildExportPackage({ entryIds = null, includeDiagnostics = false, diagnostics = null, appVersion = "1.0.0", model = null } = {}) {
    const all = load();
    const chosen = Array.isArray(entryIds) && entryIds.length
      ? all.filter((e) => entryIds.includes(e.id))
      : all;

    const redactedDiagnostics = includeDiagnostics && diagnostics && typeof diagnostics === "object"
      ? {
          ollamaReachable: diagnostics.ollama?.reachable === true,
          platform: platform(),
          arch: arch(),
          nodeVersion: process.version,
          memoryGb: Number.isFinite(diagnostics.system?.totalMemoryGb) ? diagnostics.system.totalMemoryGb : null,
          voiceProvidersAvailable: Array.isArray(diagnostics.voiceProviders)
            ? diagnostics.voiceProviders.filter((p) => p?.available).map((p) => String(p.id))
            : [],
        }
      : null;

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      localOnlyNotice: "Review every field before sharing. Nothing is uploaded automatically.",
      excludedByDefault: [...EXCLUDED_BY_DEFAULT],
      environment: {
        appVersion: String(appVersion || "1.0.0"),
        osPlatform: platform(),
        osArch: arch(),
        osRelease: release().split(".").slice(0, 3).join("."),
        selectedModel: model ? redactBetaText(String(model)) : null,
      },
      diagnostics: redactedDiagnostics,
      entries: chosen.map((e) => ({
        id: e.id,
        createdAt: e.createdAt,
        category: e.category,
        reproductionSteps: redactBetaText(e.steps),
        expectedBehavior: redactBetaText(e.expected || ""),
        selectedModel: e.selectedModel ? redactBetaText(e.selectedModel) : null,
      })),
    };
  }

  return {
    filePath,
    list: load,
    add,
    remove,
    clear,
    buildExportPackage,
  };
}
