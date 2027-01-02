/**
 * Phase 2 & 3 tests:
 *   - #353: honest Ollama model download-size estimate for recommended vs custom tags
 *   - #339: portable zero-dependency read-back verification SDK core (src/verify-core.js)
 *   - #342: interactive browser Verification Playground (/verify.html + site/verify/index.html)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { formatModelDownloadEstimate, recommendOllamaModel } from "../src/model-choice.js";
import {
  VERIFIED,
  CONTRADICTED,
  UNVERIFIED,
  EXECUTION_STATUS,
  VERIFICATION_CASES,
  resolveExecutionStatus,
  verifyWithAdapter,
  runVerificationSuite,
} from "../src/verify-core.js";

test("#353: formatModelDownloadEstimate only prints GB for the matching recommended model", () => {
  const rec = recommendOllamaModel({ totalMemBytes: 8 * 1024 ** 3 });
  assert.equal(formatModelDownloadEstimate(rec.model, rec), `~${rec.approxDownloadGb} GB`);
  assert.equal(formatModelDownloadEstimate(rec.model.toUpperCase(), rec), `~${rec.approxDownloadGb} GB`);

  // Custom or unrelated tags MUST report unknown instead of misleading users on metered connections.
  assert.equal(formatModelDownloadEstimate("llama3.2:70b", rec), "size unknown");
  assert.equal(formatModelDownloadEstimate("mistral:latest", rec), "size unknown");
  assert.equal(formatModelDownloadEstimate("", rec), "size unknown");
  assert.equal(formatModelDownloadEstimate(rec.model, null), "size unknown");
});

test("#339: src/verify-core.js has zero host imports, never mutates input, and fails closed", async () => {
  const src = readFileSync("src/verify-core.js", "utf8");
  assert.doesNotMatch(src, /from\s+["']node:/);
  assert.doesNotMatch(src, /\brequire\(/);
  assert.doesNotMatch(src, /\bfetch\(/);

  const inputArgs = { path: "notes.md", content: "hello" };
  const inputClaim = { ok: true, output: "done" };
  const argsSnap = JSON.stringify(inputArgs);
  const claimSnap = JSON.stringify(inputClaim);

  const missing = await verifyWithAdapter({ action: "shell", args: inputArgs, claimed: inputClaim, adapter: null });
  assert.equal(missing.status, UNVERIFIED);
  assert.equal(missing.executionStatus, EXECUTION_STATUS.UNVERIFIED);
  assert.deepEqual(missing.flags, ["NO_ADAPTER"]);

  const throwing = await verifyWithAdapter({
    action: "write_file",
    args: inputArgs,
    claimed: inputClaim,
    adapter: () => { throw new Error("probe offline"); },
  });
  assert.equal(throwing.status, UNVERIFIED);
  assert.deepEqual(throwing.flags, ["ADAPTER_ERROR"]);

  const invalid = await verifyWithAdapter({
    action: "write_file",
    args: inputArgs,
    claimed: inputClaim,
    adapter: () => ({ status: "maybe", detail: "bad status" }),
  });
  assert.equal(invalid.status, UNVERIFIED);
  assert.deepEqual(invalid.flags, ["INVALID_ADAPTER_STATUS"]);

  // Never mutate caller input
  assert.equal(JSON.stringify(inputArgs), argsSnap);
  assert.equal(JSON.stringify(inputClaim), claimSnap);
  assert.equal(resolveExecutionStatus({ ok: true, verification: CONTRADICTED }), EXECUTION_STATUS.FAILED);
  assert.equal(resolveExecutionStatus({ ok: true, verification: VERIFIED }), EXECUTION_STATUS.VERIFIED);
});

test("#339 & #342: all 20 verification faults + 4 clean baselines pass live and playground matches core", async () => {
  const summary = await runVerificationSuite(VERIFICATION_CASES);
  assert.equal(summary.faultTotal, 20);
  assert.equal(summary.faultsCaught, 20);
  assert.equal(summary.silentWrongSuccesses, 0);
  assert.equal(summary.cleanTotal, 4);
  assert.equal(summary.cleanVerified, 4);
  assert.equal(summary.allMatchedExpected, true);

  // Browser SDK copy must match src/verify-core.js byte-for-byte (single source of truth).
  assert.equal(
    readFileSync("public/verify-core.js", "utf8"),
    readFileSync("src/verify-core.js", "utf8"),
    "public/verify-core.js drifted from src/verify-core.js",
  );

  // Playground HTML/JS: accessible, reduced-motion, zero innerHTML, zero network calls.
  const html = readFileSync("public/verify.html", "utf8");
  const js = readFileSync("public/verify.js", "utf8");
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(js, /\.innerHTML\s*=/);
  assert.doesNotMatch(js, /\bfetch\(/);
  assert.match(js, /runVerificationSuite/);

  // The published verification playground ships the real SDK core byte-for-byte.
  assert.equal(existsSync("site/verify/index.html"), true);
  assert.equal(existsSync("site/verify/verify.js"), true);
  assert.equal(
    readFileSync("site/verify/verify-core.js", "utf8"),
    readFileSync("src/verify-core.js", "utf8"),
    "site/verify/verify-core.js drifted from src/verify-core.js",
  );
});
