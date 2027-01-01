/**
 * document-session.js — ask a local document, hear a cited answer (issue #193).
 *
 * Composes the pieces that already carry guarantees on their own:
 *
 *   - `searchDocuments` (documents.js) — bounded, in-memory BM25 over an
 *     explicit workspace folder; symlinks never followed, every candidate
 *     re-checked against the caller's workspace policy, passages treated as
 *     untrusted data.
 *   - the per-turn source registry (sources.js) — only passages retrieved
 *     during this call can be cited, and `validateCitations` (citations.js)
 *     reports any marker that names nothing. Registration itself is shared
 *     with the `search_documents` tool (`registerDocumentHit` in tools.js),
 *     so a passage gets the identical reference on screen and in speech.
 *   - the local voice provider registry (providers.js) — every TTS id is
 *     resolved through `resolveVoiceProviderConfig`, which refuses cloud
 *     egress and non-loopback endpoints before anything is asked to speak.
 *
 * The honesty rules this module adds on top:
 *
 *   1. No evidence, no answer. When the folder yields no passage that
 *      supports one, the result says so plainly, carries no citations, and
 *      never calls the speaker. "No matching passages" is reported as
 *      absence of evidence, never as proof the answer is absent.
 *   2. An answerer (the model, when a caller wires one) may only cite ids
 *      that were actually registered from this search. A reply citing
 *      anything else is discarded wholesale and replaced with a deterministic
 *      extractive answer built only from the registered passages — a
 *      fabricated citation never survives, even partially.
 *   3. Speech is a short rendering of the same answer: citation markers are
 *      replaced by the source they name, and the visible text keeps the
 *      `[n]` markers plus the standard Sources footer. If the local voice is
 *      unavailable, playback is cancelled, or no speaker is wired, the text
 *      answer is returned unchanged — spoken state can never drift from the
 *      evidence state.
 *   4. Nothing is persisted and nothing leaves the machine through this
 *      module. The registry is per-call and in-memory (as sources.js
 *      requires), passages are never written to disk, and synthesis happens
 *      only through the caller's explicitly local speaker.
 *
 * Hosts wire a speaker from the local voice path (the Windows companion
 * bridge, a loopback Piper/Kokoro server, …) via `createSpeakerController`,
 * which owns single-playback interruption: starting a new utterance stops
 * the previous one, and `stop()` aborts through the same signal the host
 * passes to its synthesis call.
 */
import { searchDocuments } from "../documents.js";
import { registerDocumentHit } from "../tools.js";
import { createSources, listSources } from "../sources.js";
import { citedIds, validateCitations, renderSourceBlock } from "../citations.js";
import { resolveVoiceProviderConfig } from "./providers.js";

export const DOCUMENT_ANSWER_LIMITS = Object.freeze({
  /** Longest spoken rendering. Speech is a summary; the text keeps everything. */
  spokenChars: 600,
  /** Passages considered as evidence per question (search clamps to 1–8). */
  evidence: 5,
});

/**
 * Natural-language questions carry glue words that dilute the coverage gate
 * in documents.js ("What is the reimbursement ceiling?" should search for
 * the content words). Stripping them here only changes the query this
 * session sends; document search semantics are untouched.
 */
const STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been",
  "do", "does", "did", "can", "could", "would", "should",
  "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
  "in", "on", "at", "of", "for", "to", "from", "by", "with", "about",
  "tell", "me", "say", "says", "said", "my", "your", "our", "it", "its",
  "this", "that", "these", "those", "please", "find", "search", "look", "up",
]);

function questionTerms(question) {
  const words = String(question || "").toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  return [...new Set(words.filter((w) => !STOPWORDS.has(w)))];
}

/**
 * Remove `<...>` spans by character scan, for speech. A single regex pass is
 * bypassable — `<scr<script>ipt>` re-forms a tag once the inner span is
 * removed — so tags are consumed structurally: `<` and `>` are delimiters
 * and never reach the output, whatever the passage contains.
 */
function stripTags(text) {
  const s = String(text || "");
  let out = "", inTag = false;
  for (const ch of s) {
    if (ch === "<") { inTag = true; continue; }
    if (ch === ">") { inTag = false; continue; }
    if (!inTag) out += ch;
  }
  return out;
}

/**
 * Escape angle brackets for display, so passage text can never become markup
 * in the visible answer. Every bracket is escaped individually, which has no
 * single-pass bypass; the words survive, shown literally.
 */
function escapeBrackets(text) {
  return String(text || "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Deterministic extractive answer: the sentence of the top passage that
 * shares the most content words with the question, cited to the registered
 * evidence. No model is involved, so nothing here can invent a claim.
 */
export function extractiveAnswer(question, evidence) {
  if (!evidence.length) return null;
  const wanted = new Set(questionTerms(question));
  const passage = evidence[0];
  const sentences = escapeBrackets(passage.text)
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  let best = sentences[0] || escapeBrackets(passage.text).replace(/\s+/g, " ").trim();
  let bestScore = -1;
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    const score = [...wanted].filter((w) => lower.includes(w)).length;
    if (score > bestScore) { bestScore = score; best = sentence; }
  }
  const cited = evidence.slice(0, 2);
  return {
    text: `${best} ${cited.map((e) => `[${e.id}]`).join(" ")}`.trim(),
    citedIds: cited.map((e) => e.id),
  };
}

/** Friendly spoken form of a source reference: "policy, lines 1 to 3". */
function speakableRef(ref) {
  const [pathPart = "", fragment = ""] = String(ref || "").split("#");
  let name = pathPart.split(/[\\/]/).pop() || "source";
  try { name = decodeURIComponent(name); } catch { /* keep the encoded form */ }
  name = name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  const m = fragment.match(/L(\d+)(?:-L(\d+))?/);
  const where = m ? (m[2] && m[2] !== m[1] ? `, lines ${m[1]} to ${m[2]}` : `, line ${m[1]}`) : "";
  return `${name || "source"}${where}`;
}

/** Markdown and citation markers removed so speech reads prose, not syntax. */
function speechClean(text) {
  return stripTags(text)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[(\d{1,2}(?:\s*[,-]\s*\d{1,2})*)\](?!\()/g, "")
    .replace(/[*`]/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Render the short spoken form of an answer: the prose with markers replaced
 * by "Sources: policy, lines 1 to 3 (source 1), …". Only ids present in the
 * registered evidence can be named; markers for anything else are dropped,
 * mirroring validateCitations. Returns { text, sources } where sources are
 * the evidence entries actually spoken.
 */
export function buildSpokenText(answerText, evidence, { maxChars = DOCUMENT_ANSWER_LIMITS.spokenChars } = {}) {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const spoken = citedIds(answerText).filter((id) => byId.has(id)).map((id) => byId.get(id));
  const prose = speechClean(answerText);
  const suffix = spoken.length
    ? ` Sources: ${spoken.map((e) => `${speakableRef(e.ref)} (source ${e.id})`).join("; ")}.`
    : "";
  let text = `${prose}${suffix}`.trim();
  if (text.length > maxChars) {
    // Cut at a word boundary; a clipped sentence still ends cleanly for TTS.
    const cut = text.slice(0, maxChars);
    const boundary = cut.lastIndexOf(" ");
    text = (boundary > maxChars * 0.5 ? cut.slice(0, boundary) : cut).trim();
    if (!/[.!?]$/.test(text)) text += ".";
  }
  return { text, sources: spoken };
}

/**
 * Single-playback speaker wrapper. The host's `speak` receives
 * { text, voice, reason, sources, signal } and resolves { played } (or a
 * boolean). Starting a new utterance aborts the previous one through its
 * signal; `stop()` does the same on demand — so interruption is reported
 * through the result, never by a host silently dropping audio.
 */
export function createSpeakerController({ speak } = {}) {
  if (typeof speak !== "function") {
    throw new TypeError("createSpeakerController requires a local speak function.");
  }
  let current = null;
  const listeners = new Set();
  const notify = (event) => { for (const fn of listeners) { try { fn(event); } catch { /* observers never break playback */ } } };
  const isSpeaking = () => current !== null;

  async function say({ text, voice = null, reason = "document-answer", sources = [] } = {}) {
    stop("replaced");
    const hang = new AbortController();
    const entry = { controller: hang };
    current = entry;
    notify({ type: "speaking", text, reason, sources: sources.map((s) => s.id) });
    let result;
    try {
      result = await speak({ text, voice, reason, sources, signal: hang.signal });
    } catch (err) {
      result = { played: false, error: err?.message || String(err) };
    }
    if (current === entry) current = null;
    const stopped = hang.signal.aborted;
    const played = Boolean(result?.played ?? result === true);
    const out = { played, stopped };
    const error = result?.error || (result instanceof Error ? result.message : null);
    if (error) out.error = String(error);
    notify({ type: stopped ? "stopped" : error && !played ? "failed" : "finished", ...out });
    return out;
  }

  function stop(reason = "interrupted") {
    if (!current) return false;
    const entry = current;
    current = null;
    entry.controller.abort(reason);
    notify({ type: "stopped", reason, played: false, stopped: true });
    return true;
  }

  function onEvent(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return { say, stop, isSpeaking, onEvent };
}

/**
 * Ask a workspace folder a question and (optionally) speak the cited answer.
 *
 * @param {object} input
 * @param {string} input.path        folder inside the workspace (required)
 * @param {string} input.question    natural-language question (required)
 * @param {Function} input.resolvePath  workspace policy, e.g. resolveInWorkspace
 *                                      from tools.js; required — this session
 *                                      never searches without one
 * @param {object} [input.sources]   turn registry; created fresh when omitted
 * @param {Function} [input.answerer] ({question, evidence, signal}) =>
 *                                      { text, citedIds } | string — a model
 *                                      answerer; output is citation-checked
 * @param {Function|object} [input.speaker]  speak fn, or a controller from
 *                                      createSpeakerController; when absent the
 *                                      answer is text-only
 * @param {string} [input.ttsProviderId]  local TTS provider id (default system)
 * @param {string} [input.ttsEndpoint]    loopback endpoint for providers that
 *                                      take one; a local voice is resolved
 *                                      through providers.js before any speech
 * @param {AbortSignal} [input.signal]    aborts before search/speech
 * @param {number} [input.limit]          max passages considered (1–8)
 *
 * Resolves { status, text, spokenText, spoken, voice, voiceError, playback,
 * sources, evidence, spokenSources, citationsEnforced, answerSource,
 * registry }. `status` is "answered", "no-source" (nothing supports an
 * answer — text says so, nothing was spoken), or "cancelled". Workspace
 * refusals from `resolvePath` propagate, matching the search_documents tool.
 */
export async function askDocumentQuestion({
  path,
  question,
  resolvePath,
  sources = null,
  answerer = null,
  speaker = null,
  ttsProviderId = "system-speech-tts",
  ttsEndpoint = null,
  signal = null,
  limit = DOCUMENT_ANSWER_LIMITS.evidence,
} = {}) {
  if (typeof question !== "string" || !question.trim()) {
    throw new TypeError("askDocumentQuestion requires a question.");
  }
  if (typeof path !== "string" || !path.trim()) {
    throw new TypeError("Choose a document folder explicitly.");
  }
  if (typeof resolvePath !== "function") {
    throw new TypeError("askDocumentQuestion requires a workspace resolvePath policy.");
  }
  const registry = sources || createSources();
  const speakFn = typeof speaker === "function"
    ? speaker
    : speaker && typeof speaker.say === "function"
      ? (args) => speaker.say(args)
      : null;

  const empty = (status, text) => ({
    status, text, spokenText: null, spoken: false,
    voice: null, voiceError: null, playback: null,
    sources: [], evidence: [], spokenSources: [],
    citationsEnforced: false, answerSource: null, answerError: null, registry,
  });

  if (signal?.aborted) return empty("cancelled", null);

  const query = questionTerms(question).join(" ") || question.trim();
  const result = await searchDocuments({ path, query, resolvePath, limit });
  if (signal?.aborted) return empty("cancelled", null);

  const evidence = [];
  for (const hit of result.hits) {
    const { id, ref } = registerDocumentHit(registry, hit);
    if (!id) continue; // registry full: this passage cannot be cited, so it is not evidence
    evidence.push({ id, ref, text: hit.text, start: hit.start, end: hit.end, extracted: Boolean(hit.extracted) });
  }

  if (!evidence.length) {
    return {
      ...empty("no-source",
        `I did not find a passage in ${path} that supports an answer, so I will not invent a citation. ` +
        `The local search looked at ${result.files} document(s)${result.truncated ? " (partially — limits were reached)" : ""} ` +
        `and found no matching evidence. That does not prove the answer is absent.`),
      evidence,
    };
  }

  // Compose the answer, then hold it to the evidence actually registered.
  let answer = null;
  let answerSource = "extractive";
  let citationsEnforced = false;
  let answerError = null;
  const evidenceIds = new Set(evidence.map((e) => e.id));
  if (answerer) {
    try {
      const raw = await answerer({ question, evidence, signal });
      const text = typeof raw === "string" ? raw : String(raw?.text || "");
      const wanted = (typeof raw === "object" && raw && Array.isArray(raw.citedIds) ? raw.citedIds : citedIds(text))
        .map(Number).filter(Number.isFinite);
      const kept = [...new Set(wanted.filter((id) => evidenceIds.has(id)))];
      if (text.trim() && kept.length && kept.length === new Set(wanted).size) {
        answer = { text: text.trim(), citedIds: kept };
        answerSource = "answerer";
      } else if (text.trim() && kept.length) {
        // Some citations were real but others named nothing: the reply as a
        // whole is untrustworthy, so it is dropped rather than trimmed.
        citationsEnforced = true;
      } else {
        citationsEnforced = wanted.length > 0;
      }
    } catch (err) {
      answerError = err?.message || String(err);
    }
  }
  if (!answer) {
    answer = extractiveAnswer(question, evidence);
    answerSource = answerError ? "extractive-fallback" : "extractive";
  }
  if (!/\[\d/.test(answer.text)) {
    answer = { ...answer, text: `${answer.text} ${answer.citedIds.map((id) => `[${id}]`).join(" ")}`.trim() };
  }

  const validation = validateCitations({ text: answer.text, sources: listSources(registry) });
  const text = `${answer.text}${renderSourceBlock(validation)}`;
  const cited = validation.cited
    .map((id) => evidence.find((e) => e.id === id))
    .filter(Boolean);

  const out = {
    status: "answered",
    text,
    spokenText: null,
    spoken: false,
    voice: null,
    voiceError: null,
    playback: null,
    sources: cited.map(({ id, ref }) => ({ id, ref })),
    evidence,
    spokenSources: [],
    citationsEnforced,
    answerSource,
    answerError,
    registry,
  };
  if (!speakFn) return out;

  // Speech only through an explicitly local voice. The resolver refuses
  // unknown ids, cloud-egress specs and non-loopback endpoints; any refusal
  // means: no speaker call, cited text returned as-is.
  let voice;
  try {
    voice = resolveVoiceProviderConfig({ id: ttsProviderId, endpoint: ttsEndpoint });
  } catch (err) {
    out.voiceError = err?.message || String(err);
    return out;
  }
  out.voice = { id: voice.id, label: voice.label, transport: voice.transport, origin: voice.origin, language: voice.language };

  if (signal?.aborted) { out.status = "cancelled"; out.text = null; return out; }

  const spoken = buildSpokenText(answer.text, evidence);
  out.spokenSources = spoken.sources.map(({ id, ref }) => ({ id, ref }));
  out.playback = await speakFn({
    text: spoken.text,
    voice: out.voice,
    reason: "document-answer",
    sources: out.spokenSources,
    signal,
  });
  out.spoken = Boolean(out.playback?.played) && !out.playback?.stopped;
  if (out.spoken) out.spokenText = spoken.text;
  return out;
}
