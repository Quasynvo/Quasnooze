import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { fit } from "../src/budget.js";
import { analyzeVoiceAmbiguity, resolveDisambiguationReply } from "../src/voice/disambiguate.js";
import { buildRecoveryPlan, executeRecoveryAction } from "../src/agent/recovery-plan.js";
import { DesktopRuntime } from "../src/desktop.js";

const ROOT = resolve(".");

test("P0 #1: GET /api/voice/providers is consolidated and returns legacy + adapter fields over live HTTP", async () => {
  const src = readFileSync(join(ROOT, "src/server.js"), "utf8");
  const matches = src.match(/path === "\/api\/voice\/providers"/g) || [];
  assert.equal(matches.length, 1, "Duplicate /api/voice/providers handler must not exist");

  const doc = readFileSync(join(ROOT, "docs/VOICE-PROVIDERS.md"), "utf8");
  assert.ok(doc.includes("http://127.0.0.1:7777/api/voice/providers"));
  assert.ok(!doc.includes("http://127.0.0.1:3000/api/voice/providers"));

  const tmp = mkdtempSync(join(tmpdir(), "qn-vp-"));
  const port = 18000 + Math.floor(Math.random() * 1500);
  const child = spawn(process.execPath, [join(ROOT, "src/index.js")], {
    env: {
      ...process.env,
      LLM_PROVIDER: "mock",
      PINCH_KEY: "",
      PINCH_PORT: String(port),
      PINCH_HOME: tmp,
      PINCH_WORKSPACE: tmp,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let payload = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/voice/providers`);
        if (res.ok) { payload = await res.json(); break; }
      } catch {}
    }
    assert.ok(payload, "Live server must answer /api/voice/providers");
    assert.ok(Array.isArray(payload.providers), "Legacy providers array must remain");
    assert.ok(Array.isArray(payload.adapters) && payload.adapters.length >= 6, "Pluggable adapters catalog must be present");
    assert.ok(Array.isArray(payload.languages) && payload.languages.includes("ta"), "Indic languages must be present");
    assert.equal(payload.maturity, "ENGINEERING_PREVIEW");
    assert.equal(payload.hardwareVoiceVerified, false);
    assert.equal(payload.cloudEgress, false);
    assert.ok(payload.activeSelection && payload.activeSelection.wake && payload.activeSelection.stt && payload.activeSelection.tts);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 150));
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("P0 #2: brain.js enforces adaptive num_predict, historyTokenBudget, attachment caps and concurrency on real HTTP requests", async () => {
  const recorded = [];
  let inFlight = 0;
  let maxObservedConcurrency = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    recorded.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    inFlight += 1;
    maxObservedConcurrency = Math.max(maxObservedConcurrency, inFlight);
    await new Promise((r) => setTimeout(r, 40));
    inFlight -= 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: { role: "assistant", content: "ok" } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  const script = `
    import { brain } from "./src/brain.js";
    import { ctx } from "./src/budget.js";
    const longHistory = [
      { role: "system", content: "Safety policy: never auto-approve writes." },
      ...Array.from({ length: 12 }, (_, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        content: "Turn " + i + ": " + "detail ".repeat(400),
      })),
      { role: "user", content: "Final question: " + "A".repeat(12000) },
    ];
    const [lowA, lowB] = await Promise.all([
      brain.chat(longHistory, { totalMemBytes: 4 * 1024 ** 3, cpuCount: 2, hardwareEnv: {} }),
      brain.chat([{ role: "user", content: "Quick check" }], { totalMemBytes: 4 * 1024 ** 3, cpuCount: 2, hardwareEnv: {} }),
    ]);
    const high = await brain.chat(
      [{ role: "system", content: "System." }, { role: "user", content: "Hello" }],
      { totalMemBytes: 32 * 1024 ** 3, cpuCount: 8, hardwareEnv: {}, maxTokens: 4096 },
    );
    console.log(JSON.stringify({ globalMax: ctx.numPredict, lowA: lowA.appliedBudget, lowB: lowB.appliedBudget, high: high.appliedBudget }));
  `;
  try {
    const out = await new Promise((resolveRun, rejectRun) => {
      const proc = spawn(process.execPath, ["--input-type=module", "-e", script], {
        cwd: ROOT,
        env: { ...process.env, LLM_PROVIDER: "ollama", OLLAMA_URL: `http://127.0.0.1:${addr.port}` },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      proc.stdout.on("data", (d) => { stdout += d; });
      proc.stderr.on("data", (d) => { stderr += d; });
      proc.on("close", (code) => code === 0 ? resolveRun(stdout.trim()) : rejectRun(new Error(stderr || `exit ${code}`)));
    });
    const parsed = JSON.parse(out.split("\n").pop());
    assert.equal(maxObservedConcurrency, 1, "4 GB low tier must serialize Ollama requests");
    assert.equal(parsed.lowA.tier, "low");
    assert.equal(parsed.lowA.numPredict, 1024);
    assert.ok(parsed.lowA.droppedMessages > 0, "4 GB low tier must trim old history");
    assert.equal(recorded[0].options.num_predict, 1024);
    assert.equal(recorded[0].options.num_ctx, 8192);
    assert.ok(recorded[0].messages[recorded[0].messages.length - 1].content.length <= 6000);
    assert.match(recorded[0].messages[0].content, /Safety policy/);
    assert.equal(parsed.high.tier, "high");
    // Global ctx.numPredict ceiling stays respected (never widened past configured cap).
    assert.equal(parsed.high.numPredict, Math.min(parsed.globalMax, 4096));
    assert.equal(parsed.high.maxConcurrentRequests, 4);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("P0 #2: fit() respects maxHistoryTokens without dropping system or current question", () => {
  const msgs = [
    { role: "system", content: "Always verify." },
    { role: "user", content: "Old A ".repeat(300) },
    { role: "assistant", content: "Old B ".repeat(300) },
    { role: "user", content: "Current question" },
  ];
  const out = fit(msgs, { numCtx: 8192, numPredict: 512, maxHistoryTokens: 100 });
  assert.equal(out.dropped, 2);
  assert.equal(out.messages[0].content, "Always verify.");
  assert.equal(out.messages[out.messages.length - 1].content, "Current question");
});

test("P0 #3: voice disambiguation catches 15/50, 30/13, 4417/4471 and low-confidence words", () => {
  assert.equal(analyzeVoiceAmbiguity("Remind me to call Priya in 15 minutes", undefined).ambiguous, false);
  const fifteen = analyzeVoiceAmbiguity("Remind me to call Priya in 15 minutes", 0.72);
  assert.equal(fifteen.ambiguous, true);
  assert.match(fifteen.prompt, /fifteen/i);
  assert.match(fifteen.prompt, /fifty/i);
  assert.match(resolveDisambiguationReply(fifteen, "fifteen").text, /in 15 minutes/);

  const thirty = analyzeVoiceAmbiguity("Remind me to renew domain in 30 minutes", 0.7);
  assert.equal(resolveDisambiguationReply(thirty, "second").text, "Remind me to renew domain in 30 minutes");

  const dial = analyzeVoiceAmbiguity("Call 4417", 0.75);
  assert.equal(dial.reason, "confusable_digits");
  assert.match(dial.prompt, /4417/);
  assert.match(dial.prompt, /4471/);

  const low = analyzeVoiceAmbiguity("Buy mink", 0.52);
  assert.equal(resolveDisambiguationReply(low, "cancel").status, "cancelled");
  assert.deepEqual(resolveDisambiguationReply(low, "buy milk"), { status: "replaced", text: "buy milk" });
});

test("P0 #3: DesktopRuntime clarifies ambiguous spoken timer and resolves on natural follow-up without calling LLM", async () => {
  let agentCalls = 0;
  const rt = new DesktopRuntime({ agent: async () => { agentCalls += 1; return { text: "nope" }; } });
  rt.bridge = { send() {} };
  rt.state.speech = { text: "set a timer for 15 minutes", confidence: 0.7 };
  const ask = await rt.request("set a timer for 15 minutes");
  assert.equal(ask.needsClarification, true);
  assert.equal(rt.timers.length, 0);
  assert.equal(agentCalls, 0);

  rt.state.speech = { text: "fifteen", confidence: 0.95 };
  const done = await rt.request("fifteen");
  assert.equal(done.ok, true);
  assert.equal(rt.timers.length, 1);
  assert.equal(agentCalls, 0);
});

test("P0 #3b: clarification understands negation, corrections and replacements", () => {
  const pending = analyzeVoiceAmbiguity("set a timer for 15 minutes", 0.7);

  // "No, I meant fifty." — the negation rejects the previous offer, fifty wins.
  assert.equal(resolveDisambiguationReply(pending, "No, I meant fifty.").text, "set a timer for 50 minutes");
  // "Fifty, not fifteen." — correction order: fifty confirmed, fifteen rejected.
  const r2 = resolveDisambiguationReply(pending, "Fifty, not fifteen.");
  assert.equal(r2.status, "resolved");
  assert.equal(r2.text, "set a timer for 50 minutes");
  // "Neither." — explicit refusal.
  assert.equal(resolveDisambiguationReply(pending, "Neither.").status, "cancelled");
  // "Actually, make it twenty." — a new number replaces the original.
  const r4 = resolveDisambiguationReply(pending, "Actually, make it twenty.");
  assert.equal(r4.status, "replaced");
  assert.equal(r4.text, "set a timer for 20 minutes");
  // "Cancel that." / "Forget the timer." — cancellation.
  assert.equal(resolveDisambiguationReply(pending, "Cancel that.").status, "cancelled");
  assert.equal(resolveDisambiguationReply(pending, "Forget the timer.").status, "cancelled");
  // "Start a different timer." — a new command, not a clarification answer.
  const r7 = resolveDisambiguationReply(pending, "Start a different timer.");
  assert.equal(r7.status, "replaced");
  // "Not fifteen" — rejects fifteen without saying what was wanted: re-ask,
  // never silently execute the rejected fifteen.
  assert.equal(resolveDisambiguationReply(pending, "Not fifteen").status, "unmatched");

  // Plain confirmations still work unchanged.
  assert.equal(resolveDisambiguationReply(pending, "fifteen").text, "set a timer for 15 minutes");
  assert.equal(resolveDisambiguationReply(pending, "fifty").text, "set a timer for 50 minutes");
});

test("P0 #3c: DesktopRuntime re-asks on an unclear clarification reply and never executes it", async () => {
  let agentCalls = 0;
  const rt = new DesktopRuntime({ agent: async () => { agentCalls += 1; return { text: "nope" }; } });
  rt.bridge = { send() {} };
  rt.state.speech = { text: "set a timer for 15 minutes", confidence: 0.7 };
  const ask = await rt.request("set a timer for 15 minutes");
  assert.equal(ask.needsClarification, true);
  assert.equal(rt.timers.length, 0);

  // "Not fifteen" must not start a 15-minute timer — it re-asks.
  rt.state.speech = { text: "not fifteen", confidence: 0.95 };
  const reask = await rt.request("not fifteen");
  assert.equal(reask.needsClarification, true);
  assert.equal(reask.clarification, "reasked");
  assert.equal(rt.timers.length, 0, "a rejected candidate must never execute");
  assert.equal(agentCalls, 0);

  // A correction on the re-asked clarification then resolves.
  rt.state.speech = { text: "fifty", confidence: 0.95 };
  const done = await rt.request("fifty");
  assert.equal(done.ok, true);
  assert.equal(rt.timers.length, 1);
  assert.equal(agentCalls, 0);
});

test("P1 #4: Trust Center Recovery Card wires all 4 actions to /api/recovery-plan/validate with zero innerHTML", () => {
  const html = readFileSync(join(ROOT, "public/trust-center.html"), "utf8");
  const js = readFileSync(join(ROOT, "public/trust-center.js"), "utf8");
  assert.ok(!/\.innerHTML\b|\.outerHTML\b/.test(js));
  assert.ok(js.includes("/api/recovery-plan/validate"));
  assert.ok(js.includes("window.confirm"));
  for (const id of ["recRetryBtn", "recUndoBtn", "recDetailsBtn", "recContinueBtn"]) {
    assert.ok(html.includes(`id="${id}"`));
  }
  // Phase 2: the card executes for real against stored executions — analyze
  // issues the grant, execute consumes it; preview stays clearly preview-only.
  assert.ok(js.includes("/api/recovery-plan/analyze"), "stored-execution analyze wiring missing");
  assert.ok(js.includes("/api/recovery-plan/execute"), "verified execute wiring missing");
  assert.ok(js.includes("preview only"), "preview mode must be labelled as executing nothing");
  assert.ok(html.includes('id="analyzeRecoveryBtn"'));
  assert.ok(html.includes('id="recoveryExecId"'));
});

test("P1 #410: negation-aware clarification — 'not fifteen' picks fifty, never fifteen", () => {
  const pending = analyzeVoiceAmbiguity("remind me in 15 minutes", 0.5);
  assert.equal(pending.ambiguous, true);
  const cases = [
    ["Not fifteen", "resolved", "remind me in 50 minutes"],
    ["Fifty, not fifteen", "resolved", "remind me in 50 minutes"],
    ["not fifty", "resolved", "remind me in 15 minutes"],
    ["not the first one", "resolved", "remind me in 50 minutes"],
    ["no, fifty", "resolved", "remind me in 50 minutes"],
    ["the second one", "resolved", "remind me in 50 minutes"],
    ["the first one", "resolved", "remind me in 15 minutes"],
    ["Cancel", "cancelled", undefined],
    ["neither", "cancelled", undefined],
  ];
  for (const [reply, status, text] of cases) {
    const r = resolveDisambiguationReply(pending, reply);
    assert.equal(r.status, status, `reply=${JSON.stringify(reply)}`);
    if (text) assert.equal(r.text, text, `reply=${JSON.stringify(reply)}`);
  }
});

test("P1 #410: natural corrections build corrected text instead of falling through unmatched", () => {
  const pending = analyzeVoiceAmbiguity("remind me in 15 minutes", 0.5);
  const cases = [
    ["Make it twenty", "remind me in 20 minutes"],
    ["twenty minutes", "remind me in 20 minutes"],
    ["make it 20 minutes", "remind me in 20 minutes"],
    ["make it twenty five", "remind me in 25 minutes"],
    ["one hundred minutes", "remind me in 100 minutes"],
  ];
  for (const [reply, text] of cases) {
    const r = resolveDisambiguationReply(pending, reply);
    assert.equal(r.status, "resolved", `reply=${JSON.stringify(reply)}`);
    assert.equal(r.text, text, `reply=${JSON.stringify(reply)}`);
    assert.equal(r.selected.corrected, true, `reply=${JSON.stringify(reply)}`);
  }
  // Names survive a correction; digit confusables correct in place too.
  const named = analyzeVoiceAmbiguity("call Priya in 15 minutes", 0.5);
  assert.equal(resolveDisambiguationReply(named, "not fifteen").text, "call Priya in 50 minutes");
  const dial = analyzeVoiceAmbiguity("Call 4417", 0.75);
  assert.equal(resolveDisambiguationReply(dial, "not 4417").text, "Call 4471");
  assert.equal(resolveDisambiguationReply(dial, "make it 4499").text, "Call 4499");
});

test("P1 #410: contradictory or rejected answers re-ask; unrelated utterances supersede", () => {
  const pending = analyzeVoiceAmbiguity("remind me in 15 minutes", 0.5);
  const contradictory = resolveDisambiguationReply(pending, "fifteen, not fifteen");
  assert.equal(contradictory.status, "unmatched");
  assert.equal(contradictory.reask, true);
  const rejectedNew = resolveDisambiguationReply(pending, "not twenty");
  assert.equal(rejectedNew.status, "unmatched");
  assert.equal(rejectedNew.reask, true);
  const newCommand = resolveDisambiguationReply(pending, "what time is it");
  assert.equal(newCommand.status, "unmatched");
  assert.equal(newCommand.reask, false);
});

test("P1 #410: spoken-number parser handles compounds, hundreds and digits", () => {
  assert.deepEqual(parseSpokenNumbers("twenty five and one hundred and twenty 42"), [25, 120, 42]);
  assert.deepEqual(parseSpokenNumbers("fifteen fifty"), [15, 50]);
  assert.deepEqual(parseSpokenNumbers("no numbers here"), []);
  const date = analyzeVoiceAmbiguity("remind me on the 15th", 0.5);
  assert.equal(resolveDisambiguationReply(date, "yes").status, "resolved");
  assert.equal(resolveDisambiguationReply(date, "not that").status, "cancelled");
});

test("P1 #410: DesktopRuntime re-asks contradictory replies and honors corrections end to end", async () => {
  const agentTexts = [];
  const rt = new DesktopRuntime({
    agent: async ({ text }) => { agentTexts.push(text); return { text: "ok" }; },
  });
  rt.bridge = { send() {} };
  const speak = (text, confidence) => { rt.state.speech = { text, confidence }; return rt.request(text); };

  let r = await speak("call 4417", 0.75);
  assert.equal(r.needsClarification, true);
  assert.ok(rt.pendingClarification, "clarification pending after ambiguous speech");

  r = await speak("4417, not 4417", 0.95);
  assert.equal(r.needsClarification, true);
  assert.equal(r.clarification, "reasked");
  assert.equal(agentTexts.length, 0, "contradictory reply must not execute a guess");
  assert.ok(rt.pendingClarification, "pending clarification survives a re-ask");

  await speak("not 4417", 0.95);
  assert.equal(agentTexts.at(-1), "call 4471");
  assert.equal(rt.pendingClarification, null);

  r = await speak("call 4417", 0.75);
  assert.equal(r.needsClarification, true);
  await speak("make it 4499", 0.95);
  assert.equal(agentTexts.at(-1), "call 4499");

  // A genuinely new command supersedes the pending clarification.
  r = await speak("call 4417", 0.75);
  assert.equal(r.needsClarification, true);
  r = await speak("what time is it", 0.95);
  assert.equal(r.needsClarification, undefined);
  assert.equal(rt.pendingClarification, null, "superseded clarification is cleared");
});

test("P1 #4b: recovery execution produces its own verified receipts for retry, undo and dismiss", async () => {
  const plan = buildRecoveryPlan({
    receipts: [
      { stepIndex: 0, tool: "move_file", status: "applied", ok: true, journalId: "j-b1-o1", label: "move report.pdf" },
      { stepIndex: 1, tool: "read_file", status: "failed", error: "ENOENT", label: "read invoice.pdf" },
    ],
  });

  // dismiss — a verified no-op that keeps the completed work.
  const dismissed = await executeRecoveryAction(plan, "dismiss");
  assert.equal(dismissed.verified, true);
  assert.equal(dismissed.receipts[0].status, "kept");

  // retry — the injected executor re-runs the failed read step.
  const retried = await executeRecoveryAction(plan, "retry_failed_step", {
    executors: { read_file: async () => ({ ok: true, verified: true, content: "invoice" }) },
  });
  assert.equal(retried.verified, true);
  assert.equal(retried.outcome, "RETRY_SUCCEEDED");
  assert.equal(retried.receipts[0].status, "retried");

  // undo — the injected handler reverses the applied move.
  const undone = await executeRecoveryAction(plan, "undo_applied", {
    undoHandlers: { move_file: async () => ({ ok: true, verified: true, restored: 1 }) },
  });
  assert.equal(undone.verified, true);
  assert.equal(undone.outcome, "UNDO_SUCCEEDED");
  assert.equal(undone.receipts[0].status, "undone");
});

test("P1 #4c: recovery execution refuses without approval and reports not_executable honestly", async () => {
  const plan = buildRecoveryPlan({
    receipts: [{ stepIndex: 0, tool: "move_file", status: "applied", ok: true, journalId: "j-b1-o1", label: "move report.pdf" }],
  });

  // An action that mutates state but has no undo handler must not claim success.
  const noHandler = await executeRecoveryAction(plan, "undo_applied");
  assert.equal(noHandler.verified, false);
  assert.equal(noHandler.receipts[0].status, "not_executable");
  assert.match(noHandler.receipts[0].reason, /No undo handler/);

  // A refused action returns REFUSED, never a receipt.
  const refused = await executeRecoveryAction(plan, "invented_action");
  assert.equal(refused.allowed, false);
  assert.equal(refused.outcome, "REFUSED");
  assert.equal(refused.receipts.length, 0);
});

test("P1 #4d: /api/recovery-plan/execute runs dismiss and gates mutating actions on approval", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qn-rec-exec-"));
  const port = 18000 + Math.floor(Math.random() * 1500);
  const child = spawn(process.execPath, [join(ROOT, "src/index.js")], {
    env: {
      ...process.env,
      LLM_PROVIDER: "mock",
      PINCH_KEY: "",
      PINCH_PORT: String(port),
      PINCH_HOME: tmp,
      PINCH_WORKSPACE: tmp,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let up = false;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/capabilities`);
        if (res.ok) { up = true; break; }
      } catch {}
    }
    assert.ok(up, "server must start");

    const receipts = [
      { stepIndex: 0, tool: "move_file", status: "applied", ok: true, journalId: "j-b1-o1", label: "move report.pdf" },
    ];
    const planRes = await fetch(`http://127.0.0.1:${port}/api/recovery-plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ receipts }),
    });
    const plan = await planRes.json();

    // dismiss executes immediately (no approval needed) and keeps the work.
    const dismissRes = await fetch(`http://127.0.0.1:${port}/api/recovery-plan/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan, actionId: "dismiss" }),
    });
    const dismiss = await dismissRes.json();
    assert.equal(dismissRes.status, 200);
    assert.equal(dismiss.verified, true);
    assert.equal(dismiss.receipts[0].status, "kept");

    // undo_applied mutates state: without approval it must be refused.
    const noApprovalRes = await fetch(`http://127.0.0.1:${port}/api/recovery-plan/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan, actionId: "undo_applied" }),
    });
    assert.equal(noApprovalRes.status, 409);
    const noApproval = await noApprovalRes.json();
    assert.equal(noApproval.requiresFreshApproval, true);

    // With approval it executes; the synthetic journalId is not in the real
    // journal, so the receipt is an honest not_executable — never a false done.
    const approvedRes = await fetch(`http://127.0.0.1:${port}/api/recovery-plan/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan, actionId: "undo_applied", approval: true }),
    });
    const approved = await approvedRes.json();
    assert.equal(approvedRes.status, 200);
    assert.equal(approved.allowed, true);
    assert.equal(approved.verified, false, "a step with no real journal entry must not claim verified");
    // The file-organizer handler runs but finds no journal entry — an honest
    // failure receipt, never a false "undone".
    assert.equal(approved.receipts[0].status, "undo_failed");
    assert.match(approved.receipts[0].result.reason, /No journal entry/);
  } finally {
    child.kill();
    rmSync(tmp, { recursive: true, force: true });
  }
});
