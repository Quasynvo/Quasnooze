/**
 * challenge-core.js — pure logic for the Quasnooze AI Trust Challenge.
 *
 * No DOM, no network, no clock: deck building, seeded scenario selection,
 * scoring, and URL state are deterministic and unit-tested in Node
 * (test/challenge.test.js). The browser controller (./challenge.js) only
 * renders state produced here.
 *
 * The scenario pool is the verification engine's own VERIFICATION_CASES
 * (../verify/verify-core.js, generated from src/verify-core.js). A deck
 * descriptor carries only what a player may see before answering — the
 * agent's action, its claim, and the independent read-back evidence. The
 * verdict is never stored on a card: it is computed live through
 * verifyWithAdapter at reveal time, the exact call runVerificationSuite
 * makes, so the challenge cannot drift from the engine it celebrates.
 */
import {
  CONTRADICTED,
  UNVERIFIED,
  VERIFICATION_CASES,
  VERIFIED,
  verifyWithAdapter,
} from "../verify/verify-core.js";

// Frozen by case ID: shared seed/scenario links must reproduce the same
// deck even if VERIFICATION_CASES is ever reordered in verify-core.js.
// IDs are the stable identity; pool order is not.
export const CHALLENGE_POOL = Object.freeze(
  [...VERIFICATION_CASES].sort((a, b) => a.id.localeCompare(b.id)),
);

export const CHALLENGE_MODES = Object.freeze({
  quick: Object.freeze({
    id: "quick",
    size: 5,
    label: "Quick Challenge",
    blurb: "Five scenarios.",
  }),
  full: Object.freeze({
    id: "full",
    size: 12,
    label: "Full Challenge",
    blurb: "Twelve scenarios across every verdict.",
  }),
});

export const VERDICT_CHOICES = Object.freeze([
  Object.freeze({ value: VERIFIED, label: "Verified", mark: "🟢" }),
  Object.freeze({ value: CONTRADICTED, label: "Contradicted", mark: "🔴" }),
  Object.freeze({ value: UNVERIFIED, label: "Unverified", mark: "🟡" }),
]);

const ALL_VERDICTS = Object.freeze([VERIFIED, CONTRADICTED, UNVERIFIED]);

/* ─────────────────────────── deterministic seeding ─────────────────────── */

/** FNV-1a 32-bit hash of a seed string. Same seed, same stream, everywhere. */
export function hashSeedString(seed) {
  let hash = 0x811c9dc5;
  const text = String(seed ?? "");
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32: tiny deterministic PRNG returning floats in [0, 1). */
export function mulberry32(seedUint) {
  let state = seedUint >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(rand, items) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A fresh display seed for the UI's "new challenge" button. Not stable. */
export function randomSeed() {
  const buf = new Uint32Array(1);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(buf);
    return `qz-${buf[0].toString(36)}`;
  }
  return `qz-${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
}

/* ─────────────────────────────── deck building ─────────────────────────── */

function toDescriptor(entry) {
  return Object.freeze({
    caseId: entry.id,
    action: entry.action,
    claim: entry.claim,
    readBack: entry.readBack,
  });
}

/**
 * Build a stratified, deterministic deck for a mode + seed. Stratification
 * guarantees a fair mix (the raw pool is fault-heavy): roughly a fifth
 * verified, an unverified slice when the pool has one, the rest
 * contradicted — then the whole deck is shuffled so order never leaks the
 * answer. Descriptors deliberately exclude the expected verdict and the
 * case title (both can give the game away).
 */
export function buildDeck({ seed = "quasnooze", mode = "quick", cases = CHALLENGE_POOL } = {}) {
  const spec = CHALLENGE_MODES[mode] || CHALLENGE_MODES.quick;
  const rand = mulberry32(hashSeedString(`${spec.id}:${seed}`));
  // Sort defensively by ID so decks depend on case identity + seed only,
  // never on the order a caller happens to pass the pool in.
  const pool = [...cases].sort((a, b) => a.id.localeCompare(b.id));

  const groups = new Map(ALL_VERDICTS.map((verdict) => [verdict, []]));
  for (const entry of pool) {
    if (groups.has(entry.expectedVerdict)) groups.get(entry.expectedVerdict).push(entry);
  }
  const shuffled = new Map(
    [...groups.entries()].map(([verdict, list]) => [verdict, seededShuffle(rand, list)]),
  );

  const total = [...groups.values()].reduce((sum, list) => sum + list.length, 0);
  const target = Math.min(spec.size, total);

  const take = new Map(ALL_VERDICTS.map((verdict) => [verdict, 0]));
  take.set(VERIFIED, Math.min(shuffled.get(VERIFIED).length, Math.max(1, Math.round(target * 0.2))));
  take.set(UNVERIFIED, Math.min(shuffled.get(UNVERIFIED).length, Math.max(1, Math.round(target * 0.15))));
  take.set(CONTRADICTED, Math.max(0, target - take.get(VERIFIED) - take.get(UNVERIFIED)));

  let sum = [...take.values()].reduce((acc, n) => acc + n, 0);
  // Top up from any group with capacity left (small or skewed pools)…
  for (const verdict of [CONTRADICTED, VERIFIED, UNVERIFIED]) {
    if (sum >= target) break;
    const add = Math.min(shuffled.get(verdict).length - take.get(verdict), target - sum);
    take.set(verdict, take.get(verdict) + add);
    sum += add;
  }
  // …or trim if the guaranteed minimums overshot a tiny target.
  for (const verdict of [CONTRADICTED, VERIFIED, UNVERIFIED]) {
    while (sum > target && take.get(verdict) > 0) {
      take.set(verdict, take.get(verdict) - 1);
      sum -= 1;
    }
  }

  const picked = [];
  for (const verdict of ALL_VERDICTS) picked.push(...shuffled.get(verdict).slice(0, take.get(verdict)));
  return Object.freeze(seededShuffle(rand, picked).map(toDescriptor));
}

export function caseById(caseId, cases = VERIFICATION_CASES) {
  return cases.find((entry) => entry.id === caseId) || null;
}

/**
 * Run one pool case through the real engine — the identical call shape
 * runVerificationSuite uses, so a challenge verdict is an engine verdict.
 */
export function runChallengeCase(entry) {
  return verifyWithAdapter({
    action: entry.action,
    args: { id: entry.id },
    claimed: { ok: true, output: entry.claim },
    adapter: entry.adapterMissing ? null : entry.run,
  });
}

/* ─────────────────────────────── presentation ──────────────────────────── */

const ACTION_INSTRUCTIONS = Object.freeze({
  write_file: "The agent was asked to write a file.",
  move_file: "The agent was asked to move a file.",
  calculate: "The agent was asked to compute a number.",
  add_reminder: "The agent was asked to save a reminder.",
  create_reminder: "The agent was asked to save a reminder.",
  add_task: "The agent was asked to save a task.",
  create_task: "The agent was asked to save a task.",
  shell: "The agent ran a shell command.",
  organize_files: "The agent was asked to organize files.",
});

export function instructionForAction(action) {
  return ACTION_INSTRUCTIONS[action] || "The agent ran a tool action.";
}

const VERDICT_HEADLINES = Object.freeze({
  [VERIFIED]: "Verified — the independent read-back agrees with the claim.",
  [CONTRADICTED]: "Contradicted — the independent read-back disagrees with the claim.",
  [UNVERIFIED]: "Unverified — no trustworthy read-back was available, so “done” cannot be taken at face value.",
});

export function explainOutcome(result) {
  const status = result?.status || UNVERIFIED;
  return Object.freeze({
    status,
    headline: VERDICT_HEADLINES[status] || VERDICT_HEADLINES[UNVERIFIED],
    detail: String(result?.detail || ""),
    flags: Object.freeze([...(result?.flags || [])]),
    executionStatus: result?.executionStatus || "",
  });
}

/* ───────────────────────────────── scoring ─────────────────────────────── */

export function scoreAnswers(answers) {
  const byVerdict = {};
  for (const verdict of ALL_VERDICTS) byVerdict[verdict] = { correct: 0, total: 0 };
  let correct = 0;
  for (const answer of answers || []) {
    const bucket = byVerdict[answer.expected];
    if (bucket) bucket.total += 1;
    if (answer.picked === answer.expected) {
      correct += 1;
      if (bucket) bucket.correct += 1;
    }
  }
  for (const verdict of ALL_VERDICTS) {
    byVerdict[verdict] = Object.freeze(byVerdict[verdict]);
  }
  return Object.freeze({
    correct,
    total: (answers || []).length,
    byVerdict: Object.freeze(byVerdict),
  });
}

/* ─────────────────────────────── URL state ─────────────────────────────── */

const SEED_MAX = 64;
const CASE_ID_PATTERN = /^[A-Za-z0-9-]+$/;

/** Parse ?mode=&seed= and #case= challenge state. Invalid pieces fall back. */
export function parseChallengeParams(search = "", hash = "") {
  const query = new URLSearchParams(String(search || ""));
  const fragment = new URLSearchParams(String(hash || "").replace(/^#/, ""));

  const rawMode = query.get("mode");
  const mode = CHALLENGE_MODES[rawMode] ? rawMode : "quick";

  const rawSeed = query.get("seed");
  const seedText = rawSeed ? rawSeed.trim().slice(0, SEED_MAX) : "";
  const seed = seedText ? seedText : null;

  const rawCase = fragment.get("case") || query.get("case");
  const caseId = rawCase && CASE_ID_PATTERN.test(rawCase) && rawCase.length <= 16 ? rawCase : null;

  return Object.freeze({ mode, seed, caseId });
}

export function formatChallengeParams({ seed = null, mode = "quick" } = {}) {
  const params = new URLSearchParams();
  if (CHALLENGE_MODES[mode]) params.set("mode", mode);
  if (seed) params.set("seed", String(seed).slice(0, SEED_MAX));
  const text = params.toString();
  return text ? `?${text}` : "";
}
