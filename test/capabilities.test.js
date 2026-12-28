import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";

import { capabilitySummary, listCapabilities } from "../src/capabilities.js";
import { classifyLocaleIntent } from "../src/i18n/locale-pack.js";
import { matchIndicFastIntent } from "../src/indic-fast-path.js";

test("capability registry points to real files, stays honest, and supports CLI --json/--help", () => {
  const caps = listCapabilities();
  assert.ok(caps.length >= 20);
  for (const cap of caps) {
    assert.equal(existsSync(cap.module), true, `missing module for ${cap.id}: ${cap.module}`);
    assert.equal(cap.cloudEgress, false, `${cap.id} must default to zero cloud egress`);
    assert.equal(cap.hardwareValidated, false, `${cap.id} must not claim unverified hardware validation`);
  }

  const summary = capabilitySummary();
  assert.equal(summary.productionReady, false);
  assert.equal(summary.maturity, "ENGINEERING_PREVIEW");
  assert.equal(summary.defaultCloudEgressCount, 0);

  const help = execFileSync(process.execPath, ["scripts/capabilities.js", "--help"], { encoding: "utf8" });
  assert.match(help, /capabilities\.js/);

  const jsonOut = JSON.parse(execFileSync(process.execPath, ["scripts/capabilities.js", "--json"], { encoding: "utf8" }));
  assert.equal(jsonOut.summary.total, caps.length);
});

test("i18n locale-pack (#366) and Indic fast-path (PR #379) coexist and both reject negated Tamil/Hindi commands", () => {
  assert.equal(classifyLocaleIntent("டைமர் வேண்டாம்", "ta-IN").negated, true);
  assert.equal(classifyLocaleIntent("टाइमर मत लगाओ", "hi-IN").negated, true);

  // Indic fast-path must never return an active timer/alarm intent on negated utterances.
  assert.equal(matchIndicFastIntent("டைமர் வேண்டாம்"), null);
  assert.equal(matchIndicFastIntent("टाइमर मत लगाओ"), null);
});
