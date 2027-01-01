import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

import { checkLocaleCoverage } from "../scripts/check-locale-coverage.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Load the browser pack in Node by evaluating it with a minimal DOM stub.
function loadPack({ cached = null } = {}) {
  const src = readFileSync(new URL("../public/ui-i18n.js", import.meta.url), "utf8");
  const storage = new Map();
  if (cached) storage.set("quasnooze.ui-lang", cached);
  const elementsById = new Map();
  const i18nNodes = [];
  const attrNodes = [];
  const fakeDoc = {
    readyState: "complete",
    documentElement: { lang: "en" },
    title: "",
    getElementById: (id) => elementsById.get(id) || null,
    querySelectorAll: (sel) => (sel === "[data-i18n]" ? i18nNodes : sel === "[data-i18n-attr]" ? attrNodes : []),
    addEventListener: () => {},
  };
  const fakeStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  };
  const g = { document: fakeDoc, localStorage: fakeStorage, console, Intl };
  const fn = new Function(
    "document", "localStorage", "console", "globalThis",
    `${src}; return globalThis.QuasnoozeUiI18n;`,
  );
  return {
    ui: fn(fakeDoc, fakeStorage, console, g),
    storage,
    fakeDoc,
    elementsById,
    i18nNodes,
    attrNodes,
  };
}

test("packs ship English source plus Hindi and Tamil, all with real translations", () => {
  const { ui } = loadPack();
  assert.deepEqual([...ui.SUPPORTED].sort(), ["en", "hi-IN", "ta-IN"]);
  assert.deepEqual([...ui.REVIEW_PENDING_LOCALES], ["hi-IN", "ta-IN"]);
  assert.equal(ui.LANG_KEY, "quasnooze.ui-lang");
  for (const lang of ["hi-IN", "ta-IN"]) {
    assert.notEqual(ui.t("newChat", lang), ui.t("newChat", "en"));
    assert.notEqual(ui.t("input.placeholder", lang), ui.t("input.placeholder", "en"));
  }
});

test("unknown keys fall back to English, never blank", () => {
  const { ui } = loadPack();
  assert.equal(ui.t("live.connecting", "fr"), "connecting…");
  assert.equal(ui.t("newChat", "xx-YY"), ui.t("newChat", "en"));
});

test("resolve falls back by base language then to English", () => {
  const { ui } = loadPack();
  assert.equal(ui.resolve("ta-IN"), "ta-IN");
  assert.equal(ui.resolve("hi"), "hi-IN");
  assert.equal(ui.resolve("de-DE"), "en");
  assert.equal(ui.resolve(""), "en");
});

test("the pack agrees with the server-side speech locales", async () => {
  const { SUPPORTED_LOCALES } = await import("../src/i18n/locale-pack.js");
  const { ui } = loadPack();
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
  const { ui } = loadPack();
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

test("#540: interpolation, Intl.PluralRules, fallback, and onChange listeners work across en, hi-IN, ta-IN", () => {
  const { ui, storage } = loadPack({ cached: "ta" });
  assert.equal(ui.current(), "ta-IN");

  // Interpolation (both upstream t(key, lang, params) and extended t(key, params, fallback, lang))
  assert.equal(ui.t("brand.ownerSubtitle", "en", { owner: "Asha" }), "Asha's assistant");
  assert.equal(ui.t("brand.ownerSubtitle", { owner: "Asha" }, null, "hi-IN"), "Asha का सहायक");
  assert.equal(ui.t("brand.ownerSubtitle", { owner: "Asha" }, null, "ta-IN"), "Asha உதவியாளர்");
  assert.equal(ui.t("brand.ownerSubtitle", {}, null, "en"), "{owner}'s assistant");
  assert.equal(ui.t("does.not.exist", { name: "x" }, "Fallback {name}"), "Fallback x");

  // Intl.PluralRules
  assert.equal(ui.t("time.hours", { count: 1 }, null, "en"), "1 hour");
  assert.equal(ui.t("time.hours", { count: 3 }, null, "en"), "3 hours");
  assert.equal(ui.t("time.hours", { count: 1 }, null, "hi-IN"), "1 घंटा");
  assert.equal(ui.t("time.hours", { count: 3 }, null, "hi-IN"), "3 घंटे");
  assert.equal(ui.t("time.hours", { count: 1 }, null, "ta-IN"), "1 மணிநேரம்");
  assert.equal(ui.t("time.hours", { count: 3 }, null, "ta-IN"), "3 மணிநேரங்கள்");
  assert.equal(ui.t("attach.imageCount", { count: 1 }, null, "en"), "1 image");
  assert.equal(ui.t("attach.imageCount", { count: 2 }, null, "en"), "2 images");

  // Persistence + listeners
  const seen = [];
  const off = ui.onChange((code) => seen.push(code));
  ui.apply("hi-IN");
  off();
  ui.apply("en");
  assert.deepEqual(seen, ["hi-IN"]);
  assert.equal(storage.get("quasnooze.ui-lang"), "en");
});

test("#540: locale formatting helpers format numbers, currency, and dates per locale", () => {
  const { ui } = loadPack();
  assert.equal(ui.formatNumber(123456, {}, "en"), "123,456");
  assert.equal(ui.formatNumber(123456, {}, "hi-IN"), "1,23,456");
  assert.match(ui.formatCurrency(4.5, "USD", {}, "en"), /4\.50/);

  const sampleDate = new Date("2026-06-15T10:30:00Z");
  const enDate = ui.formatDateTime(sampleDate, { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }, "en");
  const taDate = ui.formatDateTime(sampleDate, { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }, "ta-IN");
  assert.ok(enDate.includes("2026"));
  assert.ok(taDate.includes("2026"));
  assert.notEqual(enDate, taDate);
});

test("#540: apply updates textContent, attributes, document.lang, document.title, and #uiLang picker", () => {
  const { ui, fakeDoc, elementsById, i18nNodes, attrNodes } = loadPack();
  const titleNode = {
    textContent: "",
    getAttribute: (k) => (k === "data-i18n" ? "status.facts" : k === "data-i18n-params" ? '{"count":4}' : null),
  };
  const btnNode = {
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute: (k) => (k === "data-i18n-attr" ? "aria-label:send.aria;title:send.title" : null),
  };
  const picker = { value: "en" };
  i18nNodes.push(titleNode);
  attrNodes.push(btnNode);
  elementsById.set("uiLang", picker);

  ui.apply("hi-IN", { doc: fakeDoc });
  assert.equal(fakeDoc.documentElement.lang, "hi-IN");
  assert.equal(fakeDoc.title, "Quasnooze — आपका स्थानीय-प्रथम निजी AI सहायक");
  assert.equal(titleNode.textContent, "4 तथ्य");
  assert.equal(btnNode.attrs["aria-label"], "संदेश भेजें");
  assert.equal(btnNode.attrs.title, "भेजें");
  assert.equal(picker.value, "hi-IN");
});

test("#540: scripts/check-locale-coverage.js passes on repo and flags unkeyed chrome + missing keys", () => {
  const live = checkLocaleCoverage({ rootDir: REPO_ROOT });
  assert.equal(live.ok, true, `Expected clean locale coverage, got:\n${live.errors.join("\n")}`);
  assert.ok(live.summary.en.total >= 300);
  assert.equal(live.summary["hi-IN"].missing.length, 0);
  assert.equal(live.summary["ta-IN"].missing.length, 0);

  const tmp = mkdtempSync(join(tmpdir(), "qz-i18n-cov-"));
  try {
    mkdirSync(join(tmp, "public"), { recursive: true });
    writeFileSync(
      join(tmp, "public", "ui-i18n.js"),
      `globalThis.QuasnoozeUiI18n = {
        SUPPORTED: ["en", "hi-IN", "ta-IN"],
        REVIEW_PENDING_LOCALES: ["hi-IN", "ta-IN"],
        PACKS: {
          en: { label: "English", strings: { "a.ok": "Hello {name}", "a.onlyEn": "Only English" } },
          "hi-IN": { label: "हिन्दी", strings: { "a.ok": "नमस्ते" } },
          "ta-IN": { label: "தமிழ்", strings: { "a.ok": "வணக்கம் {name}", "a.onlyEn": "ஆங்கிலம்" } },
        },
      };`,
    );
    writeFileSync(
      join(tmp, "public", "index.html"),
      `<!doctype html><html><body>
        <div>Unkeyed prose</div>
        <button aria-label="Unkeyed button" data-i18n="a.ok">ok</button>
        <script type="module">
          toast("Unkeyed toast");
          toast(\`Unkeyed template \${foo}\`);
          t("missing.key");
        </script>
      </body></html>`,
    );
    const bad = checkLocaleCoverage({ rootDir: tmp });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('missing key "a.onlyEn"')));
    assert.ok(bad.errors.some((e) => e.includes("placeholder mismatch")));
    assert.ok(bad.errors.some((e) => e.includes("Unkeyed prose")));
    assert.ok(bad.errors.some((e) => e.includes('unkeyed attribute aria-label="Unkeyed button"')));
    assert.ok(bad.errors.some((e) => e.includes("toast(...)")));
    assert.ok(bad.errors.some((e) => e.includes("Unkeyed template")));
    assert.ok(bad.errors.some((e) => e.includes('unknown i18n key "missing.key"')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("#540: /api/settings persists uiLocale per dataDir, validates input, and enforces auth", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "qz-i18n-data-"));
  const authKey = "test-i18n-secret-key";
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { createQuasnoozeServer } from "./src/server.js";
       const srv = createQuasnoozeServer();
       srv.listen(0, "127.0.0.1", () => {
         console.log("PORT=" + srv.address().port);
       });`,
    ],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PINCH_DATA: dataDir,
        PINCH_HOST: "127.0.0.1",
        PINCH_KEY: authKey,
        QUASNOOZE_KEY: authKey,
        LLM_PROVIDER: "mock",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  try {
    const port = await new Promise((resolvePort, reject) => {
      let buf = "";
      let errBuf = "";
      const timer = setTimeout(() => reject(new Error(`Server boot timed out: ${errBuf}`)), 8000);
      child.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const m = /PORT=(\d+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolvePort(Number(m[1]));
        }
      });
      child.stderr.on("data", (chunk) => { errBuf += chunk.toString(); });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code}): ${errBuf}`));
      });
    });

    const base = `http://127.0.0.1:${port}`;
    const authHeaders = { "content-type": "application/json", "x-quasnooze-key": authKey };

    const unauth = await fetch(`${base}/api/settings`);
    assert.equal(unauth.status, 401);

    const initial = await fetch(`${base}/api/settings`, { headers: authHeaders });
    assert.equal(initial.status, 200);
    const initialData = await initial.json();
    assert.equal(initialData.uiLocale, "en");
    assert.deepEqual(initialData.supportedLocales, ["en", "hi-IN", "ta-IN"]);

    const badRes = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ uiLocale: "fr-FR" }),
    });
    assert.equal(badRes.status, 400);

    const saveRes = await fetch(`${base}/api/settings`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ uiLocale: "ta-IN" }),
    });
    assert.equal(saveRes.status, 200);
    assert.equal((await saveRes.json()).uiLocale, "ta-IN");

    const onDisk = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8"));
    assert.equal(onDisk.uiLocale, "ta-IN");

    const after = await fetch(`${base}/api/settings`, { headers: authHeaders });
    assert.equal(after.status, 200);
    assert.equal((await after.json()).uiLocale, "ta-IN");

    const delRes = await fetch(`${base}/api/settings`, { method: "DELETE", headers: authHeaders });
    assert.equal(delRes.status, 405);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
    rmSync(dataDir, { recursive: true, force: true });
  }
});
