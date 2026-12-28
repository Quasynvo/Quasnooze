import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { fit } from "../src/budget.js";
import { analyzeVoiceAmbiguity, resolveDisambiguationReply } from "../src/voice/disambiguate.js";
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

test("P1 #4: Trust Center Recovery Card wires all 4 actions to /api/recovery-plan/validate with zero innerHTML", () => {
  const html = readFileSync(join(ROOT, "public/trust-center.html"), "utf8");
  const js = readFileSync(join(ROOT, "public/trust-center.js"), "utf8");
  assert.ok(!/\.innerHTML\b|\.outerHTML\b/.test(js));
  assert.ok(js.includes("/api/recovery-plan/validate"));
  assert.ok(js.includes("window.confirm"));
  for (const id of ["recRetryBtn", "recUndoBtn", "recDetailsBtn", "recContinueBtn"]) {
    assert.ok(html.includes(`id="${id}"`));
  }
});
