import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("calibration waveform loop consults reduced motion before re-arming requestAnimationFrame", () => {
  const src = readFileSync("public/voice-setup.js", "utf8");

  assert.ok(
    /prefers-reduced-motion:\s*reduce/.test(src) && /data-motion/.test(src),
    "voice-setup.js must consult reduced motion from both the OS query and the app's data-motion state",
  );
  assert.ok(
    /if \(reduced\) \{[\s\S]*?return;\s*\}[\s\S]*?rafId = requestAnimationFrame\(tick\)/.test(src),
    "the draw loop must return before rafId = requestAnimationFrame(tick) when reduced motion is on",
  );
  assert.ok(
    /if \(reducedTimerId\) \{ clearTimeout\(reducedTimerId\); reducedTimerId = 0; \}/.test(src),
    "stopMicTest must cancel the reduced-motion timer so the loop stops",
  );
});
