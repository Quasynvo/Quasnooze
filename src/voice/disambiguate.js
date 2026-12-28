/**
 * src/voice/disambiguate.js — Zero-LLM-token confidence-aware voice disambiguation.
 *
 * Catches high-impact ASR confusions BEFORE executing reminders, timers, or
 * calls (e.g., "15" vs "50", "13" vs "30", "4417" vs "4471", or low-confidence
 * short targets like "buy mink"). Lets users confirm naturally ("fifteen",
 * "the first one", "cancel") without restarting the turn or calling an LLM.
 */

const TEEN_TY_PAIRS = new Map([
  [13, 30], [30, 13],
  [14, 40], [40, 14],
  [15, 50], [50, 15],
  [16, 60], [60, 16],
  [17, 70], [70, 17],
  [18, 80], [80, 18],
  [19, 90], [90, 19],
]);

const WORD_TO_NUM = new Map([
  ["thirteen", 13], ["thirty", 30],
  ["fourteen", 14], ["forty", 40],
  ["fifteen", 15], ["fifty", 50],
  ["sixteen", 16], ["sixty", 60],
  ["seventeen", 17], ["seventy", 70],
  ["eighteen", 18], ["eighty", 80],
  ["nineteen", 19], ["ninety", 90],
]);

const NUM_TO_WORD = new Map([...WORD_TO_NUM.entries()].map(([w, n]) => [n, w]));

export const DEFAULT_DISAMBIGUATION_CONFIDENCE = 0.88;
export const LOW_WORD_CONFIDENCE = 0.65;
export const CLARIFICATION_TTL_MS = 60_000;

function isConsequentialVoiceText(text) {
  return /\b(remind|reminder|timer|alarm|call|dial|send|text|message|email|delete|remove|pay|buy|transfer|order)\b/i.test(text);
}

function swapLastTwoDigits(digits) {
  if (!/^\d{4,}$/.test(digits)) return null;
  const a = digits[digits.length - 2];
  const b = digits[digits.length - 1];
  if (a === b) return null;
  return `${digits.slice(0, -2)}${b}${a}`;
}

export function analyzeVoiceAmbiguity(text, confidence) {
  const clean = String(text || "").trim();
  if (!clean || confidence === undefined) return { ambiguous: false };
  const conf = confidence === null ? null : Number(confidence);
  const scoreKnown = conf !== null && Number.isFinite(conf);
  const needsNumberGuard = !scoreKnown || conf < DEFAULT_DISAMBIGUATION_CONFIDENCE;
  if (!isConsequentialVoiceText(clean)) return { ambiguous: false };

  if (needsNumberGuard) {
    const numMatch = clean.match(/\b(1[3-9]|[3-9]0)\s*(minutes?|mins?|seconds?|secs?|hours?|hrs?)\b/i);
    if (numMatch) {
      const value = Number(numMatch[1]);
      const alt = TEEN_TY_PAIRS.get(value);
      if (alt !== undefined) {
        const unit = numMatch[2];
        const first = Math.min(value, alt);
        const second = Math.max(value, alt);
        const re = new RegExp(`\\b${numMatch[1]}(\\s*${unit})\\b`, "i");
        const w1 = NUM_TO_WORD.get(first) || String(first);
        const w2 = NUM_TO_WORD.get(second) || String(second);
        return {
          ambiguous: true,
          reason: "confusable_teen_ty",
          originalText: clean,
          prompt: `Did you mean ${w1} (${first}) ${unit} or ${w2} (${second}) ${unit}?`,
          candidates: [
            { value: String(first), label: `${w1} (${first}) ${unit}`, resolvedText: clean.replace(re, `${first}$1`) },
            { value: String(second), label: `${w2} (${second}) ${unit}`, resolvedText: clean.replace(re, `${second}$1`) },
          ],
        };
      }
    }

    const wordMatch = clean.match(/\b(thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|thirty|forty|fifty|sixty|seventy|eighty|ninety)\s*(minutes?|mins?|seconds?|secs?|hours?|hrs?)\b/i);
    if (wordMatch) {
      const rawWord = wordMatch[1].toLowerCase();
      const value = WORD_TO_NUM.get(rawWord);
      const alt = TEEN_TY_PAIRS.get(value);
      if (alt !== undefined) {
        const unit = wordMatch[2];
        const first = Math.min(value, alt);
        const second = Math.max(value, alt);
        const w1 = NUM_TO_WORD.get(first) || String(first);
        const w2 = NUM_TO_WORD.get(second) || String(second);
        const re = new RegExp(`\\b${wordMatch[1]}(\\s*${unit})\\b`, "i");
        return {
          ambiguous: true,
          reason: "confusable_teen_ty",
          originalText: clean,
          prompt: `Did you mean ${w1} (${first}) ${unit} or ${w2} (${second}) ${unit}?`,
          candidates: [
            { value: String(first), label: `${w1} (${first}) ${unit}`, resolvedText: clean.replace(re, `${first}$1`) },
            { value: String(second), label: `${w2} (${second}) ${unit}`, resolvedText: clean.replace(re, `${second}$1`) },
          ],
        };
      }
    }

    const digitMatch = clean.match(/\b(?:call|dial|text|message|pay|transfer)\b[^0-9]{0,24}(\d{4,})\b/i);
    if (digitMatch) {
      const digits = digitMatch[1];
      const swapped = swapLastTwoDigits(digits);
      if (swapped) {
        return {
          ambiguous: true,
          reason: "confusable_digits",
          originalText: clean,
          prompt: `Just to be sure — did you say ${digits} or ${swapped}?`,
          candidates: [
            { value: digits, label: digits, resolvedText: clean },
            { value: swapped, label: swapped, resolvedText: clean.replace(digits, swapped) },
          ],
        };
      }
    }
  }

  if (scoreKnown && conf < LOW_WORD_CONFIDENCE) {
    return {
      ambiguous: true,
      reason: "low_confidence",
      originalText: clean,
      prompt: `I heard "${clean}" with low confidence (${Math.round(conf * 100)}%). Should I proceed or did you mean something else?`,
      candidates: [
        { value: "confirm", label: `Yes — ${clean}`, resolvedText: clean },
        { value: "cancel", label: "Cancel", resolvedText: "" },
      ],
    };
  }

  return { ambiguous: false };
}

export function resolveDisambiguationReply(pending, replyText) {
  if (!pending || !Array.isArray(pending.candidates) || pending.candidates.length === 0) {
    return { status: "unmatched" };
  }
  const raw = String(replyText || "").trim().toLowerCase().replace(/[.,!?]+$/g, "");
  if (!raw) return { status: "unmatched" };

  if (/^(no|nope|cancel|stop|never ?mind|forget it|neither)$/.test(raw)) {
    return { status: "cancelled" };
  }

  if (pending.reason === "low_confidence" && /^(yes|yeah|yep|correct|confirm|proceed|go ahead|do it)$/.test(raw)) {
    return { status: "resolved", text: pending.originalText, selected: pending.candidates[0] };
  }

  if (/^(the )?(first|1st)( one)?$/.test(raw)) {
    const pick = pending.candidates[0];
    return pick.value === "cancel" ? { status: "cancelled" } : { status: "resolved", text: pick.resolvedText, selected: pick };
  }
  if (/^(the )?(second|2nd)( one)?$/.test(raw) && pending.candidates[1]) {
    const pick = pending.candidates[1];
    return pick.value === "cancel" ? { status: "cancelled" } : { status: "resolved", text: pick.resolvedText, selected: pick };
  }

  const tokens = raw.split(/\s+/);
  const numericCandidates = new Set(tokens.filter((t) => /^\d+$/.test(t)));
  for (const t of tokens) {
    if (WORD_TO_NUM.has(t)) numericCandidates.add(String(WORD_TO_NUM.get(t)));
  }

  for (const c of pending.candidates) {
    if (c.value !== "cancel" && (raw === c.value.toLowerCase() || numericCandidates.has(c.value.toLowerCase()))) {
      return { status: "resolved", text: c.resolvedText, selected: c };
    }
  }

  if (pending.reason === "low_confidence" && raw.length >= 3 && raw.split(/\s+/).length >= 2) {
    return { status: "replaced", text: String(replyText || "").trim() };
  }

  return { status: "unmatched" };
}
