import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  runFirstAnswerFlow,
  ollamaCompletion,
  formatFirstAnswerReport,
  deviceInfo,
  FIRST_ANSWER_SAMPLE,
  FIRST_ANSWER_STATUSES,
} from "../src/first-answer.js";

const SETTINGS = { provider: "ollama", url: "http://127.0.0.1:11434", model: "qwen3:4b" };

function harness(overrides = {}) {
  const calls = { probe: 0, confirm: 0, pull: 0, complete: 0, events: [] };
  let clock = 1_000;
  const deps = {
    settings: { ...SETTINGS },
    estimate: "~2.5 GB download",
    now: () => clock,
    probe: async () => { calls.probe++; return { ok: true, models: ["qwen3:4b"] }; },
    confirmDownload: async () => { calls.confirm++; return true; },
    pull: async () => { calls.pull++; clock += 500; },
    complete: async () => { calls.complete++; clock += 250; return "quasi-ok"; },
    onEvent: (e) => calls.events.push(e.type),
    ...overrides,
  };
  return { calls, deps, advance: (ms) => { clock += ms; } };
}

test("cached model: verified ready without consent prompt or download", async () => {
  const { calls, deps } = harness();
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, FIRST_ANSWER_STATUSES.READY);
  assert.equal(result.cached, true);
  assert.equal(result.timings.downloadMs, null);
  assert.equal(result.timings.completionMs, 250);
  assert.equal(calls.confirm, 0);
  assert.equal(calls.pull, 0);
  assert.equal(result.sample.prompt, FIRST_ANSWER_SAMPLE.prompt);
  assert.match(result.sample.reply, /quasi-ok/);
});

test("probe object shape (onboarding probeOllama) also detects the cached model", async () => {
  const { deps } = harness({
    probe: async () => ({ reachable: true, models: [{ name: "qwen3:4b", sizeBytes: 10 }] }),
  });
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, "ready");
  assert.equal(result.cached, true);
});

test("missing backend: backend-missing, nothing downloaded or completed", async () => {
  const { calls, deps } = harness({
    probe: async () => ({ ok: false, error: "ECONNREFUSED" }),
  });
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, FIRST_ANSWER_STATUSES.BACKEND_MISSING);
  assert.match(result.error, /ECONNREFUSED/);
  assert.equal(calls.confirm + calls.pull + calls.complete, 0);
  assert.equal(result.sample, null);
});

test("probe throwing counts as backend-missing, with the message kept", async () => {
  const { deps } = harness({ probe: async () => { throw new Error("dns exploded"); } });
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, "backend-missing");
  assert.match(result.error, /dns exploded/);
});

test("uncached model: consent, streamed pull, measured download, then completion", async () => {
  const { calls, deps } = harness({
    probe: async () => ({ ok: true, models: ["llama3.2:3b"] }),
  });
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, "ready");
  assert.equal(result.cached, false);
  assert.equal(result.timings.downloadMs, 500);
  assert.equal(result.timings.completionMs, 250);
  assert.deepEqual(calls.events, ["probing", "backend-reachable", "download-consent", "pulling", "pulled", "completing", "ready"]);
});

test("declined download: download-declined, no pull, no completion, settings untouched, retry works", async () => {
  const settings = { ...SETTINGS };
  const before = structuredClone(settings);
  const { calls, deps } = harness({
    settings,
    probe: async () => ({ ok: true, models: [] }),
    confirmDownload: async () => false,
  });
  const declined = await runFirstAnswerFlow(deps);
  assert.equal(declined.status, FIRST_ANSWER_STATUSES.DOWNLOAD_DECLINED);
  assert.equal(calls.pull, 0);
  assert.equal(calls.complete, 0);
  assert.deepEqual(settings, before);
  assert.equal(declined.settings, settings);

  // Retry with the exact same settings once the user agrees.
  const retry = await runFirstAnswerFlow(harness({
    settings,
    probe: async () => ({ ok: true, models: [] }),
  }).deps);
  assert.equal(retry.status, "ready");
  assert.deepEqual(settings, before);
});

test("interrupted pull: pull-failed with elapsed download time, completion never attempted", async () => {
  const { calls, deps } = harness({
    probe: async () => ({ ok: true, models: [] }),
    pull: async () => { calls.pull++; throw new Error("ollama pull exited with code 130 — re-running resumes"); },
  });
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, FIRST_ANSWER_STATUSES.PULL_FAILED);
  assert.match(result.error, /resumes/);
  assert.equal(result.timings.downloadMs, 0);
  assert.equal(calls.complete, 0);
  assert.equal(result.sample, null);
});

test("timeout: a silent model yields timeout status, not ready", async () => {
  const { deps } = harness({
    timeoutMs: 20,
    complete: (prompt, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });
  // Keep the event loop alive so the flow's (unref'd) deadline timer can fire.
  const keepAlive = setTimeout(() => {}, 1_000);
  try {
    const result = await runFirstAnswerFlow(deps);
    assert.equal(result.status, FIRST_ANSWER_STATUSES.TIMEOUT);
    assert.equal(result.sample, null);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("completion error: completion-failed with the provider's message", async () => {
  const { deps } = harness({
    complete: async () => { throw new Error("Ollama returned HTTP 404"); },
  });
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, "completion-failed");
  assert.match(result.error, /HTTP 404/);
});

test("wrong read-back: a reply without the token is completion-failed, never ready", async () => {
  const { deps } = harness({ complete: async () => "I would rather not." });
  const result = await runFirstAnswerFlow(deps);
  assert.equal(result.status, "completion-failed");
  assert.match(result.error, /read-back token/);
  assert.equal(result.sample.reply, "I would rather not.");
});

test("non-local providers are refused before any probe — mock cannot stand in", async () => {
  for (const provider of ["mock", "openai", "claude-code"]) {
    const { calls, deps } = harness({ settings: { ...SETTINGS, provider } });
    await assert.rejects(() => runFirstAnswerFlow(deps), /local-only/);
    assert.equal(calls.probe, 0);
  }
});

test("missing dependencies or model are programmer errors, raised as TypeError", async () => {
  const { deps } = harness();
  await assert.rejects(() => runFirstAnswerFlow({ ...deps, settings: null }), TypeError);
  await assert.rejects(() => runFirstAnswerFlow({ ...deps, settings: { provider: "ollama", url: SETTINGS.url } }), /model/);
  await assert.rejects(() => runFirstAnswerFlow({ ...deps, pull: undefined }), /pull/);
});

test("ollamaCompletion posts to /api/chat and returns the message content", async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { ok: true, status: 200, json: async () => ({ message: { content: "quasi-ok" } }) };
  };
  const reply = await ollamaCompletion({ url: "http://127.0.0.1:11434/", model: "qwen3:4b", prompt: "hi", fetchImpl });
  assert.equal(reply, "quasi-ok");
  assert.equal(seen.url, "http://127.0.0.1:11434/api/chat");
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, "qwen3:4b");
  assert.equal(body.messages[0].content, "hi");
  assert.equal(body.stream, false);
});

test("ollamaCompletion fails loudly on HTTP errors and empty replies", async () => {
  await assert.rejects(
    () => ollamaCompletion({ url: SETTINGS.url, model: "x", prompt: "p", fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }) }),
    /HTTP 500/,
  );
  await assert.rejects(
    () => ollamaCompletion({ url: SETTINGS.url, model: "x", prompt: "p", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ message: { content: "  " } }) }) }),
    /empty completion/,
  );
});

test("report prints read-back, timings and device details; failures say not ready", async () => {
  const device = { platform: "linux", arch: "x64", cpu: "Test CPU", cpuCount: 8, totalMemBytes: 16 * 1024 ** 3, node: "v22.0.0" };
  const ready = await runFirstAnswerFlow(harness({
    probe: async () => ({ ok: true, models: [] }),
  }).deps);
  const text = formatFirstAnswerReport(ready, device);
  assert.match(text, /ready \(verified completion/);
  assert.match(text, /model replied: "quasi-ok"/);
  assert.match(text, /download: 500 ms/);
  assert.match(text, /first response: 250 ms/);
  assert.match(text, /device: linux\/x64 · Test CPU \(8 logical CPUs\) · 16\.0 GB RAM · node v22\.0\.0/);

  const missing = await runFirstAnswerFlow(harness({ probe: async () => ({ ok: false, error: "down" }) }).deps);
  const failedText = formatFirstAnswerReport(missing, device);
  assert.match(failedText, /not ready \(backend-missing\)/);
  assert.match(failedText, /download: not downloaded/);
  assert.match(failedText, /detail: down/);
});

test("deviceInfo reports real host facts", () => {
  const info = deviceInfo();
  assert.equal(typeof info.platform, "string");
  assert.ok(info.totalMemBytes > 0);
  assert.ok(info.cpuCount >= 1);
  assert.match(info.node, /^v\d+/);
});

test("wiring: npm script, CLI refusal, and setup --local branch exist", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts["first-answer"], "node scripts/first-answer.js");
  assert.ok(pkg.files.includes("scripts/first-answer.js"));
  assert.ok(pkg.files.includes("src/"), "src/ is packed wholesale, carrying src/first-answer.js");

  const cli = readFileSync(new URL("../scripts/first-answer.js", import.meta.url), "utf8");
  assert.match(cli, /config\.llm\.provider !== "ollama"/);
  assert.match(cli, /process\.exit\(2\)/);
  assert.match(cli, /runFirstAnswerFlow/);

  const setup = readFileSync(new URL("../scripts/setup.js", import.meta.url), "utf8");
  assert.match(setup, /args\.includes\("--local"\)/);
  assert.match(setup, /async function setupLocal\(\)/);
  assert.match(setup, /FIRST_ANSWER_STATUSES\.READY/);
  assert.match(setup, /function writeEnvFile\(values\)/);
});
