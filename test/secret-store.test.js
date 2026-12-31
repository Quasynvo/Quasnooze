import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  SECRET_NAMES, secretStoreEnabled, resolveSecret, getStoredSecret,
  setStoredSecret, readDotEnvValue, secretStoreStatus,
} from "../src/secret-store.js";

test("secretStoreEnabled parses the opt-in", () => {
  assert.equal(secretStoreEnabled({ QUASNOOZE_SECRET_STORE: "on" }), true);
  assert.equal(secretStoreEnabled({ QUASNOOZE_SECRET_STORE: "1" }), true);
  assert.equal(secretStoreEnabled({ QUASNOOZE_SECRET_STORE: "off" }), false);
  assert.equal(secretStoreEnabled({}), false);
});

test("resolveSecret: process env always wins, even with the store on", () => {
  const r = resolveSecret("OPENAI_API_KEY", {
    env: { QUASNOOZE_SECRET_STORE: "on", OPENAI_API_KEY: "from-env" },
    dataDir: "/tmp/qn-nope", fileValue: "from-file",
  });
  assert.deepEqual(r, { value: "from-env", source: "env" });
});

test("resolveSecret: store off falls back to the .env value", () => {
  const r = resolveSecret("OPENAI_API_KEY", {
    env: {}, dataDir: "/tmp/qn-nope", fileValue: "from-file",
  });
  assert.deepEqual(r, { value: "from-file", source: "dotenv" });
});

test("resolveSecret: nothing anywhere resolves to none", () => {
  const r = resolveSecret("OPENAI_API_KEY", { env: {}, dataDir: null, fileValue: "" });
  assert.deepEqual(r, { value: "", source: "none" });
});

test("unknown secret names are refused by the store", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-secrets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(getStoredSecret("NOT_A_SECRET", { dataDir: dir }), null);
  assert.equal(setStoredSecret("NOT_A_SECRET", "x", { dataDir: dir }), null);
  assert.equal(getStoredSecret("OPENAI_API_KEY", { dataDir: dir }) === null || typeof getStoredSecret("OPENAI_API_KEY", { dataDir: dir }) === "string", true);
});

test("readDotEnvValue reads one name and ignores the rest", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-secrets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envPath = join(dir, ".env");
  writeFileSync(envPath, "OPENAI_API_KEY=sk-test-123\nOTHER=1\nTELEGRAM_TOKEN=tok\n");
  assert.equal(readDotEnvValue(envPath, "OPENAI_API_KEY"), "sk-test-123");
  assert.equal(readDotEnvValue(envPath, "TELEGRAM_TOKEN"), "tok");
  assert.equal(readDotEnvValue(envPath, "MISSING"), "");
  assert.equal(readDotEnvValue(join(dir, "nope"), "OPENAI_API_KEY"), "");
});

test("status names postures without ever printing a value", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-secrets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envPath = join(dir, ".env");
  writeFileSync(envPath, "OPENAI_API_KEY=sk-do-not-print-me\n");
  const status = secretStoreStatus({ env: {}, dataDir: dir, envPath });
  const row = status.rows.find((r) => r.name === "OPENAI_API_KEY");
  assert.equal(row.posture, "dotenv");
  assert.equal(JSON.stringify(status).includes("sk-do-not-print-me"), false);
  assert.ok(SECRET_NAMES.includes("OPENAI_API_KEY"));
});

// #535 panel half: the persistent localStorage write of pinch.key must be
// gone from the shipped panel, replaced by tab-scoped sessionStorage.
test("the panel no longer persists pinch.key to localStorage", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.equal(html.includes('localStorage.setItem("pinch.key"'), false);
  assert.equal(html.includes("sessionStorage.setItem(\"pinch.key\""), true);
  assert.match(html, /removeItem\("pinch\.key"\)/);
});
