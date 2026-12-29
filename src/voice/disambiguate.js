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

/* ─────────────────── spoken-number parsing (corrections) ─────────────────── */

const ONES_WORDS = new Map([
  ["zero", 0], ["one", 1], ["two", 2], ["three", 3], ["four", 4],
  ["five", 5], ["six", 6], ["seven", 7], ["eight", 8], ["nine", 9],
]);
const TEEN_WORDS = new Map([
  ["ten", 10], ["eleven", 11], ["twelve", 12], ["thirteen", 13], ["fourteen", 14],
  ["fifteen", 15], ["sixteen", 16], ["seventeen", 17], ["eighteen", 18], ["nineteen", 19],
]);
const TENS_WORDS = new Map([
  ["twenty", 20], ["thirty", 30], ["forty", 40], ["fifty", 50],
  ["sixty", 60], ["seventy", 70], ["eighty", 80], ["ninety", 90],
]);
const WORD_NUMBERS = new Map([...ONES_WORDS, ...TEEN_WORDS, ...TENS_WORDS]);

function numberAtTokens(tokens, i) {
  const token = tokens[i];
  if (token === undefined) return null;
  if (/^\d+$/.test(token)) {
    const value = Number(token);
    return Number.isSafeInteger(value) ? { value, length: 1 } : null;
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

function tokenizeClauses(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[,;]+/)
    .map((clause) => clause.replace(/[^a-z0-9\s-]/g, " ").replace(/-/g, " ").split(/\s+/).filter(Boolean))
    .filter((tokens) => tokens.length > 0);
}

/** Every number (digits or words, incl. compounds like "twenty five") in text order. */
export function parseSpokenNumbers(text) {
  const tokens = tokenizeClauses(text).flat();
  const values = [];
  for (let i = 0; i < tokens.length;) {
    const parsed = numberAtTokens(tokens, i);
    if (parsed) { values.push(parsed.value); i += parsed.length; }
    else i += 1;
  }
  return values;
}

function numberToWords(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  const wordFor = (map, v) => [...map.entries()].find(([, val]) => val === v)?.[0] ?? null;
  if (n < 20) return wordFor(WORD_NUMBERS, n);
  if (n < 100) {
    const tensWord = wordFor(TENS_WORDS, Math.floor(n / 10) * 10);
    const rest = n % 10;
    if (!tensWord) return null;
    return rest ? `${tensWord} ${wordFor(ONES_WORDS, rest)}` : tensWord;
  }
  if (n < 1000) {
    const head = wordFor(ONES_WORDS, Math.floor(n / 100));
    if (!head) return null;
    const rest = n % 100;
    const tail = rest ? numberToWords(rest) : null;
    return tail ? `${head} hundred ${tail}` : `${head} hundred`;
  }
  return null;
}

const NEGATOR_TOKENS = new Set(["not", "never", "isnt", "wasnt", "dont", "didnt", "doesnt", "cant", "wont", "couldnt", "shouldnt"]);

function isNegatedMention(tokens, index) {
  for (let j = Math.max(0, index - 2); j < index; j += 1) {
    if (NEGATOR_TOKENS.has(tokens[j])) return true;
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

/**
 * Resolve a spoken reply to a pending clarification.
 *
 * Negation-aware: "not fifteen" picks the other candidate, "fifty, not
 * fifteen" picks fifty, and a brand-new number ("make it twenty") corrects
 * the original utterance instead of falling through unmatched. Contradictory
 * or multi-candidate answers return `{status:"unmatched", reask:true}` so
 * the caller re-asks rather than executing a guess; replies that look like
 * a brand-new command return `reask:false` so the caller can supersede the
 * clarification.
 */
export function resolveDisambiguationReply(pending, replyText) {
  if (!pending || !Array.isArray(pending.candidates) || pending.candidates.length === 0) {
    return { status: "unmatched", reask: false };
  }
  const clauses = tokenizeClauses(replyText);
  const tokens = clauses.flat();
  if (!tokens.length) return { status: "unmatched", reask: false };
  const joined = tokens.join(" ");

  if (/^(no|nope|cancel|stop|nevermind|never mind|forget it|forget that|neither|neither one|none|none of them|cancel it|cancel that)$/.test(joined)) {
    return { status: "cancelled" };
  }
  // Keep the branch's explicit refusal phrases ("forget the timer",
  // "cancel that timer", …) without executing the pending action.
  if (/^(cancel|stop|forget)\b/.test(joined)) return { status: "cancelled" };

  // Low-confidence confirm/cancel pendings: affirmation resolves the original,
  // a fresh multi-word utterance replaces it, "not that" cancels.
  if (pending.reason === "low_confidence") {
    const affirmatives = ["yes", "yeah", "yep", "correct", "confirm", "proceed", "go ahead", "do it"];
    if (affirmatives.includes(joined) || AFFIRMATIVE_STARTERS.has(tokens[0])) {
      return { status: "resolved", text: pending.originalText, selected: pending.candidates[0] };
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

  // Collect mentions: candidate picks (positive/negated), ordinals, and
  // brand-new numbers that could correct the original utterance.
  const positive = new Set();
  const negated = new Set();
  const replacements = new Set();
  let sawNegation = false;

  const candidateIndexForValue = (value) =>
    pending.candidates.findIndex((c) => /^\d+$/.test(String(c?.value ?? "")) && Number(c.value) === value);

  for (const clauseTokens of clauses) {
    for (let i = 0; i < clauseTokens.length;) {
      const negatedMention = isNegatedMention(clauseTokens, i);
      if (negatedMention) sawNegation = true;
      const parsed = numberAtTokens(clauseTokens, i);
      if (parsed) {
        const ci = candidateIndexForValue(parsed.value);
        if (ci >= 0) (negatedMention ? negated : positive).add(ci);
        else if (!negatedMention) replacements.add(parsed.value);
        i += parsed.length;
        continue;
      }
      const ordinal = ORDINAL_INDEX.get(clauseTokens[i]);
      if (ordinal !== undefined && pending.candidates[ordinal]) {
        (negatedMention ? negated : positive).add(ordinal);
        i += 1;
        // "the second one": the trailing "one" is part of the ordinal phrase,
        // not the number 1 competing as a replacement value.
        if (clauseTokens[i] === "one") i += 1;
        continue;
      }
      i += 1;
    }
  }

  // Contradictory mentions of the same candidate ("fifteen, not fifteen"):
  // never guess — re-ask.
  let contradicted = false;
  for (const idx of [...positive]) {
    if (negated.has(idx)) { positive.delete(idx); negated.delete(idx); contradicted = true; }
  }

  const resolved = (candidate) =>
    candidate.value === "cancel"
      ? { status: "cancelled" }
      : { status: "resolved", text: candidate.resolvedText, selected: candidate };

  if (positive.size === 1 && replacements.size === 0 && !contradicted) {
    return resolved(pending.candidates[[...positive][0]]);
  }
  if (positive.size === 0 && negated.size > 0 && replacements.size === 0 && !contradicted) {
    const remaining = pending.candidates
      .map((c, idx) => idx)
      .filter((idx) => !negated.has(idx) && /^\d+$/.test(String(pending.candidates[idx]?.value ?? "")));
    if (remaining.length === 1) return resolved(pending.candidates[remaining[0]]);
    if (remaining.length === 0) return { status: "cancelled" };
  }
  if (positive.size === 0 && negated.size === 0 && replacements.size === 1 && !contradicted) {
    const [value] = [...replacements];
    const corrected = buildCorrectedText(pending, value);
    if (corrected) {
      return {
        status: "resolved",
        text: corrected,
        selected: { value: String(value), label: String(value), resolvedText: corrected, corrected: true },
      };
    }
  }

  const attemptedAnswer =
    contradicted || sawNegation || positive.size > 0 || negated.size > 0 || replacements.size > 0 ||
    tokens.every((t) => ANSWERISH_TOKENS.has(t) || WORD_NUMBERS.has(t) || /^\d+$/.test(t));
  return { status: "unmatched", reask: attemptedAnswer };
}
