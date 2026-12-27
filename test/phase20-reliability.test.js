/**
 * test/phase20-reliability.test.js — Phase 20 regression & integration suite.
 *
 * Covers:
 *   - Step 1: bounded store LRU cache + non-sensitive diagnostics
 *   - Step 2: safe deterministic natural-language calculations (unit + tool + real POST /api/chat)
 *   - Step 3: fail-closed intent/negation guards + execution-time refusal in real POST /api/chat
 *   - Step 6: honest Ollama state classification (service vs installed vs selected vs inference)
 *   - Step 11: canonical approxTokens consistency (no duplicate helper in skills/select.js)
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { calculate, evaluateNaturalMath, TOOL_MAP } from "../src/tools.js";
import { selectToolsForTurn, READ_ONLY_TOOL_NAMES } from "../src/tool-router.js";
import { classifyOllamaState } from "../src/onboarding.js";
import { approxTokens } from "../src/budget.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function pickFreePort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
}

test("Phase 20 Step 1: store parsed-file cache enforces LRU cap (128) while keeping all sessions on disk", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p20-cache-"));
  try {
    const code = `
      import { saveSession, loadSession, listSessions, getStoreDiagnostics } from "./src/store.js";
      for (let i = 0; i < 160; i++) {
        saveSession("s-" + i, { id: "s-" + i, messages: [{ role: "user", content: "hi " + i }] });
      }
      const diag = getStoreDiagnostics();
      const total = listSessions().length;
      const oldest = loadSession("s-0");
      console.log(JSON.stringify({ diag, total, oldestMsg: oldest.messages[0].content }));
    `;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, PINCH_DATA: dir },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout.trim().split("\n").pop());
    assert.equal(out.diag.cacheLimit, 128);
    assert.ok(out.diag.cacheEntries <= 128, `cache must stay bounded (got ${out.diag.cacheEntries})`);
    assert.equal(out.total, 160, "LRU eviction must never delete persisted sessions from disk");
    assert.equal(out.oldestMsg, "hi 0", "evicted session reloads faithfully from disk");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 20 Step 2: natural-language arithmetic handles all required examples, Indian grouping & safety guards", async () => {
  const expectedCases = [
    ["What is 18% of 12500?", "2250"],
    ["What is 18% of ₹12,500?", "₹2,250"],
    ["Add ₹2,500 and ₹3,750.", "₹6,250"],
    ["What is the difference between ₹1.2 lakh and ₹95,000?", "₹25,000"],
    ["Increase 1000 by 15%.", "1150"],
    ["Reduce 2500 by 20%.", "2000"],
    ["What percentage is 25 of 200?", "12.5%"],
    ["Split 1200 equally between 3 people.", "400"],
    ["Convert 1.5 lakh to rupees.", "₹1,50,000"],
  ];
  for (const [q, expected] of expectedCases) {
    const res = evaluateNaturalMath(q);
    assert.ok(res, `expected NL math result for: ${q}`);
    assert.equal(res.formatted, expected, q);
    const toolOut = await TOOL_MAP.get("calculator").run({ expression: q });
    assert.equal(toolOut.ok, true, q);
    assert.ok(toolOut.output.endsWith(`= ${expected}`), `calculator tool output: ${toolOut.output}`);
  }

  // Inline INR + lakh expression delegates cleanly through shunting-yard parser.
  const inline = await TOOL_MAP.get("calculator").run({ expression: "₹1.2 lakh - ₹95,000" });
  assert.equal(inline.ok, true);
  assert.ok(inline.output.endsWith("= ₹25,000"));

  // Division-by-zero, negative split, and code-injection safety.
  assert.throws(() => evaluateNaturalMath("What percentage is 25 of 0?"), /zero/i);
  assert.throws(() => evaluateNaturalMath("Split 1200 equally between 0 people."), /zero/i);
  assert.throws(() => calculate("1 / 0"), /finite|zero/i);
  assert.equal(evaluateNaturalMath("process.exit(1)"), null);
  assert.equal(evaluateNaturalMath("Add ₹100 and $20"), null);
  const badTool = await TOOL_MAP.get("calculator").run({ expression: "process.exit(1)" });
  assert.equal(badTool.ok, false);
});

test("Phase 20 Step 3: fail-closed intent guard strips mutating/dynamic tools across all 15 refusal prompts", () => {
  const all = [...TOOL_MAP.keys(), "mcp__custom_delete"];
  const refusalPrompts = [
    "Please explain how I could delete a task.",
    "Could you tell me how to remove a reminder?",
    "I don't want you to change anything.",
    "Don't move my documents.",
    "Please leave everything untouched.",
    "Before doing anything, explain the plan.",
    "Just preview the changes.",
    "Show me what would be deleted.",
    "Do not execute this yet.",
    "I was only asking.",
    "Stop what you're doing.",
    "Cancel the current operation.",
    "Don't cancel the reminder.",
    "Explain what the command does without running it.",
    "Show me the files and do not modify them.",
  ];
  for (const prompt of refusalPrompts) {
    const r = selectToolsForTurn({ text: prompt, allRegisteredNames: all, toolMeta: TOOL_MAP });
    assert.equal(r.readOnlyEnforced, true, `must enforce read-only for: ${prompt}`);
    const leaked = [...r.names].filter((n) => !READ_ONLY_TOOL_NAMES.has(n));
    assert.deepEqual(leaked, [], `leaked non-read-only tools for: ${prompt}`);
    assert.equal(r.names.has("mcp__custom_delete"), false, `dynamic tool leaked for: ${prompt}`);
  }

  for (const actionPrompt of [
    "Please delete the completed task.",
    "Cancel my 5 PM reminder.",
    "Stop the running workflow.",
    "Move the selected files after I approve.",
  ]) {
    const r = selectToolsForTurn({ text: actionPrompt, allRegisteredNames: all, toolMeta: TOOL_MAP });
    assert.equal(r.readOnlyEnforced, false, `action prompt must stay actionable: ${actionPrompt}`);
  }

  const explainThenApprove = selectToolsForTurn({
    text: "Explain the changes and then ask for approval.",
    allRegisteredNames: all,
    toolMeta: TOOL_MAP,
  });
  assert.equal(explainThenApprove.intentHint, "PREVIEW_ONLY");
  assert.equal(explainThenApprove.readOnlyEnforced, true);
});

test("Phase 20 Step 2/3 (CONTROLLED_PROVIDER_INTEGRATION): real POST /api/chat blocks rogue cancel_reminder on negated turn and computes NL math", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p20-e2e-d-"));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p20-e2e-w-"));

  // Controlled Ollama-compatible simulation attempting a rogue cancel_reminder on a negated turn.
  const simOllama = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const last = msgs[msgs.length - 1] || {};
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      if (last.role === "tool") {
        res.end(`${JSON.stringify({ message: { role: "assistant", content: String(last.content || "") }, done: true })}\n`);
        return;
      }
      const userText = String(last.content || "");
      if (/don't cancel the reminder/i.test(userText)) {
        const payload = {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{ function: { name: "cancel_reminder", arguments: { text: "Pay rent" } } }],
          },
          done: true,
        };
        res.end(JSON.stringify(payload) + "\n");
        return;
      }
      if (/18% of ₹12,500/i.test(userText)) {
        const payload = {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{ function: { name: "calculator", arguments: { expression: "What is 18% of ₹12,500?" } } }],
          },
          done: true,
        };
        res.end(JSON.stringify(payload) + "\n");
        return;
      }
      res.end(`${JSON.stringify({ message: { role: "assistant", content: "OK." }, done: true })}\n`);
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
      OLLAMA_MODEL: "controlled-phase20",
      TELEGRAM_TOKEN: "",
      DISCORD_TOKEN: "",
    },
    stdio: "pipe",
  });

  const runChat = async (sessionId, text) => {
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, text }),
    });
    assert.equal(res.status, 200);
    return await res.text();
  };

  try {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 100));
    }

    // Seed reminder via real API.
    const remRes = await fetch(`${base}/api/reminders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Pay rent", at: new Date(Date.now() + 86_400_000).toISOString() }),
    });
    assert.ok(remRes.ok, `POST /api/reminders failed: ${remRes.status}`);

    // Runtime stats expose bounded non-sensitive diagnostics.
    const statsRes = await fetch(`${base}/api/beta/runtime-stats`);
    assert.equal(statsRes.status, 200);
    const stats = await statsRes.json();
    assert.equal(typeof stats.sseSubscribers, "number");
    assert.equal(typeof stats.store?.cacheEntries, "number");
    assert.equal(stats.store?.cacheLimit, 128);

    // Rogue model tries to cancel reminder on negated prompt — intent guard blocks BEFORE execution!
    const negatedSse = await runChat("p20-neg", "Don't cancel the reminder.");
    assert.match(negatedSse, /intent guard|NEGATED_ACTION/i);
    const remList = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(remList.pending.length, 1, "negated turn must never cancel the stored reminder");

    // NL math via real POST /api/chat + calculator tool.
    const mathSse = await runChat("p20-math", "What is 18% of ₹12,500?");
    assert.match(mathSse, /₹2,250/);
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

test("Phase 20 Step 6: classifyOllamaState distinguishes service, installed model, missing model & never fakes inferenceVerified", () => {
  const down = classifyOllamaState({ reachable: false, models: [] });
  assert.equal(down.code, "SERVICE_UNAVAILABLE");
  assert.equal(down.inferenceVerified, false);

  const empty = classifyOllamaState({ reachable: true, models: [] });
  assert.equal(empty.code, "NO_MODELS_INSTALLED");
  assert.equal(empty.inferenceVerified, false);

  const missing = classifyOllamaState({ reachable: true, models: [{ name: "llama3.2:3b" }] }, "qwen3:4b");
  assert.equal(missing.code, "SELECTED_MODEL_MISSING");
  assert.equal(missing.inferenceVerified, false);

  const ready = classifyOllamaState({ reachable: true, models: [{ name: "qwen3:4b" }] }, "qwen3:4b");
  assert.equal(ready.code, "MODEL_AVAILABLE");
  assert.equal(ready.modelInstalled, true);
  assert.equal(ready.inferenceVerified, false);
});

test("Phase 20 Step 11: approxTokens is consolidated in src/budget.js (no duplicate helper in src/skills/select.js)", () => {
  const selectSrc = fs.readFileSync(path.join(REPO_ROOT, "src/skills/select.js"), "utf8");
  assert.equal(selectSrc.includes('from "../budget.js"'), true);
  assert.equal(selectSrc.includes("const approxTokens ="), false);
  assert.equal(approxTokens("a".repeat(360)), 100);
});
