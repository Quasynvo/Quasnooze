/**
 * test/challenge.test.js — the AI Trust Challenge core (site/challenge/).
 *
 * The page renders in a browser, but everything that decides correctness —
 * deck selection, stratification, scoring, URL state, and the verdict path —
 * lives in the DOM-free challenge-core and is pinned here. The scenario pool
 * is the verification engine's real VERIFICATION_CASES: every expected
 * verdict is re-derived by running the engine, so a challenge card can never
 * teach an answer the engine does not produce.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  CHALLENGE_MODES,
  CHALLENGE_POOL,
  buildDeck,
  caseById,
  explainOutcome,
  formatChallengeParams,
  instructionForAction,
  parseChallengeParams,
  runChallengeCase,
  scoreAnswers,
} from "../site/challenge/challenge-core.js";
import { CONTRADICTED, UNVERIFIED, VERIFIED } from "../site/verify/verify-core.js";

function verdictCounts(deck) {
  const counts = { [VERIFIED]: 0, [CONTRADICTED]: 0, [UNVERIFIED]: 0 };
  for (const card of deck) counts[caseById(card.caseId).expectedVerdict] += 1;
  return counts;
}

test("challenge: every pool case's expected verdict is what the engine computes", async () => {
  assert.ok(CHALLENGE_POOL.length >= 20, "pool should carry the full fault-injection set");
  for (const entry of CHALLENGE_POOL) {
    const result = await runChallengeCase(entry);
    assert.equal(result.status, entry.expectedVerdict, `${entry.id} (${entry.title})`);
  }
});

test("challenge: quick deck is 5 stratified cards, deterministic per seed, leak-free", () => {
  const deck = buildDeck({ seed: "alpha", mode: "quick" });
  assert.equal(deck.length, CHALLENGE_MODES.quick.size);

  const counts = verdictCounts(deck);
  assert.ok(counts[VERIFIED] >= 1, "quick deck needs a verified card");
  assert.ok(counts[UNVERIFIED] >= 1, "quick deck needs an unverified card");
  assert.ok(counts[CONTRADICTED] >= 1, "quick deck needs a contradicted card");

  // Same seed + mode → identical deck (ids and order).
  assert.deepEqual(buildDeck({ seed: "alpha", mode: "quick" }), deck);

  // Descriptors expose only pre-answer information: no verdict, no title.
  for (const card of deck) {
    assert.deepEqual(Object.keys(card).sort(), ["action", "caseId", "claim", "readBack"]);
    assert.equal("expectedVerdict" in card, false);
    assert.equal("title" in card, false);
  }

  // No repeats inside a deck.
  assert.equal(new Set(deck.map((c) => c.caseId)).size, deck.length);
});

test("challenge: full deck is 12 cards and a different seed reshuffles", () => {
  const full = buildDeck({ seed: "alpha", mode: "full" });
  assert.equal(full.length, CHALLENGE_MODES.full.size);
  const counts = verdictCounts(full);
  assert.ok(counts[VERIFIED] >= 2, "full deck should carry multiple verified cards");
  assert.ok(counts[UNVERIFIED] >= 1, "full deck should carry an unverified card");

  const other = buildDeck({ seed: "beta", mode: "full" }).map((c) => c.caseId);
  assert.notDeepEqual(other, full.map((c) => c.caseId));
});

test("challenge: pool is frozen by case ID; decks ignore input order", () => {
  // Shared seed links must reproduce the same deck even if the engine's
  // case list is ever reordered — identity is the ID, never the position.
  const ids = CHALLENGE_POOL.map((c) => c.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a.localeCompare(b)), "pool sorted by case ID");
  const reversed = [...CHALLENGE_POOL].reverse();
  assert.deepEqual(
    buildDeck({ seed: "alpha", mode: "full", cases: reversed }),
    buildDeck({ seed: "alpha", mode: "full" }),
    "deck identical regardless of pool input order",
  );
});

test("challenge: tiny pools still yield sane decks", () => {
  const tiny = [
    { id: "X1", action: "write_file", claim: "saved", readBack: "ok", expectedVerdict: VERIFIED, run: () => ({}) },
    { id: "X2", action: "move_file", claim: "moved", readBack: "gone", expectedVerdict: CONTRADICTED, run: () => ({}) },
  ];
  const deck = buildDeck({ seed: "s", mode: "full", cases: tiny });
  assert.equal(deck.length, 2);
  assert.deepEqual(new Set(deck.map((c) => c.caseId)), new Set(["X1", "X2"]));
});

test("challenge: outcome explanations follow the engine verdict", async () => {
  const clean = CHALLENGE_POOL.find((c) => c.expectedVerdict === VERIFIED);
  const explained = explainOutcome(await runChallengeCase(clean));
  assert.equal(explained.status, VERIFIED);
  assert.match(explained.headline, /^Verified/);

  const fault = CHALLENGE_POOL.find((c) => c.expectedVerdict === CONTRADICTED);
  assert.match(explainOutcome(await runChallengeCase(fault)).headline, /^Contradicted/);

  const unverified = explainOutcome({ status: UNVERIFIED, detail: "no adapter", flags: ["NO_ADAPTER"] });
  assert.match(unverified.headline, /^Unverified/);
  assert.deepEqual([...unverified.flags], ["NO_ADAPTER"]);
});

test("challenge: instructions are honest for known actions and safe for unknown ones", () => {
  assert.match(instructionForAction("write_file"), /write a file/);
  assert.match(instructionForAction("calculate"), /compute/);
  assert.match(instructionForAction("something_new"), /tool action/);
  assert.match(instructionForAction(undefined), /tool action/);
});

test("challenge: scoring tallies total and per-verdict accuracy", () => {
  const score = scoreAnswers([
    { expected: VERIFIED, picked: VERIFIED },
    { expected: CONTRADICTED, picked: VERIFIED },
    { expected: CONTRADICTED, picked: CONTRADICTED },
    { expected: UNVERIFIED, picked: UNVERIFIED },
  ]);
  assert.equal(score.correct, 3);
  assert.equal(score.total, 4);
  assert.deepEqual({ ...score.byVerdict[VERIFIED] }, { correct: 1, total: 1 });
  assert.deepEqual({ ...score.byVerdict[CONTRADICTED] }, { correct: 1, total: 2 });
  assert.deepEqual({ ...score.byVerdict[UNVERIFIED] }, { correct: 1, total: 1 });
  assert.equal(scoreAnswers([]).total, 0);
});

test("challenge: URL params round-trip and invalid pieces fall back safely", () => {
  const parsed = parseChallengeParams("?mode=full&seed=alpha-1", "#case=F03");
  assert.equal(parsed.mode, "full");
  assert.equal(parsed.seed, "alpha-1");
  assert.equal(parsed.caseId, "F03");

  const roundTripped = parseChallengeParams(formatChallengeParams({ seed: "beta", mode: "full" }), "");
  assert.equal(roundTripped.mode, "full");
  assert.equal(roundTripped.seed, "beta");
  assert.equal(roundTripped.caseId, null);

  assert.equal(parseChallengeParams("?mode=bogus", "").mode, "quick");
  assert.equal(parseChallengeParams("?seed=%20%20", "").seed, null);
  assert.equal(parseChallengeParams("", "#case=../../etc").caseId, null);
  assert.equal(parseChallengeParams("", "#case=F03").caseId, "F03");
  assert.equal(parseChallengeParams(`?seed=${"x".repeat(200)}`, "").seed.length, 64);
});

test("challenge: page wiring matches the controller contract and the privacy claims", () => {
  const root = resolve("site/challenge");
  const html = readFileSync(join(root, "index.html"), "utf8");
  const controller = readFileSync(join(root, "challenge.js"), "utf8");
  const core = readFileSync(join(root, "challenge-core.js"), "utf8");

  // Every element id the controller looks up must exist in the page.
  const wantedIds = [...controller.matchAll(/\$\("([A-Za-z0-9]+)"\)/g)].map((m) => m[1]);
  assert.ok(wantedIds.length >= 15, "controller should address the full panel set");
  for (const id of new Set(wantedIds)) {
    assert.ok(html.includes(`id="${id}"`), `index.html is missing #${id} used by challenge.js`);
  }

  // The three verdict buttons carry exactly the engine's verdict tokens.
  const buttonVerdicts = [...html.matchAll(/data-verdict="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(new Set(buttonVerdicts), new Set([VERIFIED, CONTRADICTED, UNVERIFIED]));

  // Page loads the shared design system and the module controller, and
  // carries social-preview metadata for sharing.
  assert.match(html, /href="\.\.\/style\.css"/);
  assert.match(html, /src="\.\/challenge\.js"/);
  assert.match(html, /property="og:image"/);
  assert.match(html, /name="description"/);

  // Verdicts come from the engine path, never from stored answers.
  assert.match(controller, /runChallengeCase\(/);
  assert.match(controller, /buildDeck\(/);
  // Same-document hash edits (#case=…) reboot into the linked scenario.
  assert.match(controller, /addEventListener\("hashchange", bootFromUrl\)/);
  assert.doesNotMatch(controller, /expectedVerdict/);

  // Privacy claims are structural: no storage, no network anywhere in the
  // challenge experience.
  for (const [name, source] of [["challenge.js", controller], ["challenge-core.js", core]]) {
    assert.doesNotMatch(source, /localStorage|sessionStorage/, `${name} must not persist player data`);
    assert.doesNotMatch(source, /\bfetch\(/, `${name} must not call the network`);
  }
});
