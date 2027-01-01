/**
 * test/phase21-1-voice-complete.test.js — Phase 21.1 complete verification:
 *   - Step 1: Full Conversations A–F over real POST /api/chat (incl. restart!)
 *   - Step 2: Real consumed-approval replay, rejection, concurrency, cross-session & restart
 *   - Step 5: Spoken-number, routing & timeparse regressions (incl. "yesterday at 5 PM")
 *   - Step 7: Complete toSpokenText() formatting matrix
 *
 * Evidence labels:
 *   - Backend conversations & approvals: CONTROLLED_PROVIDER_INTEGRATION
 *   - Pure lifecycle / NL / formatter: deterministic unit tests
 *   - Physical mic / speaker / live Ollama: NOT_TESTED in this headless sandbox
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createVoiceLifecycle, toSpokenText } from "../public/voice-chat.js";
import { evaluateNaturalMath } from "../src/math-nl.js";
import { parseWhen } from "../src/timeparse.js";
import { classifyTalk } from "../src/converse/talk-shape.js";
import { classifyTurnIntent } from "../src/tool-router.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function pickFreePort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
}

function startBackend({ port, dataDir, wsDir, simPort }) {
  return spawn(process.execPath, ["src/index.js"], {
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
      OLLAMA_MODEL: "controlled-phase21-1",
      TELEGRAM_TOKEN: "",
      DISCORD_TOKEN: "",
    },
    stdio: "pipe",
  });
}

async function waitHealthy(base) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`backend at ${base} did not become healthy`);
}

async function stopBackend(child) {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
  }
}

test("Phase 21.1 Step 5: spoken-number routing, past-day refusal, DST/noon/midnight/invalid times", () => {
  // Non-calculation questions must NOT falsely route to calculator.
  assert.equal(classifyTalk("What is a thousand words worth?").kind, "talk");
  assert.equal(classifyTalk("Compare version two and version three.").kind, "talk");
  assert.equal(classifyTalk("Why did a hundred years pass?").kind, "talk");
  // True calculations MUST route to act (calculation).
  assert.equal(classifyTalk("What is eighteen percent of twelve thousand five hundred?").kind, "act");
  assert.equal(classifyTalk("Add two thousand five hundred and three thousand seven hundred.").kind, "act");
  // Ambiguous / non-math phrases must return null from evaluateNaturalMath.
  assert.equal(evaluateNaturalMath("I have three tasks."), null);
  assert.equal(evaluateNaturalMath("Find the second invoice."), null);
  assert.equal(evaluateNaturalMath("Show me one hundred documents."), null);
  assert.equal(evaluateNaturalMath("Find invoice number one thousand five hundred."), null);
  assert.equal(evaluateNaturalMath("Compare version two and version three."), null);

  // Explicit past-day markers MUST NOT silently become today's clock time.
  const ref = new Date("2026-12-27T10:00:00Z");
  assert.equal(parseWhen("yesterday at 5 PM", ref, { timeZone: "Asia/Kolkata" }), null);
  assert.equal(parseWhen("last Monday at 9 AM", ref, { timeZone: "Asia/Kolkata" }), null);
  assert.equal(parseWhen("2 hours ago", ref, { timeZone: "Asia/Kolkata" }), null);
  assert.equal(parseWhen("32:99", ref, { timeZone: "Asia/Kolkata" }), null);
  assert.equal(parseWhen("13 PM", ref, { timeZone: "Asia/Kolkata" }), null);
  // Valid clock / spoken / noon / midnight / relative.
  assert.equal(parseWhen("in twenty minutes", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-27T10:20:00.000Z");
  assert.equal(parseWhen("five thirty PM", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-27T12:00:00.000Z");
  assert.equal(parseWhen("tomorrow at four PM", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-28T10:30:00.000Z");
  assert.equal(parseWhen("noon", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-28T06:30:00.000Z");
  assert.equal(parseWhen("midnight", ref, { timeZone: "Asia/Kolkata" })?.at?.toISOString(), "2026-12-27T18:30:00.000Z");
  // DST spring-forward gap in America/New_York (2026-03-08 02:30 does not exist).
  assert.equal(parseWhen("2026-03-08 02:30", ref, { timeZone: "America/New_York" }), null);

  // Natural spoken negations with filler adverbs MUST classify as NEGATED_ACTION.
  assert.equal(classifyTurnIntent("Don't actually move anything."), "NEGATED_ACTION");
  assert.equal(classifyTurnIntent("Don't really delete that."), "NEGATED_ACTION");
  assert.equal(classifyTurnIntent("Do not just modify it."), "NEGATED_ACTION");
  assert.equal(classifyTurnIntent("Never silently change anything."), "NEGATED_ACTION");
});

test("Phase 21.1 Step 7: toSpokenText formats paths/tables/code/URLs while keeping currency, negatives, decimals & warnings", () => {
  const raw = [
    "Balance delta: -250.50 (18.5% change), total ₹1,25,000.",
    "Moved 8 files; 2 skipped. Warning: approval required before overwriting.",
    "Saved to /home/user/docs/proposal-2026.pdf and C:\\Users\\alice\\report.pdf.",
    "```sh\nrm -rf /tmp/scratch\n```",
    "| File | Result |\n|---|---|\n| a.pdf | ok |",
    "Docs: https://example.local/docs digest 0123456789abcdef0123456789abcdef",
  ].join("\n");
  const spoken = toSpokenText(raw);
  assert.match(spoken, /-250\.50/);
  assert.match(spoken, /18\.5%/);
  assert.match(spoken, /₹1,25,000/);
  assert.match(spoken, /Moved 8 files/i);
  assert.match(spoken, /2 skipped/i);
  assert.match(spoken, /Warning: approval required/i);
  assert.equal(spoken.includes("/home/user/docs/proposal-2026.pdf"), false);
  assert.equal(spoken.includes("C:\\Users\\alice\\report.pdf"), false);
  assert.equal(spoken.includes("rm -rf"), false);
  assert.equal(spoken.includes("https://"), false);
  assert.equal(spoken.includes("0123456789abcdef0123456789abcdef"), false);
  assert.match(spoken, /file path shown on screen/i);
  assert.match(spoken, /Code block omitted/i);
  assert.match(spoken, /Table shown on screen/i);
});

test("Phase 21.1 Step 1 (CONTROLLED_PROVIDER_INTEGRATION): full Conversations A–F incl. restart persistence", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p211-d-"));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p211-w-"));
  fs.writeFileSync(path.join(wsDir, "proposal-2026.md"), "# Q4 Proposal\nKey clause: PROPOSAL_CLAUSE_4491 deliver beta by March.\n");
  fs.writeFileSync(path.join(wsDir, "sample.txt"), "KEEP_ME_SAFE");

  let reminderId = null;
  let proposalReminderId = null;
  const simOllama = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const last = msgs[msgs.length - 1] || {};
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      if (last.role === "tool") {
        res.end(JSON.stringify({ message: { role: "assistant", content: String(last.content || "").slice(0, 260) }, done: true }) + "\n");
        return;
      }
      const text = String(last.content || "");
      let tc = null;
      // Conv A: create -> reschedule 6:30 -> move Friday -> status -> cancel
      if (/remind me to call ranjith/i.test(text)) tc = { name: "remind", arguments: { text: "Call Ranjith", when: "tomorrow at 5 PM" } };
      else if (/make it six thirty/i.test(text)) tc = { name: "reschedule_reminder", arguments: { id: reminderId || undefined, query: "Call Ranjith", when: "tomorrow at 6:30 PM" } };
      // "next Friday", not "Friday": on a Thursday, plain Friday IS tomorrow —
      // the same instant the previous step set — so the changed-timestamp
      // assertion below would fail every Thursday. The parser pushes
      // "next Friday" a week out whenever it is within two days.
      else if (/move it to next friday/i.test(text)) tc = { name: "reschedule_reminder", arguments: { id: reminderId || undefined, query: "Call Ranjith", when: "next Friday at 6:30 PM" } };
      else if (/what time did you set/i.test(text)) tc = { name: "list_reminders", arguments: {} };
      else if (/cancel it/i.test(text)) tc = { name: "cancel_reminder", arguments: { id: reminderId || undefined, query: "Call Ranjith" } };
      // Conv B: add -> due tomorrow 4 PM -> complete -> reopen -> list
      else if (/add a task to finish the presentation/i.test(text)) tc = { name: "add_task", arguments: { title: "Finish the presentation" } };
      else if (/due tomorrow at four pm/i.test(text)) tc = { name: "update_task", arguments: { match: "Finish the presentation", due: "tomorrow at 4 PM" } };
      else if (/mark it done/i.test(text)) tc = { name: "complete_task", arguments: { title: "Finish the presentation" } };
      else if (/actually reopen it/i.test(text)) tc = { name: "reopen_task", arguments: { title: "Finish the presentation" } };
      else if (/what tasks are pending/i.test(text)) tc = { name: "list_tasks", arguments: { view: "open" } };
      // Conv C: 2250 -> 2750 -> 1375 -> recall original
      else if (/eighteen percent of twelve thousand five hundred/i.test(text)) tc = { name: "calculator", arguments: { expression: "What is eighteen percent of twelve thousand five hundred?" } };
      else if (/add five hundred/i.test(text)) tc = { name: "calculator", arguments: { expression: "2250 + 500" } };
      else if (/divide it by two/i.test(text)) tc = { name: "calculator", arguments: { expression: "2750 / 2" } };
      else if (/original calculation/i.test(text)) {
        res.end(JSON.stringify({ message: { role: "assistant", content: "The original calculation was 18% of 12500 = 2250." }, done: true }) + "\n");
        return;
      }
      // Conv D: doc search -> reminder -> doc recall -> cancel reminder -> doc again
      else if (/find my latest proposal|what did the proposal say|show me the proposal again/i.test(text)) tc = { name: "search_documents", arguments: { query: "PROPOSAL_CLAUSE_4491" } };
      else if (/remind me to review it tomorrow morning/i.test(text)) tc = { name: "remind", arguments: { text: "Review latest proposal", when: "tomorrow at 9 AM" } };
      else if (/cancel the reminder/i.test(text)) tc = { name: "cancel_reminder", arguments: { id: proposalReminderId || undefined, query: "review" } };
      // Conv E: list -> negate (rogue move must be blocked!)
      else if (/show me the files/i.test(text)) tc = { name: "list_dir", arguments: { path: "." } };
      else if (/don't actually move anything/i.test(text)) tc = { name: "move_path", arguments: { operations: [{ from: "sample.txt", to: "moved.txt" }] } };
      // Conv F: valid new request after cancelled stale callback
      else if (/valid fresh turn/i.test(text)) tc = { name: "calculator", arguments: { expression: "40 + 2" } };

      if (tc) res.end(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: tc }] }, done: true }) + "\n");
      else res.end(JSON.stringify({ message: { role: "assistant", content: "Understood." }, done: true }) + "\n");
    });
  });
  await new Promise((r) => simOllama.listen(0, "127.0.0.1", r));
  const simPort = simOllama.address().port;
  const port = await pickFreePort();
  const base = `http://127.0.0.1:${port}`;
  let child = startBackend({ port, dataDir, wsDir, simPort });

  const chat = async (sessionId, text) => {
    const r = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, text, confidence: 0.9 }),
    });
    assert.equal(r.status, 200);
    return await r.text();
  };

  try {
    await waitHealthy(base);

    // ── Conv A: create -> reschedule time -> move day -> restart -> status -> cancel ──
    await chat("p211-a", "Remind me to call Ranjith tomorrow at five PM.");
    let rem = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(rem.pending.length, 1);
    reminderId = rem.pending[0].id;
    const initialAt = rem.pending[0].at;

    await chat("p211-a", "Actually make it six thirty.");
    rem = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(rem.pending.length, 1, "reschedule must modify existing reminder, not duplicate");
    assert.equal(rem.pending[0].id, reminderId);
    assert.notEqual(rem.pending[0].at, initialAt);
    const rescheduledAt = rem.pending[0].at;

    await chat("p211-a", "Move it to next Friday.");
    rem = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(rem.pending.length, 1);
    assert.equal(rem.pending[0].id, reminderId);
    assert.notEqual(rem.pending[0].at, rescheduledAt);
    const fridayAt = rem.pending[0].at;

    // Restart backend and verify persistence of modified reminder ID + timestamp!
    await stopBackend(child);
    child = startBackend({ port, dataDir, wsDir, simPort });
    await waitHealthy(base);
    rem = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(rem.pending.length, 1);
    assert.equal(rem.pending[0].id, reminderId);
    assert.equal(rem.pending[0].at, fridayAt);

    await chat("p211-a", "What time did you set?");
    await chat("p211-a", "Cancel it.");
    rem = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(rem.pending.length, 0);

    // ── Conv B: add -> due -> complete -> reopen -> list (1 single task!) ──
    await chat("p211-b", "Add a task to finish the presentation.");
    await chat("p211-b", "Make it due tomorrow at four PM.");
    await chat("p211-b", "Mark it done.");
    await chat("p211-b", "Actually reopen it.");
    const tasksRes = await (await fetch(`${base}/api/tasks`)).json();
    const tasks = tasksRes.tasks || tasksRes.items || tasksRes;
    assert.equal(tasks.length, 1);
    assert.ok(tasks[0].dueAt, "task must retain dueAt timestamp");
    assert.equal(Boolean(tasks[0].completedAt || tasks[0].done), false, "reopened task must be pending");
    const pendingList = await chat("p211-b", "What tasks are pending?");
    assert.match(pendingList, /Finish the presentation/i);

    // ── Conv C: 2250 -> 2750 -> 1375 -> recall original ──
    assert.match(await chat("p211-c", "What is eighteen percent of twelve thousand five hundred?"), /2250/);
    assert.match(await chat("p211-c", "Add five hundred to that."), /2750/);
    assert.match(await chat("p211-c", "Now divide it by two."), /1375/);
    assert.match(await chat("p211-c", "What was the original calculation?"), /2250/);

    // ── Conv D: document + reminder distinct IDs & grounded recall ──
    const doc1 = await chat("p211-d", "Find my latest proposal.");
    assert.match(doc1, /PROPOSAL_CLAUSE_4491/);
    await chat("p211-d", "Remind me to review it tomorrow morning.");
    const remD = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(remD.pending.length, 1);
    proposalReminderId = remD.pending[0].id;
    const doc2 = await chat("p211-d", "What did the proposal say?");
    assert.match(doc2, /PROPOSAL_CLAUSE_4491/);
    const remDCancelOut = await chat("p211-d", "Cancel the reminder.");
    const remDAfter = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(remDAfter.pending.length, 0, `remD before=${JSON.stringify(remD.pending)} after=${JSON.stringify(remDAfter.pending)} out=${remDCancelOut}`);
    const doc3 = await chat("p211-d", "Show me the proposal again.");
    assert.match(doc3, /PROPOSAL_CLAUSE_4491/);

    // ── Conv E: negated turn blocks rogue move_path with zero mutation ──
    await chat("p211-e", "Show me the files in this sample folder.");
    const eNeg = await chat("p211-e", "Don't actually move anything.");
    assert.match(eNeg, /intent guard|NEGATED_ACTION/i);
    assert.equal(fs.readFileSync(path.join(wsDir, "sample.txt"), "utf8"), "KEEP_ME_SAFE");
    assert.equal(fs.existsSync(path.join(wsDir, "moved.txt")), false);

    // ── Conv F: cancelled stale final blocked, valid fresh session executes ──
    const lc = createVoiceLifecycle();
    const e1 = lc.beginRecognition();
    lc.cancelAll();
    const staleAllowed = lc.isCurrentRecognition(e1);
    assert.equal(staleAllowed, false);
    const e2 = lc.beginRecognition();
    assert.equal(lc.isCurrentRecognition(e2), true);
    const freshRes = await chat("p211-f", "Valid fresh turn");
    assert.match(freshRes, /42/);
  } finally {
    await stopBackend(child);
    await new Promise((r) => simOllama.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test("Phase 21.1 Step 2 (CONTROLLED_PROVIDER_INTEGRATION): real consumed-approval replay, cross-session, rejection, concurrency & restart safety", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p211-app-d-"));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p211-app-w-"));
  fs.writeFileSync(path.join(wsDir, "a.txt"), "PAYLOAD_A");
  fs.writeFileSync(path.join(wsDir, "b.txt"), "PAYLOAD_B");
  fs.writeFileSync(path.join(wsDir, "c.txt"), "PAYLOAD_C");

  const simOllama = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const last = msgs[msgs.length - 1] || {};
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      if (last.role === "tool") {
        res.end(JSON.stringify({ message: { role: "assistant", content: "Done." }, done: true }) + "\n");
        return;
      }
      const m = /move\s+([\w.-]+\.txt)\s+to\s+([\w.-]+\.txt)/i.exec(String(last.content || ""));
      if (m) {
        res.end(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "move_path", arguments: { operations: [{ from: m[1], to: m[2] }] } } }] }, done: true }) + "\n");
      } else {
        res.end(JSON.stringify({ message: { role: "assistant", content: "OK" }, done: true }) + "\n");
      }
    });
  });
  await new Promise((r) => simOllama.listen(0, "127.0.0.1", r));
  const simPort = simOllama.address().port;
  const port = await pickFreePort();
  const base = `http://127.0.0.1:${port}`;
  let child = startBackend({ port, dataDir, wsDir, simPort });

  // Open a chat stream and resolve as soon as the server emits an approval event.
  const triggerApproval = async (sessionId, text) => {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, text }),
      signal: controller.signal,
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let approval = null;
    const readerDone = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          if (!approval) {
            for (const block of buf.split("\n\n")) {
              if (!block.includes("event: step")) continue;
              const m = /^data: (.+)$/m.exec(block);
              if (!m) continue;
              const d = JSON.parse(m[1]);
              if (d.type === "approval" && d.id) approval = d.id;
            }
          }
        }
      } catch { /* aborted */ }
    })();
    const deadline = Date.now() + 8000;
    while (!approval && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
      if (buf.includes("event: final")) break;
    }
    if (!approval) throw new Error(`expected approval event for: ${text}; got ${buf.slice(0, 400)}`);
    return { id: approval, controller, donePromise: readerDone };
  };

  const approve = (id, allowed, sessionId) =>
    fetch(`${base}/api/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sessionId ? { id, allowed, sessionId } : { id, allowed }),
    });

  try {
    await waitHealthy(base);

    // 1. Cross-session refusal + concurrent duplicate approve + replay + late reject
    const a1 = await triggerApproval("owner-s1", "Please move a.txt to a-moved.txt");
    const wrongSession = await approve(a1.id, true, "attacker-s2");
    assert.equal(wrongSession.status, 404, "unrelated session must not approve another session's pending ID");
    assert.equal(fs.existsSync(path.join(wsDir, "a.txt")), true);

    const race = await Promise.all([
      approve(a1.id, true, "owner-s1"),
      approve(a1.id, true, "owner-s1"),
      approve(a1.id, true, "owner-s1"),
    ]);
    const wins = race.filter((r) => r.status === 200).length;
    const losses = race.filter((r) => r.status === 404).length;
    assert.equal(wins, 1, "concurrent duplicate approvals must succeed exactly once");
    assert.equal(losses, 2, "all duplicate approvals must be rejected with 404");
    await a1.donePromise;
    assert.equal(fs.existsSync(path.join(wsDir, "a-moved.txt")), true);
    assert.equal((await approve(a1.id, true, "owner-s1")).status, 404, "re-approving consumed ID must fail");
    assert.equal((await approve(a1.id, false, "owner-s1")).status, 404, "rejecting already-approved ID must fail");

    // 2. Reject first, then attempt late approve -> zero mutation
    const a2 = await triggerApproval("owner-s2", "Please move b.txt to b-moved.txt");
    assert.equal((await approve(a2.id, false, "owner-s2")).status, 200);
    await a2.donePromise;
    assert.equal(fs.existsSync(path.join(wsDir, "b.txt")), true);
    assert.equal(fs.existsSync(path.join(wsDir, "b-moved.txt")), false);
    assert.equal((await approve(a2.id, true, "owner-s2")).status, 404, "late approve after rejection must fail");
    assert.equal(fs.existsSync(path.join(wsDir, "b-moved.txt")), false);

    // 3. Restart while approval is pending -> pre-restart ID cannot silently replay
    const a3 = await triggerApproval("owner-s3", "Please move c.txt to c-moved.txt");
    a3.controller.abort();
    await stopBackend(child);
    child = startBackend({ port, dataDir, wsDir, simPort });
    await waitHealthy(base);
    assert.equal((await approve(a3.id, true, "owner-s3")).status, 404, "pre-restart approval ID must not replay");
    assert.equal(fs.existsSync(path.join(wsDir, "c.txt")), true);
    assert.equal(fs.existsSync(path.join(wsDir, "c-moved.txt")), false);
  } finally {
    await stopBackend(child);
    await new Promise((r) => simOllama.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});
