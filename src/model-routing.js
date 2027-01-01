/**
 * model-routing.js — hardware-aware task→engine routing (#452). Pure planner:
 * classifies each turn (deterministic / simple / complex / document /
 * sensitive) and picks the preferred local model from what is installed —
 * smallest suitable for simple, largest for complex/document, local-only for
 * sensitive. Wake-word/dictation resolve through voice provider selection.
 * Rules: routing never downloads (fall back to an installed model, visibly);
 * swaps and fallbacks are always announced with the configured model named;
 * unknown health (unprobed list) keeps the configured model; residency via
 * tier-based `keep_alive` instead of Ollama's unload-between-turns. The
 * agent injects the installed list (`brain.installedOllamaModels()`).
 */
import { cpus, totalmem } from "node:os";
import { resolveHardwareProfile } from "./hardware-profile.js";

export const TASK_KINDS = Object.freeze({
  DETERMINISTIC: "deterministic",
  WAKE_WORD: "wake-word",
  DICTATION: "dictation",
  SIMPLE: "simple",
  COMPLEX: "complex",
  DOCUMENT: "document",
  SENSITIVE: "sensitive",
});

/** The full routing table. Wake/dictation resolve through voice selection. */
export const ENGINE_ROUTING_TABLE = Object.freeze([
  Object.freeze({ kind: TASK_KINDS.DETERMINISTIC, engine: "fast-path (zero-token deterministic execution)" }),
  Object.freeze({ kind: TASK_KINDS.WAKE_WORD, engine: "selected wake-word provider" }),
  Object.freeze({ kind: TASK_KINDS.DICTATION, engine: "selected transcription provider" }),
  Object.freeze({ kind: TASK_KINDS.SIMPLE, engine: "smallest suitable installed local model, else the selected model" }),
  Object.freeze({ kind: TASK_KINDS.COMPLEX, engine: "largest installed local model, else the selected model" }),
  Object.freeze({ kind: TASK_KINDS.DOCUMENT, engine: "document retrieval tools + local reasoning model" }),
  Object.freeze({ kind: TASK_KINDS.SENSITIVE, engine: "local-only model; cloud fallback disabled" }),
]);

export function engineForKind(kind, { wakeProvider = null, sttProvider = null } = {}) {
  const row = ENGINE_ROUTING_TABLE.find((entry) => entry.kind === kind);
  if (!row) return null;
  if (kind === TASK_KINDS.WAKE_WORD) return wakeProvider ? `wake-word provider: ${wakeProvider}` : row.engine;
  if (kind === TASK_KINDS.DICTATION) return sttProvider ? `transcription provider: ${sttProvider}` : row.engine;
  return row.engine;
}

const SENSITIVE_RE = /\b(password|passphrase|passcode|secret key|api[_ -]?key|private key|access token|medical record|diagnosis|patient|therapy|psychiatrist|salary|payroll|bank account|credit card|aadhaar|pan card|social security|diary|journal entry)\b/i;
const DOCUMENT_RES = [
  /\b(in|from|search|find|look(?:ing)? in|check|open|read|summar(?:ise|ize)|summarise|quote|what does)\b[^.?\n]{0,60}\b(documents?|files?|pdf|folder|notes?|invoice|contract|report|spreadsheet|letter)\b/i,
  /\b[\w .-]+\.(pdf|docx?|xlsx?|csv|md|txt)\b/i,
  /\b(document|pdf|invoice|contract)\s+(says|say|contain|contains|mention|mentions)\b/i,
];
const DETERMINISTIC_RES = [
  /^(set|start|stop|cancel|restart)\s+(a\s+)?(timer|alarm|reminder)\b/i,
  /^\s*(what is|calculate|compute)?\s*[\d][\d\s,.]*\s*[-+*/x×]\s*[\d][\d\s,.]*\s*(?:[-+*/x×][\d][\d\s,.]*\s*)?(?:=\s*)?\??\s*$/i,
  /^(what time|what'?s the time|current time|date today)\b/i,
];
const COMPLEX_RES = [
  /\bstep by step\b/i,
  /\b(analy[sz]e|compare and contrast|pros and cons|explain why|design a|debug|refactor|prove|derive|write (?:a |an |me )?(?:program|script|essay|plan|strategy|proof))\b/i,
  /```/,
];

export function classifyTask({ text = "", hasAttachments = false } = {}) {
  const value = String(text || "");
  const reasons = [];
  if (SENSITIVE_RE.test(value)) reasons.push("sensitive-markers");
  const sensitive = reasons.length > 0;
  const documentLike = hasAttachments || DOCUMENT_RES.some((re) => re.test(value));
  if (documentLike) reasons.push(hasAttachments ? "attachments-present" : "document-reference");
  if (DETERMINISTIC_RES.some((re) => re.test(value.trim()))) reasons.push("deterministic-shape");
  const complexLike = COMPLEX_RES.some((re) => re.test(value))
    || value.length > 700
    || (value.match(/\?/g) || []).length >= 3;
  if (complexLike) reasons.push("complexity-markers");

  let kind = TASK_KINDS.SIMPLE;
  if (sensitive) kind = TASK_KINDS.SENSITIVE;
  else if (documentLike) kind = TASK_KINDS.DOCUMENT;
  else if (reasons.includes("deterministic-shape")) kind = TASK_KINDS.DETERMINISTIC;
  else if (complexLike) kind = TASK_KINDS.COMPLEX;
  return Object.freeze({ kind, reasons: Object.freeze(reasons) });
}

/** Approximate parameter size in billions from a model tag (`qwen3:8b` → 8). */
export function modelSizeBillions(model) {
  const match = /(?:^|[:\-_/])(\d+(?:\.\d+)?)b(?:$|[:\-_/.\[])/.exec(String(model || "").toLowerCase());
  if (!match) return null;
  const size = Number(match[1]);
  return Number.isFinite(size) && size > 0 ? size : null;
}

function largestInstalled(models) {
  let best = null;
  let bestSize = -1;
  for (const model of models) {
    const size = modelSizeBillions(model);
    if (size !== null && size > bestSize) { best = model; bestSize = size; }
  }
  return best;
}

function smallestInstalled(models, floor = 1) {
  let best = null;
  let bestSize = Infinity;
  for (const model of models) {
    const size = modelSizeBillions(model);
    if (size !== null && size >= floor && size < bestSize) { best = model; bestSize = size; }
  }
  return best;
}

/**
 * Plan the ordered candidate chain for one turn. `configured` is the selected
 * {provider, model}; `installedModels` is the probed local list or null when
 * unknown. Uninstalled candidates are dropped when health is known; the
 * configured model remains last resort when nothing installed can answer.
 */
export function planModelCandidates({ classification, configured, installedModels = null } = {}) {
  const kind = classification?.kind || TASK_KINDS.SIMPLE;
  const reasons = [...(classification?.reasons || [])];
  const base = { provider: configured.provider, model: configured.model };
  const localOnly = kind === TASK_KINDS.SENSITIVE || kind === TASK_KINDS.DOCUMENT;
  const known = Array.isArray(installedModels);
  const installed = known ? installedModels.filter((m) => typeof m === "string" && m) : [];
  let candidates = [base];
  let planNotice = null;

  const prefer = (model, why) => {
    if (!model || model === base.model) return;
    reasons.push(why);
    candidates = [{ provider: "ollama", model }, base];
  };

  if (configured.provider !== "ollama") {
    if (localOnly && installed.length > 0) {
      const local = largestInstalled(installed) || installed[0];
      candidates = [{ provider: "ollama", model: local }];
      reasons.push("local-only-with-installed-model");
      planNotice = kind === TASK_KINDS.SENSITIVE
        ? `Keeping this sensitive task on this machine: using local model ${local} instead of your selected ${base.provider}/${base.model}. Nothing was downloaded.`
        : `Keeping this document task on this machine: using local model ${local} for reasoning instead of your selected ${base.provider}/${base.model}. Nothing was downloaded.`;
    } else if (localOnly && known) {
      reasons.push("local-only-without-installed-model");
      planNotice = `This looks like a ${kind} task, but no local model is installed, so it runs on your selected ${base.provider}/${base.model}. Run \`npm run first-answer\` to install a local model — no download was started.`;
    }
    return Object.freeze({ kind, candidates, localOnly, planNotice, reasons: Object.freeze(reasons) });
  }

  // Local provider: tier preference, then health filtering.
  if (kind === TASK_KINDS.COMPLEX || kind === TASK_KINDS.DOCUMENT) {
    prefer(largestInstalled(installed), kind === TASK_KINDS.DOCUMENT ? "document-prefers-largest" : "complex-prefers-largest");
  } else if (kind === TASK_KINDS.SIMPLE) {
    prefer(smallestInstalled(installed), "simple-prefers-smallest");
  }

  if (known) {
    const missing = (entry) => !installed.includes(entry.model);
    const healthy = candidates.filter((entry) => !missing(entry));
    if (healthy.length > 0) {
      if (candidates.some(missing)) reasons.push("selected-not-installed");
      candidates = healthy;
    } else {
      reasons.push("no-installed-candidate");
    }
  }

  const first = candidates[0];
  if (first && (first.provider !== base.provider || first.model !== base.model)) {
    if (reasons.includes("selected-not-installed")) {
      planNotice = `Your selected model ${base.model} is not installed, so this turn uses ${first.provider}/${first.model}. No download was started; run \`npm run first-answer\` to pull ${base.model}.`;
    } else if (kind === TASK_KINDS.COMPLEX) {
      planNotice = `Routing this complex task to the largest installed local model (${first.model}); your selected model remains ${base.model}.`;
    } else if (kind === TASK_KINDS.DOCUMENT) {
      planNotice = `Routing this document task to local model ${first.model} for reasoning; your selected model remains ${base.model}.`;
    } else if (kind === TASK_KINDS.SIMPLE) {
      planNotice = `Routing this simple task to the smaller installed local model (${first.model}) for a faster reply; your selected model remains ${base.model}.`;
    }
  }

  // Dedupe while preserving order.
  const seen = new Set();
  candidates = candidates.filter((entry) => {
    const key = `${entry.provider}:${entry.model}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return Object.freeze({ kind, candidates, localOnly, planNotice, reasons: Object.freeze(reasons) });
}

const KEEP_ALIVE_DURATION = /^-1$|^\d+(\.\d+)?(ns|us|µs|ms|s|m|h)$/;

/** Resident time per hardware tier (low RAM pays most per reload); valid PINCH_KEEP_ALIVE wins. */
export function keepAliveForTier(tier, override = undefined) {
  if (typeof override === "number" && (override === -1 || (Number.isFinite(override) && override >= 0))) return String(override);
  if (typeof override === "string" && KEEP_ALIVE_DURATION.test(override.trim())) return override.trim();
  if (tier === "low") return "30m";
  if (tier === "high") return "5m";
  return "10m";
}

/** This machine's hardware tier, for callers that do not carry a profile. */
export function currentHardwareTier() {
  return resolveHardwareProfile({ totalMemBytes: totalmem(), cpuCount: cpus().length }).tier;
}
