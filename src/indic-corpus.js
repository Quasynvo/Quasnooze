/**
 * indic-corpus.js — intake for CONSENTED Tamil/Hindi transcripts.
 *
 * The labelled corpus in test-fixtures/indic-fast-path-corpus.json is
 * author-written. This module is the bridge to real usage: a user exports
 * utterances from their own machine (JSONL, one per line:
 * `{ "text": "...", "locale": "ta", "consent": true }`), imports them
 * through `scripts/indic-corpus.js`, and gets a coverage report showing
 * which real phrasings the deterministic matcher already routes and which
 * fall through to the model (the expansion candidates).
 *
 * Privacy rules, enforced here rather than documented-and-hoped:
 * - every record must carry `consent: true` — no consent, no import;
 * - records that look sensitive (long digit runs — PINs, phone/account
 *   numbers — or credential words next to digits) are skipped unless the
 *   importer explicitly passes --include-sensitive;
 * - locale is required for romanised text; native-script text may infer it;
 * - over-length records (>160 chars) are rejected: the fast path caps at
 *   160 chars, and an essay is not a fast-path candidate anyway;
 * - everything stays local. This module performs no I/O and no network.
 */

export const MAX_TRANSCRIPT_CHARS = 160;
export const CORPUS_ABOUT =
  "Consented Tamil/Hindi transcripts imported on the contributor's own machine " +
  "via scripts/indic-corpus.js. Records here are real user phrasings (with consent), " +
  "unlike the author-written indic-fast-path-corpus.json. Sensitive-looking records " +
  "(long digit runs, credential words) are excluded at import unless explicitly " +
  "opted in. Do not add records obtained any other way.";

/** Infer locale from script. Romanised text is honestly unknowable → null. */
export function inferLocale(text) {
  const s = String(text ?? "");
  if (/[\u0B80-\u0BFF]/.test(s)) return "ta";
  if (/[\u0900-\u097F]/.test(s)) return "hi";
  return null;
}

export function normalizeTextKey(text) {
  return String(text ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Heuristic only: flag, never silently store, credential-shaped text. */
export function looksSensitive(text) {
  const s = String(text ?? "");
  const compactDigits = s.replace(/[\s-]/g, "");
  if (/\d{7,}/.test(compactDigits)) return true;
  if (/\d/.test(s) && /\b(?:password|passcode|pin|otp)\b/i.test(s)) return true;
  if (/\d/.test(s) && /(?:கடவுச்சொல்|पासवर्ड|पिन)/.test(s)) return true;
  return false;
}

/**
 * Validate one parsed record. Returns { ok, reasons[], sensitive, record? }
 * where record is the normalised { text, locale } on success.
 */
export function validateTranscript(record) {
  const reasons = [];
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return { ok: false, reasons: ["record is not a JSON object"], sensitive: false };
  }
  if (record.consent !== true) reasons.push("consent is not true (explicit opt-in required)");
  const text = typeof record.text === "string" ? record.text.trim().replace(/\s+/g, " ") : "";
  if (!text) reasons.push("text is empty or missing");
  if (text.length > MAX_TRANSCRIPT_CHARS) {
    reasons.push(`text is ${text.length} chars (fast-path cap is ${MAX_TRANSCRIPT_CHARS})`);
  }
  let locale = record.locale;
  if (locale !== undefined && locale !== "ta" && locale !== "hi") {
    reasons.push(`locale must be "ta" or "hi" (got ${JSON.stringify(locale)})`);
    locale = undefined;
  }
  if (!locale && text) {
    locale = inferLocale(text);
    if (!locale) reasons.push("locale required for romanised text (script does not identify it)");
  }
  const sensitive = text ? looksSensitive(text) : false;
  if (reasons.length) return { ok: false, reasons, sensitive };
  return { ok: true, reasons: [], sensitive, record: { text, locale } };
}

/** Parse JSONL text → { records (raw parsed values), errors: [{line, message}] }. */
export function parseTranscriptJsonl(text) {
  const records = [];
  const errors = [];
  const lines = String(text ?? "").split(/\r?\n/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      records.push(JSON.parse(trimmed));
    } catch (err) {
      errors.push({ line: index + 1, message: err.message });
    }
  });
  return { records, errors };
}

/**
 * Merge validated incoming records into the existing item list.
 * De-dupes by normalised text. Sensitive records are skipped unless
 * includeSensitive is set. Returns the new list plus per-record outcomes.
 */
export function mergeTranscripts(existingItems, incomingRecords, { importedAt, includeSensitive = false } = {}) {
  const seen = new Set((existingItems ?? []).map((item) => normalizeTextKey(item.text)));
  const items = [...(existingItems ?? [])];
  const added = [];
  const duplicates = [];
  const rejected = [];
  for (const raw of incomingRecords ?? []) {
    const verdict = validateTranscript(raw);
    if (!verdict.ok) {
      rejected.push({ text: typeof raw?.text === "string" ? raw.text : null, reasons: verdict.reasons });
      continue;
    }
    if (verdict.sensitive && !includeSensitive) {
      rejected.push({ text: verdict.record.text, reasons: ["looks sensitive (long digit run or credential-shaped); skipped — pass --include-sensitive to keep"] });
      continue;
    }
    const key = normalizeTextKey(verdict.record.text);
    if (seen.has(key)) {
      duplicates.push(verdict.record.text);
      continue;
    }
    seen.add(key);
    const item = { text: verdict.record.text, locale: verdict.record.locale, source: "consented-transcript", importedAt };
    items.push(item);
    added.push(item);
  }
  return { items, added, duplicates, rejected };
}

/**
 * Coverage summary: run an injected matcher over stored items and report
 * routed vs fall-through, per locale. Fall-through texts are the corpus
 * expansion candidates — listed so a human can label them deliberately.
 */
export function summarizeCoverage(items, matchFn) {
  const list = items ?? [];
  const byLocale = {};
  const routed = [];
  const fallthrough = [];
  for (const item of list) {
    const bucket = byLocale[item.locale ?? "unknown"] ??= { total: 0, routed: 0 };
    bucket.total += 1;
    const match = typeof matchFn === "function" ? matchFn(item.text) : null;
    if (match) {
      bucket.routed += 1;
      routed.push({ text: item.text, locale: item.locale, intent: match.name });
    } else {
      fallthrough.push({ text: item.text, locale: item.locale });
    }
  }
  return { total: list.length, routedCount: routed.length, fallthroughCount: fallthrough.length, byLocale, routed, fallthrough };
}
