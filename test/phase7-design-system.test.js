import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function hexToLuminance(hex) {
  const clean = hex.replace("#", "");
  const rgb = [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16) / 255);
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = hexToLuminance(hexA);
  const l2 = hexToLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("Phase 7 design system: dark and light themes meet WCAG 2.2 AA (>= 4.5:1) contrast on core text & accents", () => {
  const css = readFileSync("public/design-system.css", "utf8");
  assert.ok(css.includes('html[data-theme="light"]'), "light theme must exist");
  assert.ok(css.includes("prefers-reduced-motion: reduce"), "must respect prefers-reduced-motion");
  assert.ok(css.includes('data-motion="reduced"'), "must support manual Reduce Motion toggle");
  assert.ok(css.includes('data-page-hidden="true"'), "must pause animations when tab is hidden");
  assert.equal(/https?:\/\//i.test(css), false, "design-system.css must contain zero external CDN/font URLs");

  // Dark cosmic pairs
  const darkPairs = [
    ["#f3eae4", "#090d1b", "dark text on bg"],
    ["#f3eae4", "#11192a", "dark text on surface"],
    ["#a7adc4", "#11192a", "dark muted on surface"],
    ["#83f5ed", "#11192a", "dark accent on surface"],
    ["#052029", "#83f5ed", "dark accent ink on accent"],
  ];
  for (const [fg, bg, label] of darkPairs) {
    const cr = contrastRatio(fg, bg);
    assert.ok(cr >= 4.5, `${label} contrast ${cr.toFixed(2)}:1 must be >= 4.5:1`);
  }

  // Light theme pairs
  const lightPairs = [
    ["#0f172a", "#f4f6fa", "light text on bg"],
    ["#0f172a", "#ffffff", "light text on surface"],
    ["#475569", "#ffffff", "light muted on surface"],
    ["#0f626a", "#ffffff", "light accent on surface"],
    ["#ffffff", "#0f626a", "light accent ink on accent"],
    ["#0b4f56", "#e6f4f3", "light active nav ink on active surface"],
    ["#78350f", "#fffbeb", "light warning ink on warning surface"],
    ["#991b1b", "#fef2f2", "light error ink on error surface"],
    ["#065f46", "#ecfdf5", "light ok ink on ok surface"],
  ];
  for (const [fg, bg, label] of lightPairs) {
    const cr = contrastRatio(fg, bg);
    assert.ok(cr >= 4.5, `${label} contrast ${cr.toFixed(2)}:1 must be >= 4.5:1`);
  }

  // Legacy CSS variable remaps required by sub-pages in Light Theme
  for (const v of ["--card:", "--panel2:", "--bg2:", "--dim:", "--faint:", "--teal:", "--gold:", "--ok:", "--warn:", "--bad:"]) {
    assert.ok(css.includes(v), `light theme must remap legacy variable ${v}`);
  }
  assert.ok(css.includes("body.qz-shell-reserve"), "design-system.css must reserve shell bar height for zero CLS");
  assert.ok(css.includes(".qz-voice-empty"), "design-system.css must style voice.html idle empty state");
});

test("Phase 7 shared app shell: zero innerHTML, zero external URLs, valid links & all 10 pages wired", () => {
  const js = readFileSync("public/app-shell.js", "utf8");
  assert.equal(/\.innerHTML\s*=|outerHTML|document\.write/i.test(js), false, "app-shell.js must never use innerHTML/document.write");
  assert.equal(/https?:\/\//i.test(js), false, "app-shell.js must contain zero external URLs");
  assert.ok(js.includes("quasnooze-theme"), "must persist theme locally");
  assert.ok(js.includes("quasnooze-motion"), "must persist motion preference locally");
  assert.ok(js.includes("visibilitychange"), "must pause animations on hidden tab");
  assert.ok(js.includes("aria-current"), "must expose aria-current on active navigation link");
  assert.ok(js.includes('e.key.toLowerCase() === "k"'), "must bind Ctrl+K / Cmd+K quick-jump palette");

  // Every NAV_ITEMS href must resolve to a real HTML file in public/ (strip query/hash deep links)
  const hrefs = [...js.matchAll(/href:\s*"(\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 10, "navigation must cover all core product destinations");
  for (const href of hrefs) {
    const clean = href.replace(/[?#].*$/, "");
    const file = join("public", clean.slice(1));
    assert.equal(existsSync(file), true, `navigation target ${href} must exist at ${file}`);
  }

  // Phase 7.5 skip-link & palette keyboard guarantees
  assert.equal(js.includes("body > *:first-child"), false, "skip-link must never target unrelated first-child element");
  assert.ok(js.includes("ArrowDown") && js.includes("ArrowUp"), "command palette must support arrow-key navigation");
  assert.ok(js.includes('role", "listbox"') && js.includes('role", "option"'), "command palette must expose listbox/option semantics");
  assert.ok(js.includes("paletteLastFocus"), "command palette must restore focus on close");

  // All 10 HTML pages must load design-system.css and have viewport + title; non-visualizer pages need explicit <main id=...>
  const pages = [
    "desktop.html", "index.html", "documents.html", "organize.html", "workflows.html",
    "onboarding.html", "voice-setup.html", "voice.html", "cosmic.html", "visualizer.html",
  ];
  for (const p of pages) {
    const html = readFileSync(join("public", p), "utf8");
    assert.ok(html.includes('href="/design-system.css"'), `${p} must link /design-system.css`);
    assert.ok(/name=["']viewport["']/i.test(html), `${p} must declare responsive viewport`);
    assert.ok(/<title>[^<]+<\/title>/i.test(html), `${p} must declare a meaningful <title>`);
    if (p !== "visualizer.html") {
      assert.ok(html.includes('src="/app-shell.js"'), `${p} must load /app-shell.js`);
      assert.ok(/<main\b[^>]*\bid=["'][^"']+["']/i.test(html), `${p} must declare an explicit id on <main> for skip-link navigation`);
    }
  }

  // Voice Calibration, Voice Chat & Onboarding must lay out shell bar vertically above centered <main>
  for (const vp of ["voice-setup.html", "voice.html", "onboarding.html"]) {
    const html = readFileSync(join("public", vp), "utf8");
    assert.ok(html.includes("flex-direction:column"), `${vp} body must stack shell bar above <main>`);
  }

  // Zero-CLS shell reservation on all 8 sub-pages that mount #qzShellBar
  for (const sp of ["index.html", "voice-setup.html", "voice.html", "cosmic.html", "documents.html", "organize.html", "workflows.html", "onboarding.html"]) {
    const html = readFileSync(join("public", sp), "utf8");
    assert.ok(html.includes("qz-shell-reserve"), `${sp} must carry qz-shell-reserve on <body> to avoid shell-bar CLS`);
  }

  // Voice chat idle empty state & no redundant fixed peach link on index.html
  const voiceHtml = readFileSync("public/voice.html", "utf8");
  assert.ok(voiceHtml.includes('id="voiceEmpty"'), "voice.html must include intentional idle empty state");
  assert.ok(voiceHtml.includes('id="voiceEmptyMic"'), "voice.html idle state must expose primary mic action");
  const indexHtml = readFileSync("public/index.html", "utf8");
  assert.equal(indexHtml.includes("#ffb18c"), false, "index.html must not keep hardcoded low-contrast #ffb18c fixed link");

  // Quality gate enforcement in check-phase75-visual.cjs
  const gate = readFileSync("scripts/check-phase75-visual.cjs", "utf8");
  assert.ok(gate.includes("GITHUB_STEP_SUMMARY"), "visual quality gate must write human-readable job summary");
  assert.ok(gate.includes("process.exitCode = 1"), "visual quality gate must fail CI on confirmed violations");
  assert.ok(gate.includes("dark-contrast.json"), "visual quality gate must audit dark theme contrast as well");

  const desktopHtml = readFileSync("public/desktop.html", "utf8");
  assert.ok(desktopHtml.includes('aria-current="page"'), "desktop.html active nav item must carry aria-current=page");
  assert.ok(desktopHtml.includes('class="qz-skip-link"'), "desktop.html must include a skip-to-content link");
  assert.ok(desktopHtml.includes('id="historyLink"'), "desktop.html must preserve #historyLink for desktop.js");
  assert.ok(desktopHtml.includes('id="reviewHeard"'), "desktop.html must preserve #reviewHeard");
});
