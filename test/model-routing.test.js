/**
 * Model routing (#452): pure classification/planning tests plus deterministic
 * integration checks against a fake Ollama server — the selected model is
 * swapped per task kind, sensitive turns stay local, fallbacks are announced,
 * and downloads are never started by routing.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  TASK_KINDS,
  ENGINE_ROUTING_TABLE,
  engineForKind,
  classifyTask,
  modelSizeBillions,
  planModelCandidates,
  keepAliveForTier,
} from "../src/model-routing.js";

/* ── classification ─────────────────────────────────────────────────────── */

test("classifyTask routes timers and arithmetic to deterministic execution", () => {
  assert.equal(classifyTask({ text: "set a timer for 10 minutes" }).kind, TASK_KINDS.DETERMINISTIC);
  assert.equal(classifyTask({ text: "what is 12 * 8?" }).kind, TASK_KINDS.DETERMINISTIC);
  assert.equal(classifyTask({ text: "calculate 1,250 + 375" }).kind, TASK_KINDS.DETERMINISTIC);
});

test("classifyTask flags sensitive and document tasks before complexity", () => {
  assert.equal(classifyTask({ text: "Draft a note about my salary" }).kind, TASK_KINDS.SENSITIVE);
  assert.equal(classifyTask({ text: "Summarize the salary figures in report.pdf step by step" }).kind, TASK_KINDS.SENSITIVE);
  assert.equal(classifyTask({ text: "What does the invoice say about the due date?" }).kind, TASK_KINDS.DOCUMENT);
  assert.equal(classifyTask({ text: "anything at all", hasAttachments: true }).kind, TASK_KINDS.DOCUMENT);
});

test("classifyTask separates complex reasoning from simple conversation", () => {
  assert.equal(classifyTask({ text: "Analyze the trade-offs step by step" }).kind, TASK_KINDS.COMPLEX);
  assert.equal(classifyTask({ text: "x".repeat(800) }).kind, TASK_KINDS.COMPLEX);
  assert.equal(classifyTask({ text: "Why? How? When?" }).kind, TASK_KINDS.COMPLEX);
  assert.equal(classifyTask({ text: "Tell me an interesting fact about the moon" }).kind, TASK_KINDS.SIMPLE);
  assert.equal(classifyTask({ text: "" }).kind, TASK_KINDS.SIMPLE);
});

test("modelSizeBillions parses common Ollama tags and refuses unknowns", () => {
  assert.equal(modelSizeBillions("qwen3:8b"), 8);
  assert.equal(modelSizeBillions("qwen3:1.7b"), 1.7);
  assert.equal(modelSizeBillions("llama3.1:8b-instruct-q4_k_m"), 8);
  assert.equal(modelSizeBillions("mistral-7b-instruct"), 7);
  assert.equal(modelSizeBillions("qwen2.5-coder:7b"), 7);
  assert.equal(modelSizeBillions("phi3:mini"), null);
  assert.equal(modelSizeBillions("text-only:latest"), null);
  assert.equal(modelSizeBillions("gpt-4o-mini"), null);
});

test("every issue task kind has an engine row; wake/dictation resolve via selection", () => {
  const kinds = ENGINE_ROUTING_TABLE.map((row) => row.kind).sort();
  assert.deepEqual(kinds, Object.values(TASK_KINDS).sort());
  assert.match(engineForKind(TASK_KINDS.WAKE_WORD, { wakeProvider: "openwakeword" }), /openwakeword/);
  assert.match(engineForKind(TASK_KINDS.DICTATION, { sttProvider: "local-whisper" }), /local-whisper/);
  assert.match(engineForKind(TASK_KINDS.SENSITIVE), /local-only/);
  assert.equal(engineForKind("nope"), null);
});

/* ── candidate planning ─────────────────────────────────────────────────── */

const OLLAMA_4B = { provider: "ollama", model: "qwen3:4b" };
const INSTALLED = ["qwen3:1.7b", "qwen3:4b", "qwen3:8b"];

test("complex tasks prefer the largest installed model, configured as fallback", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Analyze this step by step" }),
    configured: OLLAMA_4B,
    installedModels: INSTALLED,
  });
  assert.deepEqual(plan.candidates.map((c) => c.model), ["qwen3:8b", "qwen3:4b"]);
  assert.match(plan.planNotice, /complex task.*qwen3:8b.*remains qwen3:4b/);
  assert.equal(plan.localOnly, false);
});

test("simple tasks prefer the smallest suitable installed model", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Tell me a fact about the moon" }),
    configured: OLLAMA_4B,
    installedModels: INSTALLED,
  });
  assert.deepEqual(plan.candidates.map((c) => c.model), ["qwen3:1.7b", "qwen3:4b"]);
  assert.match(plan.planNotice, /simple task.*qwen3:1\.7b.*remains qwen3:4b/);
});

test("no swap when the preferred model is already the only installed one", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Analyze this step by step" }),
    configured: OLLAMA_4B,
    installedModels: ["qwen3:4b"],
  });
  assert.deepEqual(plan.candidates, [OLLAMA_4B]);
  assert.equal(plan.planNotice, null);
});

test("unknown health (null) never guesses a swap", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Analyze this step by step" }),
    configured: OLLAMA_4B,
    installedModels: null,
  });
  assert.deepEqual(plan.candidates, [OLLAMA_4B]);
  assert.equal(plan.planNotice, null);
});

test("a selected model that is not installed falls back locally, visibly, without downloading", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Hello there, general question" }),
    configured: OLLAMA_4B,
    installedModels: ["qwen3:1.7b", "qwen3:8b"],
  });
  assert.deepEqual(plan.candidates.map((c) => c.model), ["qwen3:1.7b"]);
  assert.match(plan.planNotice, /not installed.*No download was started.*first-answer/);
  assert.deepEqual(plan.reasons.includes("selected-not-installed"), true);
});

test("when nothing is installed the configured model still stands (provider error surfaces)", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Hello there" }),
    configured: OLLAMA_4B,
    installedModels: [],
  });
  assert.deepEqual(plan.candidates, [OLLAMA_4B]);
});

test("sensitive and document tasks are local-only even on a local provider", () => {
  const sensitive = planModelCandidates({
    classification: classifyTask({ text: "Draft a note about my salary" }),
    configured: OLLAMA_4B,
    installedModels: INSTALLED,
  });
  assert.equal(sensitive.localOnly, true);
  assert.deepEqual(sensitive.candidates, [OLLAMA_4B]);

  const doc = planModelCandidates({
    classification: classifyTask({ text: "What does the invoice say?" }),
    configured: OLLAMA_4B,
    installedModels: INSTALLED,
  });
  assert.equal(doc.localOnly, true);
  assert.deepEqual(doc.candidates.map((c) => c.model), ["qwen3:8b", "qwen3:4b"]);
});

test("cloud-selected sensitive/document tasks move to an installed local model", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Draft a note about my salary" }),
    configured: { provider: "openai", model: "gpt-4o-mini" },
    installedModels: INSTALLED,
  });
  assert.deepEqual(plan.candidates, [{ provider: "ollama", model: "qwen3:8b" }]);
  assert.equal(plan.localOnly, true);
  assert.match(plan.planNotice, /Keeping this sensitive task on this machine.*Nothing was downloaded/);
});

test("cloud-selected sensitive tasks with no local model stay put but say so", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Draft a note about my salary" }),
    configured: { provider: "openai", model: "gpt-4o-mini" },
    installedModels: [],
  });
  assert.deepEqual(plan.candidates, [{ provider: "openai", model: "gpt-4o-mini" }]);
  assert.match(plan.planNotice, /no local model is installed.*no download was started/);
});

test("ordinary cloud turns are untouched by routing", () => {
  const plan = planModelCandidates({
    classification: classifyTask({ text: "Analyze this step by step" }),
    configured: { provider: "openai", model: "gpt-4o-mini" },
    installedModels: INSTALLED,
  });
  assert.deepEqual(plan.candidates, [{ provider: "openai", model: "gpt-4o-mini" }]);
  assert.equal(plan.planNotice, null);
  assert.equal(plan.localOnly, false);
});

test("keepAliveForTier adapts residency to hardware tier and honors valid overrides", () => {
  assert.equal(keepAliveForTier("low"), "30m");
  assert.equal(keepAliveForTier("standard"), "10m");
  assert.equal(keepAliveForTier("high"), "5m");
  assert.equal(keepAliveForTier("low", "45m"), "45m");
  assert.equal(keepAliveForTier("low", 0), "0");
  assert.equal(keepAliveForTier("low", -1), "-1");
  assert.equal(keepAliveForTier("low", "soon"), "30m");
  assert.equal(keepAliveForTier("low", ""), "30m");
});

/* ── integration against a fake local server ────────────────────────────── */

const dataDir = mkdtempSync(join(tmpdir(), "quasnooze-model-routing-"));
const workspace = join(dataDir, "workspace");
const localRequests = [];
const cloudRequests = [];
const failModels = new Set();
const installed = ["qwen3:1.7b", "qwen3:4b", "qwen3:8b"];

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

const modelServer = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/api/tags") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ models: installed.map((name) => ({ name })) }));
    return;
  }
  if (req.method === "POST" && req.url === "/api/chat") {
    const body = await readJson(req);
    localRequests.push(body);
    if (failModels.has(body.model)) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: `${body.model} exploded` }));
      return;
    }
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.end(JSON.stringify({ message: { role: "assistant", content: `ok:${body.model}` }, done: true }) + "\n");
    return;
  }
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    const body = await readJson(req);
    cloudRequests.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "cloud answer" } }] }));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
const modelBase = `http://127.0.0.1:${modelServer.address().port}`;

process.env.PINCH_DATA = join(dataDir, "state");
process.env.PINCH_WORKSPACE = workspace;
process.env.PINCH_KEY = "";
process.env.LLM_PROVIDER = "ollama";
process.env.OLLAMA_MODEL = "qwen3:4b";
process.env.OLLAMA_URL = modelBase;
process.env.LLM_FALLBACK = "";
process.env.OPENAI_API_KEY = "routing-test-key";
process.env.OPENAI_BASE_URL = `${modelBase}/v1`;

const { brain } = await import("../src/brain.js");
const { runAgent } = await import("../src/agent.js");

after(() => {
  modelServer.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test("brain.chat walks modelCandidates and composes a visible fallback notice", async () => {
  failModels.add("qwen3:8b");
  try {
    const out = await brain.chat(
      [{ role: "user", content: "hi" }],
      {
        selection: { provider: "ollama", model: "qwen3:4b" },
        modelCandidates: [
          { provider: "ollama", model: "qwen3:8b" },
          { provider: "ollama", model: "qwen3:4b" },
        ],
      },
    );
    assert.equal(out.degraded, true);
    assert.deepEqual(out.answeredBy, { provider: "ollama", model: "qwen3:4b" });
    assert.match(out.routeNotice, /ollama\/qwen3:8b did not answer \(UPSTREAM_BROKEN\); ollama\/qwen3:4b answered instead/);
    assert.match(out.content, /ok:qwen3:4b/);
  } finally {
    failModels.delete("qwen3:8b");
  }
});

test("brain.chat without a swap reports no notice and sends keep_alive", async () => {
  const before = localRequests.length;
  const out = await brain.chat([{ role: "user", content: "hi" }], {
    selection: { provider: "ollama", model: "qwen3:4b" },
  });
  assert.equal(out.degraded, false);
  assert.equal(out.routeNotice, null);
  const sent = localRequests.slice(before);
  assert.ok(sent.length >= 1);
  for (const body of sent) assert.match(String(body.keep_alive), /^\d+m$/);
});

test("agent routes a complex turn to the largest installed model and says so", async () => {
  const before = localRequests.length;
  const events = [];
  const result = await runAgent({
    sessionId: "routing-complex",
    text: "Analyze the trade-offs of solar versus diesel generators step by step",
    onEvent: (event) => events.push(event),
  });
  assert.equal(result.error, null);
  assert.equal(localRequests[before].model, "qwen3:8b");
  assert.ok(events.some((e) => e.type === "status" && /Routing this complex task.*qwen3:8b/.test(e.message || "")));
  assert.match(result.text, /ok:qwen3:8b/);
});

test("agent routes a simple turn to the smallest suitable installed model", async () => {
  const before = localRequests.length;
  const result = await runAgent({
    sessionId: "routing-simple",
    text: "Tell me an interesting fact about the moon",
  });
  assert.equal(result.error, null);
  assert.equal(localRequests[before].model, "qwen3:1.7b");
  assert.match(result.text, /ok:qwen3:1\.7b/);
});

test("agent shows the fallback notice in the reply when the routed model fails", async () => {
  failModels.add("qwen3:8b");
  try {
    const result = await runAgent({
      sessionId: "routing-degraded",
      text: "Analyze the trade-offs of solar versus diesel generators step by step",
    });
    assert.equal(result.error, null);
    assert.match(result.text, /ok:qwen3:4b/);
    assert.match(result.text, /∿ ollama\/qwen3:8b did not answer.*ollama\/qwen3:4b answered instead/);
  } finally {
    failModels.delete("qwen3:8b");
  }
});

test("agent keeps a sensitive turn on this machine even when cloud is selected", async () => {
  await brain.setModel({ provider: "openai", model: "gpt-4o-mini" });
  try {
    const beforeLocal = localRequests.length;
    const beforeCloud = cloudRequests.length;
    const events = [];
    const result = await runAgent({
      sessionId: "routing-sensitive",
      text: "Draft a short note about my salary band for HR",
      onEvent: (event) => events.push(event),
    });
    assert.equal(result.error, null);
    assert.ok(localRequests.length > beforeLocal, "the turn must run on the local model");
    assert.equal(localRequests[beforeLocal].model, "qwen3:8b");
    assert.equal(cloudRequests.length, beforeCloud, "nothing sensitive may reach the cloud endpoint");
    assert.ok(events.some((e) => e.type === "status" && /Keeping this sensitive task on this machine/.test(e.message || "")));
  } finally {
    await brain.setModel({ provider: "ollama", model: "qwen3:4b" });
  }
});

/* ── wiring pins ────────────────────────────────────────────────────────── */

test("wiring: config toggles, brain payload, and agent routing hooks exist", async () => {
  const { readFileSync } = await import("node:fs");
  const config = readFileSync(new URL("../src/config.js", import.meta.url), "utf8");
  assert.match(config, /PINCH_MODEL_ROUTING/);
  assert.match(config, /PINCH_KEEP_ALIVE/);
  const brainSrc = readFileSync(new URL("../src/brain.js", import.meta.url), "utf8");
  assert.match(brainSrc, /keep_alive: keepAliveForTier\(adaptive\.tier/);
  assert.match(brainSrc, /async installedOllamaModels\(\)/);
  assert.match(brainSrc, /modelCandidates/);
  const agentSrc = readFileSync(new URL("../src/agent.js", import.meta.url), "utf8");
  assert.match(agentSrc, /planModelCandidates/);
  assert.match(agentSrc, /turnRouteNotice/);
});
