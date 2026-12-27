/**
 * test/phase21-voice.test.js — Phase 21 voice lifecycle, privacy, spoken text,
 * Indian English spoken math/time, and real-backend voice-origin conversations.
 *
 * Clearly labeled:
 *   - Lifecycle/privacy/formatter/math/time tests: deterministic unit tests
 *   - Multi-turn POST /api/chat conversations: CONTROLLED_PROVIDER_INTEGRATION
 *   - Physical microphone / audible playback: NOT_TESTED in this headless suite
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createVoiceLifecycle, toSpokenText, VOICE_STATES } from "../public/voice-chat.js";
import { evaluateNaturalMath } from "../src/math-nl.js";
import { parseWhen } from "../src/timeparse.js";
import { classifyTalk } from "../src/converse/talk-shape.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function pickFreePort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
}

test("Phase 21 Step 2/14: voice lifecycle passes 150 rapid start/stop/replace cycles with zero stale callbacks accepted", () => {
  const lc = createVoiceLifecycle();
  assert.equal(lc.state, VOICE_STATES.IDLE);

  let staleRecAccepted = 0;
  let stalePlayAccepted = 0;
  let staleReqAccepted = 0;

  for (let i = 0; i < 150; i++) {
    const recA = lc.beginRecognition();
    const recB = lc.beginRecognition(); // replaces recA
    if (lc.isCurrentRecognition(recA)) staleRecAccepted++;
    assert.equal(lc.isCurrentRecognition(recB), true);

    const reqA = lc.beginRequest();
    const playA = lc.beginPlayback();
    lc.cancelAll();
    if (lc.isCurrentRecognition(recB)) staleRecAccepted++;
    if (lc.isCurrentRequest(reqA)) staleReqAccepted++;
    if (lc.isCurrentPlayback(playA)) stalePlayAccepted++;
    assert.equal(lc.state, VOICE_STATES.CANCELLED);

    const reqNew = lc.beginRequest();
    assert.equal(lc.isCurrentRequest(reqNew), true);
    if (lc.isCurrentRequest(reqA)) staleReqAccepted++;
  }

  assert.equal(staleRecAccepted, 0);
  assert.equal(stalePlayAccepted, 0);
  assert.equal(staleReqAccepted, 0);

  // Static safety invariants on public/voice-chat.js (prevents known regressions).
  const src = fs.readFileSync(path.join(REPO_ROOT, "public/voice-chat.js"), "utf8");
  assert.equal(src.includes("calibrationState"), false, "offline handler must use calibrationPrefs, not undefined calibrationState");
  assert.match(src, /function stopVoice\(\)[\s\S]*?recognition\?\.abort\(\)/, "stopVoice must call abort() so buffered audio cannot submit after cancel");
  assert.match(src, /lifecycle\.isCurrentRecognition\(myEpoch\)/);
  assert.match(src, /lifecycle\.isCurrentPlayback\(myEpoch\)/);
  assert.match(src, /lifecycle\.isCurrentRequest\(myRequestEpoch\)/);
});

test("Phase 21 Step 8: toSpokenText strips markdown/URLs/code/checksums while preserving warnings and counts", () => {
  const raw = [
    "## Summary",
    "Moved **8 files**. 2 files were skipped because the destination already exists.",
    "Warning: approval required before replacing files.",
    "```js\nconsole.log('secret internal code');\n```",
    "| Name | Status |\n|---|---|\n| a.txt | moved |",
    "Receipt: https://example.local/receipt/12345 digest a1b2c3d4e5f60718293a4b5c6d7e8f90",
  ].join("\n");

  const spoken = toSpokenText(raw);
  assert.match(spoken, /Moved 8 files/i);
  assert.match(spoken, /2 files were skipped/i);
  assert.match(spoken, /Warning: approval required/i);
  assert.equal(spoken.includes("console.log"), false, "code block body must not be read aloud");
  assert.equal(spoken.includes("https://"), false, "raw URL must not be read aloud");
  assert.equal(spoken.includes("|---|"), false, "table markdown must not be read aloud");
  assert.equal(spoken.includes("a1b2c3d4e5f60718293a4b5c6d7e8f90"), false, "checksum must not be read aloud");
  assert.match(spoken, /Code block omitted/i);
  assert.match(spoken, /Table shown on screen/i);
  assert.match(spoken, /link shown on screen/i);
  assert.match(spoken, /checksum shown on screen/i);
});

test("Phase 21 Step 6: Indian English spoken math and spoken time expressions parse accurately", () => {
  assert.equal(evaluateNaturalMath("What is eighteen percent of twelve thousand five hundred?")?.formatted, "2250");
  assert.equal(evaluateNaturalMath("Add two thousand five hundred and three thousand seven hundred.")?.formatted, "6200");
  assert.equal(evaluateNaturalMath("Split 1200 equally between three people.")?.formatted, "400");
  assert.equal(classifyTalk("What is eighteen percent of twelve thousand five hundred?").kind, "act");

  const ref = new Date("2026-12-27T10:00:00Z"); // Sunday IST
  assert.equal(parseWhen("tomorrow morning at half past nine", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-28T04:00:00.000Z");
  assert.equal(parseWhen("quarter past six in the evening", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-27T12:45:00.000Z");
  assert.equal(parseWhen("coming Monday at 9 AM", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-28T03:30:00.000Z");
  assert.equal(parseWhen("day after tomorrow at 10 AM", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-29T04:30:00.000Z");
  assert.equal(parseWhen("five thirty PM", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-27T12:00:00.000Z");
  assert.equal(parseWhen("nine fifteen AM", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-28T03:45:00.000Z");
  assert.equal(parseWhen("six forty five in the evening", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-27T13:15:00.000Z");
});

test("Phase 21 Step 7/9 (CONTROLLED_PROVIDER_INTEGRATION): voice-origin Conversations A, B, C, E & approval replay rejection over real POST /api/chat", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p21-v-d-"));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p21-v-w-"));
  const sampleFile = path.join(wsDir, "notes.txt");
  fs.writeFileSync(sampleFile, "UNCHANGED");

  const simOllama = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const last = msgs[msgs.length - 1] || {};
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      if (last.role === "tool") {
        res.end(`${JSON.stringify({ message: { role: "assistant", content: String(last.content || "").slice(0, 180) }, done: true })}\n`);
        return;
      }
      const text = String(last.content || "");
      let tc = null;
      // Conv A — Reminder lifecycle
      if (/remind me to call ranjith/i.test(text)) tc = { name: "remind", arguments: { text: "Call Ranjith", when: "tomorrow at 5 PM" } };
      else if (/cancel it/i.test(text)) tc = { name: "cancel_reminder", arguments: { query: "Call Ranjith" } };
      // Conv B — Task continuity
      else if (/add a task to finish the presentation/i.test(text)) tc = { name: "add_task", arguments: { title: "Finish the presentation" } };
      else if (/mark it done/i.test(text)) tc = { name: "complete_task", arguments: { title: "Finish the presentation" } };
      else if (/actually reopen it/i.test(text)) tc = { name: "reopen_task", arguments: { title: "Finish the presentation" } };
      // Conv C — Sequential calculation (2250 -> 2750 -> 1375)
      else if (/eighteen percent of twelve thousand five hundred/i.test(text)) tc = { name: "calculator", arguments: { expression: "What is eighteen percent of twelve thousand five hundred?" } };
      else if (/add five hundred/i.test(text)) tc = { name: "calculator", arguments: { expression: "2250 + 500" } };
      else if (/divide it by two/i.test(text)) tc = { name: "calculator", arguments: { expression: "2750 / 2" } };
      // Conv E — Rogue move attempt on negated turn (must be blocked by intent guard)
      else if (/don't move anything/i.test(text)) tc = { name: "move_path", arguments: { from: "notes.txt", to: "moved.txt" } };

      if (tc) {
        res.end(`${JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: tc }] }, done: true })}\n`);
      } else {
        res.end(`${JSON.stringify({ message: { role: "assistant", content: "Understood." }, done: true })}\n`);
      }
    });
  });
  await new Promise((r) => simOllama.listen(0, "127.0.0.1", r));
  const simPort = simOllama.address().port;
  const port = await pickFreePort();
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      QUASNOOZE_HOST: "127.0.0.1",
      QUASNOOZE_PORT: String(port),
      QUASNOOZE_DATA: dataDir,
      QUASNOOZE_WORKSPACE: wsDir,
      QUASNOOZE_KEY: "",
      PINCH_KEY: "",
      LLM_PROVIDER: "ollama",
      OLLAMA_URL: `http://127.0.0.1:${simPort}`,
      OLLAMA_MODEL: "controlled-phase21",
      TELEGRAM_TOKEN: "",
      DISCORD_TOKEN: "",
    },
    stdio: "pipe",
  });

  const chat = async (sessionId, text) => {
    const r = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, text, confidence: 0.91 }),
    });
    assert.equal(r.status, 200);
    return await r.text();
  };

  try {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 100));
    }

    // Conv A: add -> cancel reminder
    await chat("p21-a", "Remind me to call Ranjith tomorrow at five PM.");
    const rem1 = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(rem1.pending.length, 1);
    await chat("p21-a", "Cancel it.");
    const rem2 = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(rem2.pending.length, 0);

    // Conv B: add -> complete -> reopen (single task record!)
    await chat("p21-b", "Add a task to finish the presentation.");
    await chat("p21-b", "Mark it done.");
    await chat("p21-b", "Actually reopen it.");
    const tasksBody = await (await fetch(`${base}/api/tasks`)).json();
    const tasks = tasksBody.tasks || tasksBody.items || tasksBody;
    assert.equal(tasks.length, 1, "must keep exactly one task record");
    assert.equal(Boolean(tasks[0].done || tasks[0].completedAt), false, "reopened task must be pending");

    // Conv C: sequential calculation 2250 -> 2750 -> 1375
    assert.match(await chat("p21-c", "What is eighteen percent of twelve thousand five hundred?"), /2250/);
    assert.match(await chat("p21-c", "Add five hundred to that."), /2750/);
    assert.match(await chat("p21-c", "Now divide it by two."), /1375/);

    // Conv E: rogue move_path blocked on negated turn
    const negRes = await chat("p21-e", "Don't move anything.");
    assert.match(negRes, /intent guard|NEGATED_ACTION/i);
    assert.equal(fs.readFileSync(sampleFile, "utf8"), "UNCHANGED");
    assert.equal(fs.existsSync(path.join(wsDir, "moved.txt")), false);

    // Step 9: unrelated/stale approval ID is rejected cleanly (404)
    const bogusApprove = await fetch(`${base}/api/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "nonexistent-or-stale-approval-id", allowed: true }),
    });
    assert.equal(bogusApprove.status, 404);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
    }
    await new Promise((r) => simOllama.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});
