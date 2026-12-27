/**
 * math-nl.js — Safe, deterministic natural-language arithmetic parser.
 *
 * ZERO eval(), ZERO Function(), ZERO dynamic code execution.
 * Supports:
 *   - Percentage queries ("18% of 12500", "what percentage is 25 of 200")
 *   - Percentage changes ("increase 1000 by 15%", "reduce 2500 by 20%")
 *   - Currency & Indian grouping ("₹12,500", "Rs. 1,20,000", "₹1.2 lakh")
 *   - Named operations ("add A and B", "difference between A and B", "split A equally between N people")
 *   - Scale conversions ("convert 1.5 lakh to rupees")
 *   - Division-by-zero and unit-consistency guards
 */
import { formatInr } from "./indian-context.js";

const SCALE_MULT = Object.freeze({
  hundred: 100,
  thousand: 1_000,
  lakh: 100_000,
  lakhs: 100_000,
  lac: 100_000,
  lacs: 100_000,
  crore: 10_000_000,
  crores: 10_000_000,
  cr: 10_000_000,
});

// Single reusable token capturing optional sign, currency symbol/code, number (with commas/decimals), and optional Indian scale word.
const NUM_PATTERN = String.raw`(-)?\s*(₹|rs\.?|inr)?\s*(-?\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|thousand|hundred)?`;

function parseToken(raw) {
  const m = new RegExp(`^\\s*${NUM_PATTERN}\\s*$`, "i").exec(String(raw || ""));
  if (!m) return null;
  const negA = m[1] === "-";
  const currency = m[2] ? "INR" : null;
  const numStr = m[3].replace(/,/g, "");
  let value = Number(numStr);
  if (!Number.isFinite(value)) return null;
  if (negA) value = -value;
  if (m[4]) {
    const mult = SCALE_MULT[m[4].toLowerCase()];
    if (!mult) return null;
    value *= mult;
  }
  return { value, currency };
}

function roundClean(n, maxDecimals = 6) {
  if (!Number.isFinite(n)) throw new Error("Result is not finite (check for division by zero).");
  const factor = 10 ** maxDecimals;
  const rounded = Math.round((n + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatResult(value, unit) {
  if (unit === "INR") {
    const v = roundClean(value, 2);
    return formatInr(v);
  }
  if (unit === "%") {
    return `${roundClean(value, 4)}%`;
  }
  return String(roundClean(value, 6));
}

function assertUnitConsistency(a, b) {
  if (a.currency && b.currency && a.currency !== b.currency) {
    throw new Error(`Mixed currencies are not supported (${a.currency} vs ${b.currency}).`);
  }
  return a.currency || b.currency || null;
}

const WORD_SMALL = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
});
const WORD_TENS = Object.freeze({
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
});
const WORD_SCALES = Object.freeze({
  hundred: 100, thousand: 1_000, lakh: 100_000, lakhs: 100_000, lac: 100_000, lacs: 100_000,
  crore: 10_000_000, crores: 10_000_000,
});

/**
 * Convert contiguous spoken English number phrases into digits while preserving
 * surrounding operators/keywords (e.g. "eighteen percent of twelve thousand five
 * hundred" -> "18% of 12500").
 */
function normalizeSpokenNumbers(text) {
  const words = String(text || "").replace(/\bpercent(?:age)?\b/gi, (m) => (m.toLowerCase() === "percentage" ? "percentage" : "%")).split(/\s+/);
  const out = [];
  let i = 0;
  while (i < words.length) {
    let total = 0;
    let current = 0;
    let consumed = 0;
    let j = i;
    while (j < words.length) {
      const clean = words[j].toLowerCase().replace(/[.,]+$/g, "");
      if (Object.hasOwn(WORD_SMALL, clean)) {
        current += WORD_SMALL[clean];
        consumed++;
        j++;
      } else if (Object.hasOwn(WORD_TENS, clean)) {
        current += WORD_TENS[clean];
        consumed++;
        j++;
      } else if (Object.hasOwn(WORD_SCALES, clean) && consumed > 0) {
        const scale = WORD_SCALES[clean];
        if (scale === 100) current = (current || 1) * 100;
        else { total += (current || 1) * scale; current = 0; }
        consumed++;
        j++;
      } else {
        break;
      }
    }
    if (consumed > 0) {
      out.push(String(total + current));
      i = j;
    } else {
      out.push(words[i]);
      i++;
    }
  }
  return out.join(" ").replace(/\s+%/g, "%");
}

function stripOuterPunct(raw) {
  const base = String(raw || "")
    .trim()
    .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+|calculate\s+|compute\s+|find\s+)/i, "")
    .replace(/^(?:what\s+is\s+|what's\s+)/i, "")
    .replace(/[?.!]+$/g, "")
    .trim();
  return normalizeSpokenNumbers(base);
}

/**
 * Evaluate a natural-language arithmetic request deterministically.
 * Returns `{ value, unit, formatted, expression }`, or `null` if the input does
 * not match a safe natural-language arithmetic pattern (so plain arithmetic
 * expressions fall through to the shunting-yard `calculate()` parser).
 * Throws an explicit Error on division by zero or invalid/mixed units.
 */
export function evaluateNaturalMath(input) {
  const raw = String(input || "").trim();
  if (!raw || raw.length > 240) return null;
  const s = stripOuterPunct(raw);
  if (!s) return null;

  // 1. "<P>% of <X>"
  {
    const m = new RegExp(`^(-?\\d+(?:\\.\\d+)?)\\s*%\\s+of\\s+${NUM_PATTERN}$`, "i").exec(s);
    if (m) {
      const pct = Number(m[1]);
      const base = parseToken(s.slice(s.toLowerCase().indexOf(" of ") + 4));
      if (!Number.isFinite(pct) || !base) return null;
      const value = roundClean((pct / 100) * base.value, base.currency ? 2 : 6);
      const unit = base.currency || null;
      return { value, unit, formatted: formatResult(value, unit), expression: `(${pct} / 100) * ${base.value}` };
    }
  }

  // 2. "what percentage/percent is <X> of <Y>"
  {
    const cleaned = raw.trim().replace(/^(?:please\s+|tell\s+me\s+)/i, "").replace(/[?.!]+$/g, "").trim();
    const m = new RegExp(`^what\\s+percent(?:age)?\\s+is\\s+(${NUM_PATTERN})\\s+of\\s+(${NUM_PATTERN})$`, "i").exec(cleaned);
    if (m) {
      const part = parseToken(m[1]);
      const whole = parseToken(m[6]);
      if (!part || !whole) return null;
      if (whole.value === 0) throw new Error("Cannot compute a percentage of zero.");
      assertUnitConsistency(part, whole);
      const value = roundClean((part.value / whole.value) * 100, 4);
      return { value, unit: "%", formatted: formatResult(value, "%"), expression: `(${part.value} / ${whole.value}) * 100` };
    }
  }

  // 3. "increase/raise/grow <X> by <P>%" or "reduce/decrease/discount/lower <X> by <P>%"
  {
    const m = new RegExp(`^(increase|raise|grow|reduce|decrease|discount|lower)\\s+(${NUM_PATTERN})\\s+by\\s+(-?\\d+(?:\\.\\d+)?)\\s*%$`, "i").exec(s);
    if (m) {
      const verb = m[1].toLowerCase();
      const base = parseToken(m[2]);
      const pct = Number(m[7]);
      if (!base || !Number.isFinite(pct)) return null;
      const isUp = verb === "increase" || verb === "raise" || verb === "grow";
      const factor = isUp ? 1 + pct / 100 : 1 - pct / 100;
      const value = roundClean(base.value * factor, base.currency ? 2 : 6);
      const unit = base.currency || null;
      return { value, unit, formatted: formatResult(value, unit), expression: `${base.value} * ${roundClean(factor, 6)}` };
    }
  }

  // 4. "add <A> and <B>" / "sum of <A> and <B>" / "total of <A> and <B>"
  {
    const m = new RegExp(`^(?:add|sum\\s+of|total\\s+of)\\s+(${NUM_PATTERN})\\s+(?:and|plus|\\+)\\s+(${NUM_PATTERN})$`, "i").exec(s);
    if (m) {
      const a = parseToken(m[1]);
      const b = parseToken(m[6]);
      if (!a || !b) return null;
      const unit = assertUnitConsistency(a, b);
      const value = roundClean(a.value + b.value, unit === "INR" ? 2 : 6);
      return { value, unit, formatted: formatResult(value, unit), expression: `${a.value} + ${b.value}` };
    }
  }

  // 5. "difference between <A> and <B>"
  {
    const m = new RegExp(`^(?:the\\s+)?difference\\s+between\\s+(${NUM_PATTERN})\\s+and\\s+(${NUM_PATTERN})$`, "i").exec(s);
    if (m) {
      const a = parseToken(m[1]);
      const b = parseToken(m[6]);
      if (!a || !b) return null;
      const unit = assertUnitConsistency(a, b);
      const value = roundClean(Math.abs(a.value - b.value), unit === "INR" ? 2 : 6);
      return { value, unit, formatted: formatResult(value, unit), expression: `abs(${a.value} - ${b.value})` };
    }
  }

  // 6. "split <A> equally between/among/across <N> [people|ways|friends|members]"
  {
    const m = new RegExp(`^split\\s+(${NUM_PATTERN})\\s+(?:equally\\s+)?(?:between|among|across|into)\\s+(-?\\d+(?:\\.\\d+)?)(?:\\s+(?:people|persons|ways|friends|members|parts|shares))?$`, "i").exec(s);
    if (m) {
      const total = parseToken(m[1]);
      const count = Number(m[6]);
      if (!total || !Number.isFinite(count)) return null;
      if (count <= 0) throw new Error("Cannot split among zero or negative shares.");
      const unit = total.currency || null;
      const value = roundClean(total.value / count, unit === "INR" ? 2 : 6);
      return { value, unit, formatted: formatResult(value, unit), expression: `${total.value} / ${count}` };
    }
  }

  // 7. "convert <A> to rupees/inr/rs"
  {
    const m = new RegExp(`^convert\\s+(${NUM_PATTERN})\\s+(?:to|into)\\s+(?:rupees|rs\\.?|inr)$`, "i").exec(s);
    if (m) {
      const a = parseToken(m[1]);
      if (!a) return null;
      const value = roundClean(a.value, 2);
      return { value, unit: "INR", formatted: formatResult(value, "INR"), expression: String(value) };
    }
  }

  // 8. Pure single currency/scale normalization when accompanied by ₹/Rs/INR/lakh/crore?
  //    Leave ambiguous bare prose alone; only handle simple binary inline expressions with ₹/commas/scales.
  if (/(?:₹|\brs\.?|\binr|\blakh|\blac|\bcrore|\bcr\b)/i.test(s) && !/[a-z]{4,}/i.test(s.replace(/\b(?:crores?|lakhs?|lacs?|thousand|hundred|inr|rs)\b/gi, ""))) {
    const unit = /(?:₹|\brs\.?|\binr)/i.test(s) ? "INR" : null;
    const normalized = s
      .replace(/₹|\brs\.?|\binr/gi, "")
      .replace(/,/g, "")
      .replace(/(\d+(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|thousand|hundred)\b/gi, (_, num, scale) => `(${num}*${SCALE_MULT[scale.toLowerCase()]})`)
      .trim();
    if (/^[-+*/%^()0-9.\s]+$/.test(normalized)) {
      return { value: null, unit, normalized, formatted: null, expression: normalized };
    }
  }

  return null;
}

export { formatResult };
