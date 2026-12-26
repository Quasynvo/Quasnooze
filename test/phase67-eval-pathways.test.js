import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  callProductionChat,
  measureAsyncDuration,
  parseSseEvents,
  startIsolatedQuasnoozeServer,
} from "../scripts/evaluate-ai.js";

test("Phase 6.7 Defect 2: measureAsyncDuration reports real monotonic elapsed time (zero hardcoded latencyMs: 1)", async () => {
  const { value, elapsedMs } = await measureAsyncDuration(async () => {
    await new Promise((r) => setTimeout(r, 45));
    return "ok";
  });
  assert.equal(value, "ok");
  assert.equal(typeof elapsedMs, "number");
  assert.ok(elapsedMs >= 35, `Expected measured delay >= 35ms, got ${elapsedMs}ms`);

  // Verify scripts/evaluate-ai.js contains ZERO hardcoded `latencyMs: 1`
  const evalSrc = readFileSync("scripts/evaluate-ai.js", "utf8");
  assert.equal(/latencyMs\s*:\s*\d+/.test(evalSrc), false, "evaluate-ai.js must never hardcode numeric latencyMs");
  // Verify the FULL_APPLICATION execution block (excluding comments) NEVER calls runDirectOllamaPrompt()
  const fullAppIdx = evalSrc.indexOf("// FULL_APPLICATION: NEVER calls");
  assert.ok(fullAppIdx > 0, "must locate FULL_APPLICATION block");
  const fullAppCodeOnly = evalSrc.slice(fullAppIdx).replace(/\/\/.*$/gm, "");
  assert.equal(/runDirectOllamaPrompt\(/.test(fullAppCodeOnly), false, "FULL_APPLICATION branch must never fall through to runDirectOllamaPrompt()");
});

test("Phase 6.7 Defect 1: FULL_APPLICATION traverses real isolated Quasnooze HTTP server & POST /api/chat provider boundary", async () => {
  const server = await startIsolatedQuasnoozeServer({ ollamaUrl: "http://127.0.0.1:1", model: "qwen3:4b" });
  try {
    assert.ok(server.startupMs > 0, "server startupMs must be genuinely measured");
    assert.ok(server.baseUrl.startsWith("http://127.0.0.1:"));

    // Real POST /api/chat SSE roundtrip — hits Quasnooze's production runAgent & provider boundary!
    const chat = await callProductionChat({
      baseUrl: server.baseUrl,
      text: "Explain recursion in one sentence.",
      sessionId: "p67-boundary-check",
      timeoutMs: 10_000,
    });
    assert.ok(chat.requestMs > 0, "chat requestMs must be genuinely measured");
    assert.ok(Array.isArray(chat.events) && chat.events.length >= 1, "POST /api/chat must emit real SSE events");

    // Verify SSE parser parses event + JSON payload cleanly
    const parsed = parseSseEvents('event: step\ndata: {"tool":"tasks_list"}\n\nevent: final\ndata: {"text":"Done","trace":[]}\n\n');
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].event, "step");
    assert.equal(parsed[0].data.tool, "tasks_list");
    assert.equal(parsed[1].data.text, "Done");

    // Verify HTTP /api/organize/plan preserves excludeExts end-to-end (Phase 6.7 real server fix!)
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const orgDir = mkdtempSync(join(server.workspaceDir, "http-excl-"));
    writeFileSync(join(orgDir, "a.pdf"), "PDF");
    writeFileSync(join(orgDir, "b.png"), "PNG");

    const fRes = await fetch(`${server.baseUrl}/api/organize/folders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: orgDir, label: "HttpExcl" }),
    });
    assert.equal(fRes.status, 201);
    const { folder } = await fRes.json();

    const pRes = await fetch(`${server.baseUrl}/api/organize/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folderId: folder.id, strategy: "category", excludeExts: [".PDF"] }),
    });
    assert.equal(pRes.status, 200);
    const plan = await pRes.json();
    assert.deepEqual(plan.excludeExts, [".pdf"]);
    assert.equal(plan.operations.some((o) => o.currentName.endsWith(".pdf")), false, "HTTP /api/organize/plan must enforce excludeExts");
    assert.equal(plan.operations.some((o) => o.currentName === "b.png"), true);
  } finally {
    await server.stop();
  }
});
