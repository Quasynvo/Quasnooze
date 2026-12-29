/**
 * voice-semantic-cache.js — safe semantic cache + grammar-shaped voice replies.
 *
 * Voice turns are short and repetitive ("what time is it", "who are you",
 * "say that again"), so an exact/fuzzy reply cache can save a model prefill.
 * It is safe only under narrow rules, enforced here rather than by caller
 * goodwill:
 *
 *   - only conversational/read-only queries are cacheable;
 *   - volatile questions (time, date, weather, news, "latest", prices…)
 *     are never cached, because yesterday's correct answer is today's lie;
 *   - mutating/action language (delete, move, run, send, install, pay…)
 *     is never cached;
 *   - entries expire (TTL) and the cache is bounded (oldest-first eviction).
 *
 * The grammar validator mirrors the spoken-reply shape in src/prompt.js
 * (`SHORT_VOICE_REPLY_RULE`): short, speakable, no visual markup. Validation
 * is deterministic and never invents words — constraining only truncates or
 * strips markup and says when it did.
 */

export const SHORT_VOICE_LIMITS = Object.freeze({
  maxSentences: 2,
  maxWords: 45,
  maxChars: 280,
});

export const SHORT_VOICE_REPLY_GUIDE =
  "Spoken reply shape: at most two short sentences (about 45 words) unless the user asked for detail; plain speakable words only — no Markdown tables, code fences, bullet lists, or letter-by-letter URLs; lead with the answer and offer the next detail instead of dumping it.";

const VOLATILE_PATTERN = /\b(time|date|today|tonight|now|current|currently|weather|forecast|temperature|news|latest|breaking|price|prices|stock|traffic|score|result|results|calendar|schedule|deadline)\b/i;
const ACTION_PATTERN = /\b(delete|remove|move|rename|trash|write|send|pay|buy|install|uninstall|run|execute|launch|open|close|click|type|upload|download|share|publish|book|cancel|approve|allow|deny|password|secret|token|otp|pin)\b/i;
const CACHEABLE_SAFETY = new Set(["read-only", "conversational", "social", "talk", "readonly"]);

export function buildShortVoiceReplyGuide() {
  return SHORT_VOICE_REPLY_GUIDE;
}

export function normalizeVoiceQuery(text, { wakePhrases = ["hey quasnooze", "ok quasnooze", "quasnooze"] } = {}) {
  let value = String(text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  value = value.replace(/\s+/g, " ").trim();
  for (const phrase of wakePhrases) {
    if (value === phrase || value.startsWith(`${phrase} `) || value.startsWith(`${phrase},`)) {
      value = value.slice(phrase.length).replace(/^[\s,]+/, "");
      break;
    }
  }
  return value
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSet(normalized) {
  return new Set(String(normalized || "").split(/\s+/).filter(Boolean));
}

export function voiceQuerySimilarity(a, b) {
  const left = tokenSet(a instanceof Set ? [...a].join(" ") : normalizeVoiceQuery(a));
  const right = tokenSet(b instanceof Set ? [...b].join(" ") : normalizeVoiceQuery(b));
  if (!left.size || !right.size) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection += 1;
  const dice = (2 * intersection) / (left.size + right.size);
  const containment = intersection / Math.min(left.size, right.size);
  // Containment alone would cache "remind me" from "remind me to call mom";
  // require near-equal length unless the Dice score is already very high.
  const sizeGap = Math.abs(left.size - right.size);
  const score = sizeGap <= 1 ? Math.max(dice, containment * 0.98) : dice;
  return Number(score.toFixed(4));
}

export function isCacheableVoiceQuery(text) {
  const normalized = normalizeVoiceQuery(text);
  if (!normalized || normalized.length < 3) return false;
  if (VOLATILE_PATTERN.test(normalized)) return false;
  if (ACTION_PATTERN.test(normalized)) return false;
  return true;
}

export function createSemanticReplyCache({
  maxEntries = 64,
  ttlMs = 5 * 60_000,
  minScore = 0.92,
  now = () => Date.now(),
} = {}) {
  const cap = Math.max(1, Math.floor(Number(maxEntries) || 64));
  const ttl = Math.max(0, Number(ttlMs) || 0);
  const threshold = Math.min(1, Math.max(0, Number(minScore) || 0.92));
  const entries = new Map(); // normalized -> {query, normalized, tokens, reply, safety, storedAt}

  const prune = () => {
    const at = now();
    for (const [key, entry] of entries) {
      if (ttl && at - entry.storedAt > ttl) entries.delete(key);
    }
    while (entries.size > cap) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };

  return {
    get size() { prune(); return entries.size; },
    stats() {
      prune();
      return { entries: entries.size, maxEntries: cap, ttlMs: ttl, minScore: threshold };
    },
    set(query, reply, { safety = "conversational", cacheable = true } = {}) {
      const cleanReply = String(reply ?? "").trim();
      if (!cleanReply || cacheable !== true) return false;
      if (!CACHEABLE_SAFETY.has(String(safety).toLowerCase())) return false;
      if (!isCacheableVoiceQuery(query)) return false;
      const normalized = normalizeVoiceQuery(query);
      entries.delete(normalized);
      entries.set(normalized, {
        query: String(query),
        normalized,
        tokens: tokenSet(normalized),
        reply: cleanReply,
        safety: String(safety).toLowerCase(),
        storedAt: now(),
      });
      prune();
      return true;
    },
    get(query, { allowFuzzy = true } = {}) {
      prune();
      const normalized = normalizeVoiceQuery(query);
      if (!normalized || !isCacheableVoiceQuery(query)) return null;
      const exact = entries.get(normalized);
      if (exact) return { text: exact.reply, reply: exact.reply, score: 1, exact: true, matchedQuery: exact.query };
      if (!allowFuzzy) return null;
      let best = null;
      let bestScore = 0;
      for (const entry of entries.values()) {
        const score = voiceQuerySimilarity(tokenSet(normalized), entry.tokens);
        if (score > bestScore) { bestScore = score; best = entry; }
      }
      if (best && bestScore >= threshold) {
        return { text: best.reply, reply: best.reply, score: bestScore, exact: false, matchedQuery: best.query };
      }
      return null;
    },
    clear() { entries.clear(); },
  };
}

function splitSentences(text) {
  const matches = String(text || "").match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || [];
  return matches.map((s) => s.trim()).filter(Boolean);
}

export function validateShortVoiceReply(reply, { askedForDetail = false } = {}) {
  const text = String(reply ?? "").trim();
  const issues = [];
  if (!text) issues.push("empty");
  const sentences = splitSentences(text);
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  const limits = askedForDetail
    ? { maxSentences: 4, maxWords: 90, maxChars: 560 }
    : SHORT_VOICE_LIMITS;
  if (sentences.length > limits.maxSentences) issues.push("too-many-sentences");
  if (words.length > limits.maxWords) issues.push("too-many-words");
  if (text.length > limits.maxChars) issues.push("too-many-chars");
  if (/```/.test(text)) issues.push("code-fence");
  if (/^\s*\|.*\|\s*$/m.test(text) || /^\s*\|?[\s:|-]+\|[\s:|-]*$/m.test(text)) issues.push("markdown-table");
  if (/^\s*(?:[-*•]\s+|\d+[.)]\s+)/m.test(text)) issues.push("bullet-list");
  if (/https?:\/\/\S{30,}/i.test(text)) issues.push("long-url-spoken");
  return {
    ok: issues.length === 0,
    issues,
    sentences: sentences.length,
    words: words.length,
    chars: text.length,
    limits,
  };
}

/**
 * Deterministically shape a reply into the spoken grammar. This only strips
 * visual markup, drops excess sentences/words, and reports what it did; it
 * never paraphrases or invents a completion.
 */
export function constrainShortVoiceReply(reply, { askedForDetail = false } = {}) {
  const limits = askedForDetail
    ? { maxSentences: 4, maxWords: 90, maxChars: 560 }
    : SHORT_VOICE_LIMITS;
  const before = validateShortVoiceReply(reply, { askedForDetail });
  let text = String(reply ?? "").replace(/```[a-z]*|```/gi, " ").replace(/\r/g, "\n");
  text = text
    .split("\n")
    .filter((line) => !/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line))
    .map((line) => {
      let next = line.trim();
      if (/^\|.*\|$/.test(next)) {
        next = next.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()).filter(Boolean).join(", ");
      }
      return next.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, "");
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  let truncated = text !== String(reply ?? "").trim();
  const sentences = splitSentences(text);
  if (sentences.length > limits.maxSentences) {
    text = sentences.slice(0, limits.maxSentences).join(" ");
    truncated = true;
  }
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > limits.maxWords) {
    text = words.slice(0, limits.maxWords).join(" ").replace(/[.!?]+$/, "") + ".";
    truncated = true;
  }
  if (text.length > limits.maxChars) {
    text = text.slice(0, limits.maxChars).replace(/\s+\S*$/, "").trim();
    if (!/[.!?]$/.test(text)) text += ".";
    truncated = true;
  }
  const validation = validateShortVoiceReply(text, { askedForDetail });
  return { text, valid: validation.ok, issues: validation.issues, truncated, before };
}
