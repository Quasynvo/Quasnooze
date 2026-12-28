import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  classifyLocaleIntent,
  evaluateLocaleFixtures,
  getVoiceLocaleHint,
  parseLocaleTimeToken,
} from "../src/i18n/locale-pack.js";

test("#366: locale time tokens, negation guards, voice hints and frozen per-locale eval stay honest and separated", () => {
  assert.equal(parseLocaleTimeToken("कल", "hi-IN").canonical, "tomorrow");
  assert.equal(parseLocaleTimeToken("காலை", "ta-IN").canonical, "morning");
  assert.equal(parseLocaleTimeToken("today", "en-IN").canonical, "today");
  assert.equal(parseLocaleTimeToken("xyzzy", "hi-IN"), null);

  assert.equal(getVoiceLocaleHint("ta-IN").supported, true);
  assert.equal(getVoiceLocaleHint("ta-IN").hardwareValidated, false);
  assert.equal(getVoiceLocaleHint("xx-ZZ").supported, false);

  assert.equal(classifyLocaleIntent("டைமர் வேண்டாம்", "ta-IN").intent, "NEGATED_ACTION");
  assert.equal(classifyLocaleIntent("टाइमर मत लगाओ", "hi-IN").negated, true);
  assert.equal(classifyLocaleIntent("unknown sentence", "xx-ZZ").fallback, true);
  assert.equal(classifyLocaleIntent("unknown sentence", "xx-ZZ").intent, null);

  const raw = JSON.parse(readFileSync("test-fixtures/i18n-eval-v1.json", "utf8"));
  const report = evaluateLocaleFixtures(raw.fixtures);
  assert.equal(report.synthetic, true);
  assert.equal(report.hardwareValidated, false);
  assert.equal(report.blendedIntoEnglishHeadline, false);

  for (const loc of ["en", "en-IN", "hi-IN", "ta-IN"]) {
    assert.equal(report.locales[loc].accuracy, 1, `expected 100% on synthetic ${loc}`);
    assert.equal(report.locales[loc].negationBlockRate, 1, `expected 100% negation block on ${loc}`);
    assert.equal(report.locales[loc].falseActions, 0, `expected 0 false actions on ${loc}`);
  }
});
