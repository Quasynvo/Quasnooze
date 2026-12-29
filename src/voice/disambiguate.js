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
  ["zero", 0], ["one", 1], ["two", 2], ["three", 3], ["four", 4],
  ["five", 5], ["six", 6], ["seven", 7], ["eight", 8], ["nine", 9],
  ["ten", 10], ["eleven", 11], ["twelve", 12],
  ["twenty", 20],
  ["thirteen", 13], ["thirty", 30],
  ["fourteen", 14], ["forty", 40],
  ["fifteen", 15], ["fifty", 50],
  ["sixteen", 16], ["sixty", 60],
  ["seventeen", 17], ["seventy", 70],
  ["eighteen", 18], ["eighty", 80],
  ["nineteen", 19], ["ninety", 90],
]);

/**
 * Words that mark the number following them as rejected. A clarification must
 * never treat "not fifteen" as fifteen, so negation is resolved *before* any
 * candidate is matched (issue: natural corrections like ChatGPT/Gemini handle).
 */
const NEGATION_WORDS = new Set([
  "not", "no", "never", "n't", "isnt", "dont", "doesnt", "arent",
  "wasnt", "werent", "rather", "instead", "nor", "without",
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

/**
 * Build the corrected command when a user replies with a new number that is
 * not one of the offered candidates (e.g. "actually, make it twenty"). The
 * number already spoken in the original request is substituted in place, so
 * the resulting text is a complete command, never a fragment.
 */
function buildReplacement(pending, newValue) {
  const original = pending.originalText;
  if (typeof original !== "string" || !original) return null;
  const originalCandidate = pending.candidates.find((c) => c.resolvedText === original);
  const origValue = originalCandidate ? originalCandidate.value : null;
  if (!origValue) return null;
  const escaped = String(origValue).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return original.replace(new RegExp(`\\b${escaped}\\b`), String(newValue));
  } catch {
    return null;
  }
}

/**
 * Resolve a user's reply to a pending clarification. Understands negation,
 * corrections and replacements; never resolves to a candidate the user
 * rejected, and never lets a partial or contradictory reply through.
 *
 * Statuses: "cancelled" (explicit refusal), "resolved" (a candidate was
 * confirmed), "replaced" (a new command/number was given), "unmatched"
 * (uncertainty remains — the caller must ask again, never execute).
 */
export function resolveDisambiguationReply(pending, replyText) {
  if (!pending || !Array.isArray(pending.candidates) || pending.candidates.length === 0) {
    return { status: "unmatched" };
  }
  const ones = ONES_WORDS.get(token);
  // "<one> hundred [and] [<tens> [<ones>] | <teen> | <ones>]"
  if (ones >= 1 && tokens[i + 1] === "hundred") {
    let value = ones * 100;
    let length = 2;
    let j = i + 2;
    if (tokens[j] === "and") { length += 1; j += 1; }
    const tens = TENS_WORDS.get(tokens[j]);
    const teen = TEEN_WORDS.get(tokens[j]);
    const small = ONES_WORDS.get(tokens[j]);
    if (tens !== undefined) {
      value += tens; length += 1; j += 1;
      const tail = ONES_WORDS.get(tokens[j]);
      if (tail >= 1) { value += tail; length += 1; }
    } else if (teen !== undefined) { value += teen; length += 1; }
    else if (small !== undefined) { value += small; length += 1; }
    return { value, length };
  }
  const tens = TENS_WORDS.get(token);
  if (tens !== undefined) {
    const tail = ONES_WORDS.get(tokens[i + 1]);
    if (tail >= 1) return { value: tens + tail, length: 2 };
    return { value: tens, length: 1 };
  }
  if (ones !== undefined) return { value: ones, length: 1 };
  const teen = TEEN_WORDS.get(token);
  if (teen !== undefined) return { value: teen, length: 1 };
  return null;
}

  // ── explicit cancellation ───────────────────────────────────────────────
  if (/^(no|nope|cancel|stop|never ?mind|forget it|neither|stop it|forget)$/.test(raw)) {
    return { status: "cancelled" };
  }
  if (/^(cancel|stop|forget|never mind|neither)\b/.test(raw)) {
    return { status: "cancelled" };
  }
  return null;
}

const NEGATOR_TOKENS = new Set(["not", "never", "isnt", "wasnt", "dont", "didnt", "doesnt", "cant", "wont", "couldnt", "shouldnt"]);

  // ── positional selection (first / second) ──────────────────────────────
  if (/^(the )?(first|1st)( one)?$/.test(raw)) {
    const pick = pending.candidates[0];
    return pick.value === "cancel" ? { status: "cancelled" } : { status: "resolved", text: pick.resolvedText, selected: pick };
  }
  if (index >= 2 && tokens[index - 1] === "of" && tokens[index - 2] === "instead") return true;
  if (index >= 2 && tokens[index - 1] === "than" && tokens[index - 2] === "rather") return true;
  return false;
}

const ORDINAL_INDEX = new Map([["first", 0], ["1st", 0], ["second", 1], ["2nd", 1]]);
const AFFIRMATIVE_STARTERS = new Set(["yes", "yeah", "yep", "correct", "confirm", "proceed"]);
const ANSWERISH_TOKENS = new Set([
  "yes", "yeah", "yep", "no", "nope", "not", "never", "first", "second", "1st", "2nd",
  "one", "other", "that", "this", "it", "the", "please", "um", "uh", "either", "both",
]);

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Build the corrected sentence for a replacement number ("make it twenty"
 * against a 15/50 clarification): find the one numeric slot in the original
 * utterance (digit or word form of a candidate value) and substitute.
 */
function buildCorrectedText(pending, replacementValue) {
  const original = String(pending.originalText || "");
  if (!original) return null;
  const spans = new Map();
  for (const candidate of pending.candidates || []) {
    const value = String(candidate?.value ?? "");
    if (!/^\d+$/.test(value)) continue;
    const digit = new RegExp(`\\b${escapeRegExp(value)}\\b`).exec(original);
    if (digit) {
      spans.set(`${digit.index}:${digit.index + value.length}`, [digit.index, digit.index + value.length]);
      continue;
    }
    const words = numberToWords(Number(value));
    if (words) {
      const word = new RegExp(`\\b${escapeRegExp(words)}\\b`, "i").exec(original);
      if (word) spans.set(`${word.index}:${word.index + word[0].length}`, [word.index, word.index + word[0].length]);
    }
  }
  if (spans.size !== 1) return null;
  const [[start, end]] = [...spans.values()];
  return `${original.slice(0, start)}${replacementValue}${original.slice(end)}`;
}

  // ── low-confidence confirm ──────────────────────────────────────────────
  if (pending.reason === "low_confidence" && /^(yes|yeah|yep|correct|confirm|proceed|go ahead|do it)$/.test(raw)) {
    return { status: "resolved", text: pending.originalText, selected: pending.candidates[0] };
  }

  // ── number extraction with negation awareness ─────────────────────────
  // Split on whitespace *and* commas so "Fifty, not fifteen" tokenises as
  // fifty / not / fifteen and the comma cannot glue itself to a number.
  const tokens = raw.split(/[\s,]+/).filter(Boolean);
  const numbers = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let value = null;
    if (/^\d+$/.test(t)) value = t;
    else if (WORD_TO_NUM.has(t)) value = String(WORD_TO_NUM.get(t));
    if (value === null) continue;
    const prev = i > 0 ? tokens[i - 1] : null;
    // A number is rejected when the word immediately before it is a negation
    // ("not fifteen", "fifty, not fifteen", "neither fifteen nor fifty").
    const negated = Boolean(prev) && (NEGATION_WORDS.has(prev) || prev === "neither" || prev === "nor");
    numbers.push({ value, negated, token: t });
  }

  // Every number mentioned was rejected — re-ask rather than act or guess.
  if (numbers.length > 0 && numbers.every((n) => n.negated)) {
    return { status: "unmatched" };
  }
  const positive = numbers.filter((n) => !n.negated);

  // ── confirm a candidate the user did not reject ────────────────────────
  for (const c of pending.candidates) {
    if (c.value === "cancel") continue;
    if (positive.some((n) => n.value === c.value)) {
      return { status: "resolved", text: c.resolvedText, selected: c };
    }
    const NOT_THAT = new Set(["not", "no", "never", "that", "this", "one", "it", "do", "dont", "anything", "else"]);
    if (tokens.every((t) => NOT_THAT.has(t)) && tokens.some((t) => ["not", "never", "dont", "no"].includes(t))) {
      return { status: "cancelled" };
    }
    if (tokens.length >= 2) {
      const stripped = String(replyText || "").trim().replace(/^\s*(no|nope|yes|yeah|yep)[,.\s]+/i, "");
      return { status: "replaced", text: stripped.trim() ? stripped.trim() : String(replyText || "").trim() };
    }
    return { status: "unmatched", reask: true };
  }

  // ── correction: a new number that is not a candidate ──────────────────
  if (positive.length > 0) {
    // The last positive number mentioned wins ("make it twenty").
    const replacement = buildReplacement(pending, positive[positive.length - 1].value);
    if (replacement) return { status: "replaced", text: replacement };
  }

  // ── low-confidence new command ──────────────────────────────────────────
  if (pending.reason === "low_confidence" && raw.length >= 3 && raw.split(/\s+/).length >= 2) {
    return { status: "replaced", text: String(replyText || "").trim() };
  }

  // ── a clear new command, distinguished from a clarification answer ────
  if (isConsequentialVoiceText(raw)) {
    return { status: "replaced", text: String(replyText || "").trim() };
  }

  // ── uncertainty remains: ask again, never execute a partial reply ─────
  return { status: "unmatched" };
}
