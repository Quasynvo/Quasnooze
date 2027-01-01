/**
 * desktop-contract.test.js — JS↔C# companion parity guard (#456).
 *
 * The bug this prevents: DesktopRuntime sent `{op:"speaking"}` for
 * clarification prompts while Companion.cs had no `speaking` handler (and
 * no default case), so the question was silently never spoken while every
 * test stayed green. The contract in src/desktop-contract.js is now the one
 * place naming every op; this suite enforces, in both directions, that
 *   - every op JS sends is named in the contract and handled in Companion.cs
 *     (Receive switch, plus the abort_type typing fast-path),
 *   - every C# case is named in the contract,
 *   - the C#-mirrored op list and version match the JS contract,
 * and that the clarification path is actually wired: JS sends `speaking`
 * for an ambiguous utterance, the companion speaks it via the shared TTS
 * path and resumes follow-up listening, unknown ops are refused loudly,
 * and stop-voice acknowledges its settled phase back to JS.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { DESKTOP_CONTRACT_VERSION, DESKTOP_OPS } from "../src/desktop-contract.js";
import { DesktopRuntime } from "../src/desktop.js";

const ROOT = resolve(".");
const cs = readFileSync(join(ROOT, "desktop/Companion.cs"), "utf8");
const receive = cs.slice(cs.indexOf("static void Receive"), cs.indexOf("static Button ButtonAt"));
const jsSources = ["src/desktop.js", "src/windows-companion.js"]
  .map((p) => readFileSync(join(ROOT, p), "utf8")).join("\n");

const csCases = new Set([...receive.matchAll(/case "([a-z_-]+)":/g)].map((m) => m[1]));
const fastPathOps = new Set(
  [...cs.matchAll(/Value\(incoming, "op"\) == "([a-z_-]+)"/g)].map((m) => m[1]),
);
const handled = new Set([...csCases, ...fastPathOps]);

function jsSentOps() {
  const sent = new Set([...jsSources.matchAll(/op\s*:\s*"([a-z_-]+)"/g)].map((m) => m[1]));
  // Dynamic sends: DesktopRuntime.control(action) forwards the action name.
  const controlList = jsSources.match(/\[(?:"mute"(?:\s*,\s*"[a-z-]+")+)\]/);
  assert.ok(controlList, "desktop control action allowlist not found — update this test");
  for (const m of controlList[0].matchAll(/"([a-z_-]+)"/g)) sent.add(m[1]);
  return sent;
}

test("desktop contract: version and op registry mirror between JS and Companion.cs", () => {
  const version = cs.match(/DesktopContractVersion = "(\d+)"/);
  assert.ok(version, "Companion.cs must mirror DesktopContractVersion");
  assert.equal(version[1], String(DESKTOP_CONTRACT_VERSION));
  const registry = cs.slice(cs.indexOf("DesktopOps = {"), cs.indexOf("};", cs.indexOf("DesktopOps = {")));
  const mirrored = new Set([...registry.matchAll(/"([a-z_-]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...mirrored].sort(), Object.keys(DESKTOP_OPS).sort());
});

test("desktop contract: every op JS sends is in the contract and handled in Companion.cs", () => {
  assert.ok(fastPathOps.has("abort_type"), "abort_type fast-path expected in Companion.cs");
  for (const op of jsSentOps()) {
    assert.ok(Object.hasOwn(DESKTOP_OPS, op), `JS sends "${op}" but desktop-contract.js does not name it`);
    assert.ok(handled.has(op), `JS sends "${op}" but Companion.cs has no handler (the #456 silent-drop bug)`);
  }
});

test("desktop contract: every Companion.cs handler is named in the contract", () => {
  for (const op of handled) {
    assert.ok(Object.hasOwn(DESKTOP_OPS, op), `Companion.cs handles "${op}" but desktop-contract.js does not name it`);
  }
  for (const op of Object.keys(DESKTOP_OPS)) {
    assert.ok(handled.has(op), `contract names "${op}" but Companion.cs never handles it`);
  }
});

test("desktop contract: speaking is spoken via the shared TTS path and resumes follow-up listening", () => {
  const at = receive.indexOf('case "speaking"');
  assert.ok(at >= 0, "Companion.cs must handle the speaking op");
  const body = receive.slice(at, receive.indexOf('case "', at + 1));
  assert.match(body, /SpeakPrompt\(prompt\)/, "clarification must use the shipped TTS path");
  assert.match(body, /StartRecognition\(FollowUps\)/, "listening must resume for the answer");
  assert.match(body, /requires text/, "an empty speaking op is refused, not spoken as silence");
  // Reply and speaking share one implementation — no divergent second path.
  assert.match(cs, /\bSpeakPrompt\(text\)/, "Reply must speak through SpeakPrompt too");
});

test("desktop contract: unknown ops are refused loudly and surfaced in JS", () => {
  assert.ok(receive.includes("default:"), "Receive switch needs a default case");
  assert.match(receive, /Unknown desktop command refused/);
  assert.match(receive, /type = "error"/, "refusal must be emitted to JS, not only shown locally");
  assert.match(jsSources, /event\.type === "error"/, "JS must surface companion refusals in the deck");
});

test("desktop contract: stop-voice acknowledgment emits the settled phase", () => {
  const stop = cs.slice(cs.indexOf("static void StopSpeaking"), cs.indexOf("static bool Consent"));
  assert.match(stop, /type = "state", phase = WantWake \? "armed" : "muted"/);
});

test("desktop contract: an ambiguous utterance sends the speaking op with the prompt", async () => {
  const sends = [];
  const rt = new DesktopRuntime({ agent: async () => ({ text: "ok" }) });
  rt.bridge = { send: (m) => sends.push(m) };
  rt.state.speech = { text: "call 4417", confidence: 0.75 };
  const r = await rt.request("call 4417");
  assert.equal(r.needsClarification, true);
  const speaking = sends.find((m) => m.op === "speaking");
  assert.ok(speaking, "clarification prompt must be sent as {op:\"speaking\"} for the companion to speak");
  assert.equal(speaking.text, r.reply);
  assert.ok(speaking.text.length > 0);
  // And the op it rides on is the contracted one.
  assert.ok(Object.hasOwn(DESKTOP_OPS, "speaking"));
  assert.ok(DESKTOP_OPS.speaking.fields.includes("text"));
});
