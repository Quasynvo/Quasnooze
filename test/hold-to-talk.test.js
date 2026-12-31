import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

import { createHoldToTalk, bindHoldToTalk, HOLD_TO_TALK_DEFAULTS } from "../public/audio-input.js";

function fakeClock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

test("a tap never starts a turn — the click handler keeps owning taps", () => {
  const clock = fakeClock();
  let starts = 0; let stops = 0;
  const g = createHoldToTalk({ onStart: () => { starts += 1; }, onStop: () => { stops += 1; }, now: clock.now });
  g.press();
  clock.advance(100);
  assert.equal(g.poll(), false);
  assert.equal(g.release(), "tap");
  assert.equal(starts, 0);
  assert.equal(stops, 0);
});

test("holding past the threshold starts once and releasing stops once", () => {
  const clock = fakeClock();
  let starts = 0; let stops = 0;
  const g = createHoldToTalk({ onStart: () => { starts += 1; }, onStop: () => { stops += 1; }, now: clock.now });
  g.press();
  clock.advance(HOLD_TO_TALK_DEFAULTS.holdMs + 1);
  assert.equal(g.poll(), true);
  assert.equal(g.poll(), true); // idempotent while held
  assert.equal(starts, 1);
  assert.equal(g.release(), "hold");
  assert.equal(stops, 1);
  assert.equal(g.release(), "none");
});

test("cancel during a hold stops the turn; cancel during a tap does not", () => {
  const clock = fakeClock();
  let stops = 0;
  const g = createHoldToTalk({ onStop: () => { stops += 1; }, now: clock.now });
  g.press();
  clock.advance(500);
  g.poll();
  assert.equal(g.cancel(), "hold");
  assert.equal(stops, 1);
  g.press();
  assert.equal(g.cancel(), "none");
  assert.equal(stops, 1);
});

test("a second press while held is ignored", () => {
  const clock = fakeClock();
  const g = createHoldToTalk({ now: clock.now });
  g.press();
  clock.advance(10);
  assert.equal(g.press(), false);
  assert.equal(g.held, true);
});

test("bindHoldToTalk wires pointer events and cleans up listeners", async () => {
  const listeners = {};
  const el = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: (type) => { delete listeners[type]; },
    setPointerCapture: () => {},
  };
  let starts = 0; let stops = 0;
  const unbind = bindHoldToTalk(el, { onStart: () => { starts += 1; }, onStop: () => { stops += 1; }, holdMs: 1, pollMs: 5 });
  listeners.pointerdown({ pointerId: 1 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(starts, 1);
  listeners.pointerup({});
  assert.equal(stops, 1);
  unbind();
  assert.deepEqual(Object.keys(listeners), []);
});

test("the panel wires hold-to-talk onto the mic button", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /bindHoldToTalk/);
  assert.match(html, /#532 hold-to-talk/);
  // The click-to-toggle path must remain (tap parity).
  assert.match(html, /\$\("mic"\)\.onclick/);
});
