import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const html = readFileSync(resolve("public/trust-center.html"), "utf8");
const js = readFileSync(resolve("public/trust-center.js"), "utf8");

test("trust-center.html includes Capability Center cards container and raw evidence details", () => {
  assert.match(html, /id="capsCards"/);
  assert.match(html, /<details[^>]*class="details-raw"[^>]*>[\s\S]*id="capsOut"/);
});

test("trust-center.js renders capability cards via textContent without innerHTML and respects preview mode", () => {
  const fnMatch = js.match(/function renderCapabilityCards[\s\S]*?\n\}/);
  assert.ok(fnMatch, "renderCapabilityCards should exist");
  assert.doesNotMatch(fnMatch[0], /innerHTML/);
  assert.match(fnMatch[0], /textContent/);
  assert.match(js, /data-preview|dataset\?\.preview === "true"/);
  assert.match(js, /get\("demo"\) === "1"/);
});

test("describeCapability maps ready, needs-setup, and unavailable fixtures accurately", () => {
  const descMatch = js.match(/function describeCapability\([\s\S]*?\n\}/);
  assert.ok(descMatch, "describeCapability should exist");

  const describeCapability = new Function(`${descMatch[0]}; return describeCapability;`)();

  const ready = describeCapability({
    id: "verify-sdk",
    status: "implemented",
    issue: "#339",
    module: "sdk/quasnooze-verify/verify-core.js",
  });
  assert.equal(ready.state, "ready");
  assert.equal(ready.label, "Ready");
  assert.equal(ready.badgeClass, "ok");
  assert.equal(ready.action, "Nothing to fix");
  assert.equal(ready.actionHref, null);

  for (const status of [
    "implemented-opt-in",
    "implemented-wrapper",
    "implemented-contract",
    "implemented-synthetic",
  ]) {
    const needsSetup = describeCapability({
      id: `cap-${status}`,
      status,
      issue: "#444",
      module: "src/example.js",
    });
    assert.equal(needsSetup.state, "needs-setup");
    assert.equal(needsSetup.label, "Needs setup");
    assert.equal(needsSetup.badgeClass, "warn");
    assert.equal(needsSetup.action, "Fix this");
    assert.equal(needsSetup.actionHref, "/onboarding.html");
  }

  const voiceNeedsSetup = describeCapability({
    id: "local-voice-stt",
    status: "implemented-wrapper",
    issue: "#444",
    module: "src/voice-stream.js",
  });
  assert.equal(voiceNeedsSetup.action, "Fix this");
  assert.equal(voiceNeedsSetup.actionHref, "/voice-setup.html");

  const unavailable = describeCapability({
    id: "missing-cap",
    status: "unknown-state",
    issue: "#999",
    module: "src/missing.js",
  });
  assert.equal(unavailable.state, "unavailable");
  assert.equal(unavailable.label, "Unavailable");
  assert.equal(unavailable.badgeClass, "bad");
  assert.equal(unavailable.action, "Fix this");
  assert.equal(unavailable.actionHref, "/onboarding.html");
});

test("formatVoiceDiagnosticsReply reports failing voice checks and fix link", () => {
  const serverSrc = readFileSync(resolve("src/server.js"), "utf8");
  const fnMatch = serverSrc.match(/function formatVoiceDiagnosticsReply\([\s\S]*?\n  \}/);
  assert.ok(fnMatch, "formatVoiceDiagnosticsReply should exist in src/server.js");
  assert.match(serverSrc, /VOICE_DIAG_QUERY_RE/);

  const formatVoiceDiagnosticsReply = new Function(`${fnMatch[0]}; return formatVoiceDiagnosticsReply;`)();

  const failing = formatVoiceDiagnosticsReply({
    checks: [
      { id: "mic", label: "Microphone", ok: true },
      { id: "speech-recognizer", label: "Speech recognizer", ok: false, reason: "No compatible recognizer detected" },
    ],
  });
  assert.equal(failing.fixHref, "/voice-setup.html");
  assert.equal(failing.failingChecks.length, 1);
  assert.match(failing.reply, /No compatible recognizer detected/);
  assert.match(failing.reply, /\/voice-setup\.html/);

  const healthy = formatVoiceDiagnosticsReply({
    checks: [{ id: "mic", label: "Microphone", ok: true }],
  });
  assert.equal(healthy.failingChecks.length, 0);
  assert.equal(healthy.fixHref, "/voice-setup.html");
});