/**
 * locale-pack.js — Opt-in multilingual and Indian-language safety/parsing packs
 * (issue #366).
 *
 * Initial supported locales: en, en-IN, hi-IN (Hindi), ta-IN (Tamil).
 * Safety invariant: negation detection works uniformly across every supported
 * locale so negated commands never silently execute. Unsupported locales report
 * `supported: false` honestly instead of guessing an action.
 */

export const LOCALE_PACKS = Object.freeze({
  en: Object.freeze({
    code: "en",
    label: "English",
    negations: ["don't", "do not", "never", "cancel", "stop", "skip", "abort", "no need"],
    units: Object.freeze({ thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 }),
  }),
  "en-IN": Object.freeze({
    code: "en-IN",
    label: "English (India)",
    negations: ["don't", "do not", "never", "cancel", "stop", "skip", "abort", "no need", "mat"],
    units: Object.freeze({ thousand: 1_000, lakh: 100_000, lac: 100_000, crore: 10_000_000, cr: 10_000_000 }),
  }),
  "hi-IN": Object.freeze({
    code: "hi-IN",
    label: "हिन्दी (Hindi)",
    negations: ["मत", "नहीं", "रद्द", "रोको", "बंद करो", "रहने दो", "don't", "do not", "cancel"],
    units: Object.freeze({ हज़ार: 1_000, हजार: 1_000, लाख: 100_000, करोड़: 10_000_000, करोड़: 10_000_000 }),
  }),
  "ta-IN": Object.freeze({
    code: "ta-IN",
    label: "தமிழ் (Tamil)",
    negations: ["வேண்டாம்", "செய்யாதே", "நிறுத்து", "ரத்து", "விடவும்", "don't", "do not", "cancel"],
    units: Object.freeze({ ஆயிரம்: 1_000, லட்சம்: 100_000, இலட்சம்: 100_000, கோடி: 10_000_000 }),
  }),
});

export const SUPPORTED_LOCALES = Object.freeze(Object.keys(LOCALE_PACKS));

/** Resolve a BCP-47 tag honestly, falling back to base language when available. */
export function resolveLocale(tag = "en") {
  const clean = String(tag || "en").trim();
  if (Object.hasOwn(LOCALE_PACKS, clean)) {
    return { supported: true, requested: clean, pack: LOCALE_PACKS[clean] };
  }
  const base = clean.split("-")[0];
  if (Object.hasOwn(LOCALE_PACKS, base)) {
    return { supported: true, requested: clean, pack: LOCALE_PACKS[base], fallbackFrom: clean };
  }
  return { supported: false, requested: clean, pack: LOCALE_PACKS.en };
}

/**
 * Detect negation phrases across English, Indian English, Hindi, and Tamil.
 * Safe-by-default: checks the selected locale AND universal English negations.
 */
export function detectLocaleNegation(text, locale = "en") {
  const lower = String(text || "").normalize("NFC").toLowerCase();
  if (!lower.trim()) return { negated: false, matched: null, locale: resolveLocale(locale).pack.code };

  const resolved = resolveLocale(locale);
  const terms = new Set([...LOCALE_PACKS.en.negations, ...resolved.pack.negations]);
  for (const rawTerm of terms) {
    const term = rawTerm.normalize("NFC").toLowerCase();
    // ASCII words require word boundaries; Indic scripts match clean token/substring boundaries.
    const isAscii = /^[a-z'\s]+$/.test(term);
    if (isAscii) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${escaped}\\b`, "i").test(lower)) {
        return { negated: true, matched: rawTerm, locale: resolved.pack.code };
      }
    } else if (lower.includes(term)) {
      return { negated: true, matched: rawTerm, locale: resolved.pack.code };
    }
  }
  return { negated: false, matched: null, locale: resolved.pack.code };
}

/**
 * Parse a locale-aware numeric amount with unit multipliers (lakh/crore/लाख/लட்சம்/etc.).
 * Returns null if ambiguous or unrecognized.
 */
export function parseLocaleNumberToken(raw, locale = "en-IN") {
  const text = String(raw || "").normalize("NFC").trim();
  const resolved = resolveLocale(locale);
  const units = { ...LOCALE_PACKS["en-IN"].units, ...resolved.pack.units };

  const m = text.match(/^([+-]?(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d+)?)\s*(.+)?$/);
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const unitRaw = (m[2] || "").trim().toLowerCase();
  if (!unitRaw) return base;
  for (const [label, mult] of Object.entries(units)) {
    if (unitRaw === label.normalize("NFC").toLowerCase()) {
      return Math.round(base * mult * 100) / 100;
    }
  }
  return null;
}
