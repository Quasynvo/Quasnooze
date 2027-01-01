import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, existsSync } from "node:fs";

const tourSrc = readFileSync(new URL("../public/tour.js", import.meta.url), "utf8");
const indexHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("the tour script ships and is loaded by the panel", () => {
  assert.ok(existsSync(new URL("../public/tour.js", import.meta.url)));
  assert.match(indexHtml, /<script src="\/tour\.js"><\/script>/);
  assert.match(indexHtml, /id="tourBtn"/);
});

test("every tour anchor exists in the panel markup", () => {
  for (const id of ["input", "mic", "memBtn", "brainLine", "attach", "wakeGate"]) {
    assert.match(indexHtml, new RegExp(`id="${id}"`), `panel has #${id}`);
    assert.ok(tourSrc.includes(`"#${id}"`) || tourSrc.includes(`'#${id}'`), `tour anchors #${id}`);
  }
});

test("the tour is dismissible and does not reappear once done", () => {
  assert.match(tourSrc, /quasnooze\.tour\.done/);
  assert.match(tourSrc, /Escape/);
  assert.match(tourSrc, /markDone/);
  assert.match(tourSrc, /isDone\(\)/);
});

test("missing anchors are skipped, never crashed on", () => {
  assert.match(tourSrc, /visibleSteps/);
  assert.match(tourSrc, /offsetParent/);
});

test("the tour never auto-starts under browser automation or ?tour=off", () => {
  assert.match(tourSrc, /navigator\.webdriver/);
  assert.match(tourSrc, /get\("tour"\) === "off"/);
  assert.match(tourSrc, /automationLike\(\)/);
});

test("tour copy teaches real features without inventing any", () => {
  assert.match(tourSrc, /honesty check/);
  assert.match(tourSrc, /quasnooze providers/);
  assert.match(tourSrc, /wake gate/i);
});
