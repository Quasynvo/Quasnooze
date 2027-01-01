import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

import { config } from "../src/config.js";
import { egressInventory, egressReport, hostOf, isLoopbackUrl } from "../src/egress.js";

test("isLoopbackUrl recognises the local forms", () => {
  assert.equal(isLoopbackUrl("http://127.0.0.1:11434"), true);
  assert.equal(isLoopbackUrl("http://localhost:11434"), true);
  assert.equal(isLoopbackUrl("http://[::1]:11434"), true);
  assert.equal(isLoopbackUrl("https://api.openai.com/v1"), false);
  assert.equal(isLoopbackUrl("not a url"), false);
});

test("hostOf extracts the host and never throws on junk", () => {
  assert.equal(hostOf("https://api.openai.com/v1"), "api.openai.com");
  assert.equal(hostOf("nope"), "(invalid URL)");
});

test("the inventory names the default-off update check and dormant presets", () => {
  const rows = egressInventory(config, {});
  const update = rows.find((r) => r.id === "update.registry");
  assert.equal(update.active, false);
  assert.match(update.when, /opt in/);
  const dormant = rows.filter((r) => r.id.startsWith("preset."));
  assert.ok(dormant.length >= 5);
  assert.ok(dormant.every((r) => r.offSwitch && r.offSwitch.includes("LLM_PROVIDER")));
});

test("a cloud preset activates its row and names the off-switch", () => {
  const rows = egressInventory({ llm: { provider: "openai", openaiBaseUrl: "https://api.groq.com/openai/v1", preset: "groq", presetLabel: "Groq" } }, {});
  const brain = rows.find((r) => r.id === "brain.cloud");
  assert.equal(brain.active, true);
  assert.match(brain.destination, /^https?:\/\/api\.groq\.com(?:\/|$)/);
  assert.match(brain.offSwitch, /LLM_PROVIDER=ollama/);
});

test("a CLI preset reports the local subprocess, not a key", () => {
  const rows = egressInventory({ llm: { provider: "cli", cliPreset: { id: "claude-code", binary: "claude" } } }, {});
  const brain = rows.find((r) => r.id === "brain.cli");
  assert.equal(brain.active, true);
  assert.match(brain.what, /no key passes through/);
});

test("channels activate only with their tokens", () => {
  const off = egressInventory({ llm: { provider: "mock" }, telegram: {}, discord: {}, slack: {}, whatsapp: {}, matrix: {} }, {});
  assert.equal(off.find((r) => r.id === "channel.telegram").active, false);
  const on = egressInventory({ llm: { provider: "mock" }, telegram: { token: "x" }, discord: {}, slack: {}, whatsapp: {}, matrix: {} }, {});
  assert.equal(on.find((r) => r.id === "channel.telegram").active, true);
});

// The catalogue must not drift from the code: pin the well-known hosts
// the shipped sources actually dial.
test("the inventory covers the hosts the sources dial", () => {
  const report = egressReport(config, {});
  for (const host of ["api.telegram.org", "gateway.discord.gg", "slack.com", "html.duckduckgo.com", "registry.npmjs.org"]) {
    assert.ok(report.includes(host), `inventory mentions ${host}`);
  }
  const telegramSrc = readFileSync(new URL("../src/channels/telegram.js", import.meta.url), "utf8");
  assert.match(telegramSrc, /(^|[^A-Za-z0-9.-])api\.telegram\.org($|[^A-Za-z0-9.-])/);
});
