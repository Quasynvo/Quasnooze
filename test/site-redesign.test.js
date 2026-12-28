/**
 * site-redesign.test.js — verifies the Quasnooze Living Intelligence website:
 *   1. All pages exist, carry metadata, zero external CDN scripts/fonts, zero innerHTML.
 *   2. Every internal relative link and asset resolves on disk (zero 404s on GitHub Pages).
 *   3. All 8 Interactive Verification Playground scenarios execute real verify-core.js logic.
 *   4. Hardware advisor thresholds stay synchronized with src/model-choice.js.
 *   5. site/data/site-data.json is fresh and matches real repo artifacts.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PLAYGROUND_SCENARIOS,
  VERIFIED,
  CONTRADICTED,
  UNVERIFIED,
} from "../site/playground-scenarios.js";
import { computeHardwareRecommendation } from "../site/hardware-advisor.js";
import { recommendOllamaModel } from "../src/model-choice.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const site = join(root, "site");

const PAGES = [
  "index.html",
  "compare/index.html",
  "use-cases/index.html",
  "developers/index.html",
  "trust/index.html",
  "roadmap/index.html",
];

const JS_FILES = [
  "app.js",
  "site-nav.js",
  "subpage.js",
  "playground-scenarios.js",
  "hardware-advisor.js",
];

test("all redesigned website pages have metadata, skip links, and zero external CDN assets", () => {
  for (const rel of PAGES) {
    const html = readFileSync(join(site, rel), "utf8");
    assert.match(html, /<title>[^<]+<\/title>/, `${rel}: missing title`);
    assert.match(html, /name="description"/, `${rel}: missing description`);
    assert.match(html, /class="skip-link"/, `${rel}: missing skip link`);
    assert.doesNotMatch(html, /<script[^>]+src="https?:/i, `${rel}: external script forbidden`);
    assert.doesNotMatch(html, /<link[^>]+href="https?:\/\/fonts\./i, `${rel}: external font CDN forbidden`);
    assert.doesNotMatch(html, /innerHTML/i, `${rel}: innerHTML forbidden`);
  }
});

test("website JS modules never use innerHTML or external fetch trackers", () => {
  for (const rel of JS_FILES) {
    const src = readFileSync(join(site, rel), "utf8");
    assert.doesNotMatch(src, /innerHTML/i, `${rel}: innerHTML forbidden`);
    assert.doesNotMatch(src, /outerHTML/i, `${rel}: outerHTML forbidden`);
    assert.doesNotMatch(src, /fetch\(["']https?:/i, `${rel}: runtime third-party fetch forbidden`);
  }
});

test("every internal relative link and asset across all redesigned pages resolves", () => {
  for (const rel of PAGES) {
    const pageDir = dirname(join(site, rel));
    const html = readFileSync(join(site, rel), "utf8");
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((r) => !/^(https?:|mailto:|data:|#)/.test(r));

    for (const raw of refs) {
      const clean = raw.split("#")[0].split("?")[0];
      if (!clean) continue;
      const target = resolve(pageDir, clean);
      const exists = existsSync(target) || (clean.endsWith("/") && existsSync(join(target, "index.html")));
      assert.ok(exists, `${rel} references missing target "${raw}" (resolved: ${target})`);
    }
  }
});

test("all 8 Verification Playground scenarios run real verify-core.js and return honest verdicts", async () => {
  assert.equal(PLAYGROUND_SCENARIOS.length, 8);
  const expected = new Map([
    ["write-ok", VERIFIED],
    ["write-mismatch", CONTRADICTED],
    ["write-missing", CONTRADICTED],
    ["reminder-missing", CONTRADICTED],
    ["reminder-dup", CONTRADICTED],
    ["perm-denied", UNVERIFIED],
    ["incomplete-evidence", UNVERIFIED],
    ["interrupted", UNVERIFIED],
  ]);

  for (const scenario of PLAYGROUND_SCENARIOS) {
    const res = await scenario.run();
    assert.equal(res.status, expected.get(scenario.id), `scenario ${scenario.id} returned wrong verdict`);
    assert.ok(typeof res.detail === "string" && res.detail.length > 0, `${scenario.id}: missing detail`);
    assert.ok(res.executionStatus, `${scenario.id}: missing executionStatus`);
  }
});

test("browser hardware advisor matches src/model-choice.js thresholds exactly", () => {
  const cases = [
    { ramGb: 4, freeDiskGb: 20 },
    { ramGb: 8, freeDiskGb: 3 },
    { ramGb: 8, freeDiskGb: 25 },
    { ramGb: 16, freeDiskGb: 40 },
    { ramGb: 16, freeDiskGb: 5 },
  ];
  for (const c of cases) {
    const ui = computeHardwareRecommendation(c);
    const core = recommendOllamaModel({
      totalMemBytes: c.ramGb * 1024 ** 3,
      freeDiskBytes: c.freeDiskGb * 1024 ** 3,
    });
    assert.equal(ui.model, core.model, `model mismatch at ${c.ramGb} GB RAM`);
    assert.equal(ui.tier, core.tier, `tier mismatch at ${c.ramGb} GB RAM`);
    assert.equal(ui.approxDownloadGb, core.approxDownloadGb, `download size mismatch at ${c.ramGb} GB RAM`);
    assert.equal(Boolean(ui.diskWarning), Boolean(core.diskWarning), `disk warning mismatch at ${c.ramGb} GB RAM / ${c.freeDiskGb} GB disk`);
  }
});

test("site/data/site-data.json is fresh and matches repo artifacts", () => {
  const out = execFileSync(process.execPath, [join(root, "scripts", "build-site-data.js"), "--check"], {
    encoding: "utf8",
  });
  assert.match(out, /site-data: fresh/);
});

test("flagship landing page includes all required redesign sections and sitemap covers subpages", () => {
  const index = readFileSync(join(site, "index.html"), "utf8");
  for (const id of ["verify-playground", "benchmarks", "showcase", "privacy", "setup", "hardware", "community"]) {
    assert.match(index, new RegExp(`id="${id}"`), `missing #${id} section`);
  }
  const sitemap = readFileSync(join(site, "sitemap.xml"), "utf8");
  for (const route of ["compare/", "use-cases/", "developers/", "trust/", "roadmap/", "demo/verify.html"]) {
    assert.ok(sitemap.includes(route), `sitemap missing ${route}`);
  }
});
