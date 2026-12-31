import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";

// Load the browser pack in Node by evaluating it with a minimal DOM stub.
function loadPack() {
  const src = readFileSync(new URL("../public/ui-i18n.js", import.meta.url), "utf8");
  const fakeDoc = {
    readyState: "complete",
    documentElement: {},
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const fakeStorage = { getItem: () => null, setItem: () => {} };
  const g = { document: fakeDoc, localStorage: fakeStorage, console };
  const fn = new Function("document", "localStorage", "console", "globalThis", `${src}; return globalThis.QuasnoozeUiI18n;`);
  return fn(fakeDoc, fakeStorage, console, g);
}

test("packs ship English source plus Hindi and Tamil, all with real translations", () => {
  const ui = loadPack();
  assert.deepEqual([...ui.SUPPORTED].sort(), ["en", "hi-IN", "ta-IN"]);
  for (const lang of ["hi-IN", "ta-IN"]) {
    assert.notEqual(ui.t("newChat", lang), ui.t("newChat", "en"));
    assert.notEqual(ui.t("input.placeholder", lang), ui.t("input.placeholder", "en"));
  }
});

test("unknown keys fall back to English, never blank", () => {
  const ui = loadPack();
  assert.equal(ui.t("live.connecting", "fr"), "connecting…");
  assert.equal(ui.t("newChat", "xx-YY"), ui.t("newChat", "en"));
});

test("resolve falls back by base language then to English", () => {
  const ui = loadPack();
  assert.equal(ui.resolve("ta-IN"), "ta-IN");
  assert.equal(ui.resolve("hi"), "hi-IN");
  assert.equal(ui.resolve("de-DE"), "en");
  assert.equal(ui.resolve(""), "en");
});

test("the pack agrees with the server-side speech locales", async () => {
  const { SUPPORTED_LOCALES } = await import("../src/i18n/locale-pack.js");
  const ui = loadPack();
  for (const lang of ui.SUPPORTED) {
    assert.ok(SUPPORTED_LOCALES.includes(lang), `${lang} is a known speech locale`);
  }
});

test("the panel wires the pack: attributes, select, script tag", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(existsSync(new URL("../public/ui-i18n.js", import.meta.url)));
  assert.match(html, /<script src="\/ui-i18n\.js"><\/script>/);
  assert.match(html, /id="uiLang"/);
  assert.match(html, /data-i18n="newChat"/);
  assert.match(html, /data-i18n-attr="[^"]*input\.placeholder/);
  // English remains the static source of truth in the markup.
  assert.match(html, /＋ New chat/);
  assert.match(html, /or hold the mic and just talk/);
});

// Every data-i18n key used in markup must exist in the English pack.
test("every markup key exists in the English pack", () => {
  const ui = loadPack();
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const keys = new Set();
  for (const m of html.matchAll(/data-i18n="([^"]+)"/g)) keys.add(m[1]);
  for (const m of html.matchAll(/data-i18n-attr="([^"]+)"/g)) {
    for (const pair of m[1].split(";")) {
      const [, key] = pair.split(":").map((s) => s.trim());
      if (key) keys.add(key);
    }
  }
  assert.ok(keys.size >= 8, `panel uses at least 8 i18n keys (found ${keys.size})`);
  for (const key of keys) assert.ok(ui.t(key, "en") !== key, `key ${key} translated`);
});
