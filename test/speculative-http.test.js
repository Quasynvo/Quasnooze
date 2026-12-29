import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(".");

test("speculative HTTP preview is redacted and settles through the real chat route", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qn-spec-http-test-"));
  const port = 23000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [join(ROOT, "src/index.js")], {
    env: {
      ...process.env,
      LLM_PROVIDER: "mock",
      PINCH_KEY: "",
      PINCH_PORT: String(port),
      PINCH_HOME: tmp,
      PINCH_DATA: join(tmp, "data"),
      PINCH_WORKSPACE: tmp,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${port}`;
  const post = async (path, body) => {
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };
  try {
    let up = false;
    for (let i = 0; i < 50; i += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      try {
        const response = await fetch(`${base}/api/voice/stream`);
        if (response.ok) { up = true; break; }
      } catch { /* server is still starting */ }
    }
    assert.ok(up, "server must start");
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.speculativePrefetch, true);

    const low = await post("/api/voice/speculative", {
      sessionId: "http-spec", text: "what is the weather?", confidence: 0.2,
    });
    assert.equal(low.status, 202);
    assert.equal(JSON.parse(low.text).reason, "confidence-too-low");

    const action = await post("/api/voice/speculative", {
      sessionId: "http-spec", text: "run echo should-not-run", confidence: 0.95,
    });
    assert.equal(JSON.parse(action.text).reason, "action-turn");

    const preview = await post("/api/voice/speculative", {
      sessionId: "http-spec", text: "what is the weather?", confidence: 0.95,
    });
    assert.equal(preview.status, 202);
    const previewBody = JSON.parse(preview.text);
    assert.equal(previewBody.accepted, true);
    assert.ok(previewBody.id);
    assert.doesNotMatch(preview.text, /mock brain|what is the weather/i, "preview response must not leak the guess");

    const wrongSessionCancel = await post("/api/voice/speculative/cancel", {
      sessionId: "another-session", id: previewBody.id,
    });
    assert.equal(JSON.parse(wrongSessionCancel.text).discarded, false);
    const cancel = await post("/api/voice/speculative/cancel", {
      sessionId: "http-spec", id: previewBody.id,
    });
    assert.equal(JSON.parse(cancel.text).discarded, true);

    const secondPreview = await post("/api/voice/speculative", {
      sessionId: "http-spec", text: "what is the weather?", confidence: 0.95,
    });
    const secondPreviewBody = JSON.parse(secondPreview.text);
    assert.equal(secondPreviewBody.accepted, true);
    const final = await post("/api/chat", {
      sessionId: "http-spec", text: "what is the weather?", confidence: 0.95, speculativeId: secondPreviewBody.id,
    });
    assert.equal(final.status, 200);
    assert.match(final.text, /event: final/);

    const telemetry = readFileSync(join(tmp, "data", "telemetry.ndjson"), "utf8")
      .trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    assert.ok(telemetry.some((event) => event.kind === "speculative" && event.speculativeStarted === 1));
    assert.ok(telemetry.some((event) => event.kind === "speculative" && event.speculativeAdopted === 1));
    assert.ok(telemetry.every((event) => !("text" in event) && !("content" in event)), "telemetry must not contain a transcript or answer");
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolveExit) => setTimeout(resolveExit, 150));
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("disabled speculative mode leaves the ordinary chat path untouched", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qn-spec-disabled-test-"));
  const port = 24000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [join(ROOT, "src/index.js")], {
    env: {
      ...process.env,
      LLM_PROVIDER: "mock",
      PINCH_KEY: "",
      PINCH_PORT: String(port),
      PINCH_HOME: tmp,
      PINCH_DATA: join(tmp, "data"),
      PINCH_WORKSPACE: tmp,
      PINCH_SPECULATIVE_PREFETCH: "off",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const base = `http://127.0.0.1:${port}`;
  const post = async (path, body) => {
    const response = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };
  try {
    let up = false;
    for (let i = 0; i < 50; i += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      try {
        const response = await fetch(`${base}/api/health`);
        if (response.ok) { up = true; break; }
      } catch { /* server is still starting */ }
    }
    assert.ok(up, "disabled-mode server must start");
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.speculativePrefetch, false);
    const preview = await post("/api/voice/speculative", {
      sessionId: "disabled-spec", text: "what is the weather?", confidence: 0.95,
    });
    assert.equal(preview.status, 202);
    assert.deepEqual(JSON.parse(preview.text), { accepted: false, reason: "disabled" });
    assert.equal(existsSync(join(tmp, "data", "sessions", "disabled-spec.json")), false, "a disabled preview must not even load/create a session");

    const chat = await post("/api/chat", { sessionId: "disabled-spec", text: "what is the weather?" });
    assert.equal(chat.status, 200);
    assert.match(chat.text, /event: final/);
    const telemetry = readFileSync(join(tmp, "data", "telemetry.ndjson"), "utf8");
    assert.doesNotMatch(telemetry, /speculativeStarted/);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolveExit) => setTimeout(resolveExit, 150));
    rmSync(tmp, { recursive: true, force: true });
  }
});
