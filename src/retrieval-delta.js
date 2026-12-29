/**
 * retrieval-delta.js — extractive-first evidence and deterministic deltas.
 *
 * Two deliberately model-free operations:
 *   1. `extractExtractiveEvidence` picks the exact sentences/lines that answer
 *      a question from already-retrieved passages. The model (if one is used
 *      at all) reasons over whole cited units instead of paying to re-read and
 *      re-phrase long chunks.
 *   2. `diffLinesDelta` computes an order-preserving LCS line diff with
 *      bounded hunks, replacing set-membership comparisons that lose position
 *      and treat reordered identical lines as different content.
 *
 * Everything here is deterministic and bounded: same input, same output, no
 * network, no model call, no file access.
 */

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "did", "does", "do",
  "for", "from", "how", "in", "is", "it", "me", "my", "of", "on", "or", "our",
  "that", "the", "their", "them", "then", "there", "these", "they", "this",
  "to", "was", "what", "when", "where", "which", "who", "why", "will", "with",
  "you", "your",
]);

export function tokenizeForRetrieval(text, { dropStopwords = true } = {}) {
  const raw = String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*/gu) || [];
  return raw.filter((token) => !dropStopwords || !STOPWORDS.has(token));
}

function splitIntoUnits(text) {
  const units = [];
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Sentence-split ordinary prose lines; keep code/markdown lines whole.
    const sentences = line.match(/[^.!?]+[.!?]+["')\]]*\s*|\S[^.!?]*$/g) || [line];
    for (const sentence of sentences) {
      const unit = sentence.trim();
      if (unit) units.push(unit);
    }
  }
  return units;
}

/**
 * Select whole evidence units from retrieved passages.
 *
 * @param {{question: string, passages?: Array<object>, maxUnits?: number, maxChars?: number}} input
 * passages look like document-library hits/sources: `{id, path, fileName, start, end, snippet|text|content}`.
 * @returns {{units: Array<object>, chars: number, truncated: boolean}}
 */
export function extractExtractiveEvidence({ question = "", passages = [], maxUnits = 6, maxChars = 1400 } = {}) {
  const terms = [...new Set(tokenizeForRetrieval(question))];
  const phrase = String(question ?? "").trim().toLowerCase();
  const capUnits = Math.max(1, Math.floor(Number(maxUnits) || 6));
  const capChars = Math.max(120, Math.floor(Number(maxChars) || 1400));
  const candidates = [];

  (Array.isArray(passages) ? passages : []).forEach((passage, sourceIndex) => {
    const text = passage?.snippet ?? passage?.text ?? passage?.content ?? "";
    splitIntoUnits(text).forEach((unit, unitIndex) => {
      const lower = unit.toLowerCase();
      const matchedTerms = terms.filter((term) => lower.includes(term));
      if (!matchedTerms.length && !(phrase && lower.includes(phrase))) return;
      let score = matchedTerms.length * 3 + Math.min(3, matchedTerms.length / Math.max(1, terms.length) * 3);
      if (phrase && lower.includes(phrase)) score += 4;
      // Slight preference for earlier sources/units: stable and explainable.
      score -= sourceIndex * 0.01 + unitIndex * 0.001;
      candidates.push({
        sourceId: passage?.id ?? sourceIndex + 1,
        path: passage?.path || "",
        fileName: passage?.fileName || passage?.ref || "",
        start: passage?.start ?? null,
        end: passage?.end ?? null,
        text: unit,
        score: Number(score.toFixed(3)),
        matchedTerms,
        sourceIndex,
        unitIndex,
      });
    });
  });

  candidates.sort((a, b) => b.score - a.score || a.sourceIndex - b.sourceIndex || a.unitIndex - b.unitIndex);

  // Diversity first: best unit from each source, then fill remaining slots.
  const chosen = [];
  const seenSources = new Set();
  for (const candidate of candidates) {
    if (chosen.length >= capUnits) break;
    if (seenSources.has(candidate.sourceIndex)) continue;
    seenSources.add(candidate.sourceIndex);
    chosen.push(candidate);
  }
  for (const candidate of candidates) {
    if (chosen.length >= capUnits) break;
    if (!chosen.includes(candidate)) chosen.push(candidate);
  }
  chosen.sort((a, b) => a.sourceIndex - b.sourceIndex || a.unitIndex - b.unitIndex);

  const units = [];
  let chars = 0;
  let truncated = false;
  for (const candidate of chosen) {
    const cost = candidate.text.length + 1;
    if (units.length && chars + cost > capChars) { truncated = true; continue; }
    units.push({
      sourceId: candidate.sourceId,
      path: candidate.path,
      fileName: candidate.fileName,
      start: candidate.start,
      end: candidate.end,
      text: candidate.text,
      score: candidate.score,
      matchedTerms: candidate.matchedTerms,
    });
    chars += cost;
  }
  return { units, chars, truncated: truncated || units.length < chosen.length };
}

function toLines(text) {
  const value = String(text ?? "");
  if (!value) return [];
  const lines = value.split(/\r?\n/);
  // A trailing newline is terminator, not an extra blank final line.
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Order-preserving LCS diff with bounded hunks.
 * @returns {{identical: boolean, added: Array<{line:number,text:string}>, removed: Array<{line:number,text:string}>, hunks: Array<object>, counts: {added:number,removed:number,unchanged:number}}}
 */
export function diffLinesDelta(leftText = "", rightText = "", { context = 1, maxHunks = 12 } = {}) {
  const left = toLines(leftText);
  const right = toLines(rightText);
  const n = left.length;
  const m = right.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const idx = i * width + j;
      dp[idx] = left[i] === right[j]
        ? dp[(i + 1) * width + (j + 1)] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      ops.push({ type: "same", left: i + 1, right: j + 1, text: left[i] });
      i++; j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push({ type: "removed", left: i + 1, text: left[i] });
      i++;
    } else {
      ops.push({ type: "added", right: j + 1, text: right[j] });
      j++;
    }
  }
  while (i < n) { ops.push({ type: "removed", left: i + 1, text: left[i] }); i++; }
  while (j < m) { ops.push({ type: "added", right: j + 1, text: right[j] }); j++; }

  const added = ops.filter((op) => op.type === "added").map((op) => ({ line: op.right, text: op.text }));
  const removed = ops.filter((op) => op.type === "removed").map((op) => ({ line: op.left, text: op.text }));
  const unchanged = ops.filter((op) => op.type === "same").length;
  const ctx = Math.max(0, Math.floor(Number(context) || 0));
  const capHunks = Math.max(0, Math.floor(Number(maxHunks) || 0));
  const hunks = [];
  let cursor = 0;
  while (cursor < ops.length && hunks.length < capHunks) {
    const firstChange = ops.findIndex((op, idx) => idx >= cursor && op.type !== "same");
    if (firstChange === -1) break;
    const start = Math.max(0, firstChange - ctx);
    let end = firstChange;
    let lastChange = firstChange;
    while (end < ops.length) {
      if (ops[end].type !== "same") lastChange = end;
      if (end - lastChange > ctx * 2) break;
      end++;
    }
    const slice = ops.slice(start, Math.min(ops.length, lastChange + ctx + 1));
    const firstRemoved = slice.find((op) => op.type === "removed");
    const firstAdded = slice.find((op) => op.type === "added");
    hunks.push({
      leftStart: firstRemoved?.left ?? slice.find((op) => op.right)?.right ?? null,
      rightStart: firstAdded?.right ?? slice.find((op) => op.left)?.left ?? null,
      removed: slice.filter((op) => op.type === "removed").map((op) => ({ line: op.left, text: op.text })),
      added: slice.filter((op) => op.type === "added").map((op) => ({ line: op.right, text: op.text })),
      context: slice.filter((op) => op.type === "same").map((op) => ({ left: op.left, right: op.right, text: op.text })),
    });
    cursor = lastChange + 1;
  }

  let totalHunks = 0;
  {
    let inHunk = false;
    let sameRun = 0;
    for (const op of ops) {
      if (op.type === "same") {
        sameRun += 1;
        if (inHunk && sameRun > ctx * 2) inHunk = false;
      } else {
        if (!inHunk) totalHunks += 1;
        inHunk = true;
        sameRun = 0;
      }
    }
  }
  return {
    identical: left.length === right.length && left.every((line, idx) => line === right[idx]),
    added,
    removed,
    hunks,
    hunksTruncated: totalHunks > hunks.length,
    counts: { added: added.length, removed: removed.length, unchanged },
  };
}
