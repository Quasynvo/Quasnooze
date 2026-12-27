/**
 * Resumable event streams, idempotent turn submission, and channel delivery
 * deduplication (issue #321).
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Script, createContext } from "node:vm";

import {
  createTurnStreamStore,
  createDeliveryDedupe,
  parseEventId,
  normalizeIdempotencyKey,
} from "../src/event-stream.js";
import { routeMessage, clearChannelDeliveryDedupe } from "../src/channels/router.js";
import { config } from "../src/config.js";
import { brain } from "../src/brain.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

function parseSseFrames(raw) {
  const out = [];
  for (const chunk of String(raw || "").split(/\r?\n\r?\n/)) {
    if (!chunk.trim()) continue;
    let id = null;
    let event = "message";
    const dataLines = [];
    for (const line of chunk.split(/\r?\n/)) {
      if (line.startsWith("id:")) id = line.slice(3).trim();
      else if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    if (!dataLines.length) continue;
    out.push({ id, event, data: JSON.parse(dataLines.join("\n")) });
  }
  return out;
}

test("parseEventId and normalizeIdempotencyKey validate strictly", () => {
  assert.deepEqual(parseEventId("abc123:1"), { turnId: "abc123", seq: 1 });
  assert.deepEqual(parseEventId("turn_a-b:42"), { turnId: "turn_a-b", seq: 42 });
  assert.equal(parseEventId("abc123:0"), null);
  assert.equal(parseEventId("abc123:-1"), null);
  assert.equal(parseEventId("no-colon"), null);
  assert.equal(parseEventId("a:b:1"), null);

  assert.equal(normalizeIdempotencyKey("  key-123  "), "key-123");
  assert.equal(normalizeIdempotencyKey(""), null);
  assert.equal(normalizeIdempotencyKey("has space"), null);
  assert.equal(normalizeIdempotencyKey("x".repeat(129)), null);
});

test("replay buffer enforces count and age bounds with explicit evicted signal", () => {
  let clock = 1_000;
  const store = createTurnStreamStore({
    maxEvents: 3,
    maxAgeMs: 5_000,
    maxTurns: 4,
    idempotencyTtlMs: 10_000,
    now: () => clock,
    makeTurnId: () => "turn1",
  });

  const turn = store.createTurn({ sessionId: "s1", resumable: true, idempotencyKey: "k1" });
  const ids = [];
  for (let i = 1; i <= 5; i++) {
    ids.push(turn.emit("step", { type: "delta", text: `tok-${i}` }).id);
    clock += 100;
  }
  assert.deepEqual(ids, ["turn1:1", "turn1:2", "turn1:3", "turn1:4", "turn1:5"]);

  // seq 2 is right before the oldest kept event (seq 3): zero gap!
  const exact = store.replay("s1", "turn1:2");
  assert.equal(exact.status, "ok");
  assert.deepEqual(exact.events.map((e) => e.id), ["turn1:3", "turn1:4", "turn1:5"]);

  // seq 1 missed seq 2 (already evicted by count bound): must signal evicted!
  const evictedCount = store.replay("s1", "turn1:1");
  assert.equal(evictedCount.status, "evicted");
  assert.equal(evictedCount.evictedBeforeSeq, 3);
  assert.deepEqual(evictedCount.events.map((e) => e.id), ["turn1:3", "turn1:4", "turn1:5"]);

  // Advance clock past maxAgeMs: events 3..5 expire too; seq 2 missed them.
  clock += 6_000;
  const evictedAge = store.replay("s1", "turn1:2");
  assert.equal(evictedAge.status, "evicted");
  assert.equal(evictedAge.evictedBeforeSeq, 6);
  assert.equal(evictedAge.events.length, 0);

  // A client already caught up to seq 5 sees ok with 0 remaining events.
  const caughtUp = store.replay("s1", "turn1:5");
  assert.equal(caughtUp.status, "ok");
  assert.equal(caughtUp.events.length, 0);

  // Next seq after eviction is strictly monotonic (never reused).
  const afterEvict = turn.emit("final", { text: "done" });
  assert.equal(afterEvict.id, "turn1:6");
});

test("replay, idempotency, and cancel are strictly isolated across concurrent sessions", () => {
  let seq = 0;
  const store = createTurnStreamStore({
    makeTurnId: () => `t${++seq}`,
    maxTurns: 4,
  });

  // Same Idempotency-Key in two different sessions must create two distinct turns.
  const a = store.acquireTurn({ sessionId: "session-A", idempotencyKey: "same-key" });
  const b = store.acquireTurn({ sessionId: "session-B", idempotencyKey: "same-key" });
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, false);
  assert.notEqual(a.turn.turnId, b.turn.turnId);

  const aEv = a.turn.emit("step", { type: "delta", text: "secret-A" });
  b.turn.emit("step", { type: "delta", text: "secret-B" });

  // Session B can never replay or inspect Session A's turn.
  assert.equal(store.getTurn("session-B", a.turn.turnId), null);
  const cross = store.replay("session-B", aEv.id);
  assert.equal(cross.status, "not_found");
  assert.equal(cross.events.length, 0);

  // Session B can never cancel Session A's turn.
  assert.equal(store.cancelTurn("session-B", a.turn.turnId).ok, false);
  assert.equal(a.turn.abortController.signal.aborted, false);

  // Repeating inside Session A returns the exact same turn.
  const dupA = store.acquireTurn({ sessionId: "session-A", idempotencyKey: "same-key" });
  assert.equal(dupA.duplicate, true);
  assert.equal(dupA.turn.turnId, a.turn.turnId);
});

test("createDeliveryDedupe scopes by (channel, sessionId, messageId) and respects TTL", () => {
  let clock = 10_000;
  const d = createDeliveryDedupe({ ttlMs: 5_000, maxEntries: 3, now: () => clock });
  const first = d.claim("telegram", "telegram-1", "msg-99");
  assert.equal(first.duplicate, false);
  assert.equal(d.claim("telegram", "telegram-1", "msg-99").duplicate, true);
  assert.equal(d.claim("telegram", "telegram-2", "msg-99").duplicate, false);
  assert.equal(d.claim("discord", "telegram-1", "msg-99").duplicate, false);
  d.complete(first.key);
  assert.equal(d.claim("telegram", "telegram-1", "msg-99").duplicate, true);
  clock += 5_001;
  assert.equal(d.claim("telegram", "telegram-1", "msg-99").duplicate, false);
});

test("routeMessage deduplicates retried channel deliveries without running tools twice", async () => {
  clearChannelDeliveryDedupe();
  const prevProvider = brain.active;
  let calls = 0;
  const prevChat = brain.chat;
  brain.chat = async (_messages, opts = {}) => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 30));
    if (opts.onDelta) opts.onDelta("single answer");
    return { text: "single answer", toolCalls: [] };
  };

  try {
    const replies = [];
    const req = {
      channel: "telegram",
      sessionId: "tg-dedupe-test",
      target: "tg-dedupe-test",
      text: "summarize how resumable event streams work",
      messageId: "upd-42",
      send: async (t) => replies.push(t),
    };
    const [r1, r2] = await Promise.all([routeMessage(req), routeMessage(req)]);
    const r3 = await routeMessage(req);

    assert.equal(r1.handled, true);
    assert.equal(r2.duplicate, true);
    assert.equal(r3.duplicate, true);
    assert.equal(calls, 1, "agent/model must run exactly once for retried delivery");
    assert.equal(replies.length, 1, "channel must send exactly one reply");
  } finally {
    brain.chat = prevChat;
    assert.deepEqual(brain.active, prevProvider);
    clearChannelDeliveryDedupe();
  }
});

test("real HTTP server: socket killed mid-turn resumes via Last-Event-ID with exactly one receipt and isolates sessions", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "qz-sse-data-"));
  const wsDir = mkdtempSync(join(tmpdir(), "qz-sse-ws-"));

  // Fake local Ollama server that streams chunks slowly and supports one tool call
  // so we can assert exact-once tool execution + receipt count on idempotent resend.
  let llmRequests = 0;
  const fakeOllama = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");

    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "qwen3:4b" }] }));
      return;
    }

    if (req.url === "/api/chat") {
      llmRequests += 1;
      const messages = body.messages || [];
      const hasToolResult = messages.some((m) => m.role === "tool");
      res.writeHead(200, { "content-type": "application/x-ndjson" });

      if (!hasToolResult && llmRequests === 1) {
        // First round: invoke write_file so a real file + receipt is created.
        res.write(JSON.stringify({
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{ function: { name: "write_file", arguments: { path: "once.txt", content: "exact-once" } } }],
          },
          done: true,
        }) + "\n");
        res.end();
        return;
      }

      // Stream tokens with a pause so the client destroys the socket mid-turn.
      const tokens = ["First ", "chunk, ", "second ", "chunk, ", "final token."];
      for (let i = 0; i < tokens.length; i++) {
        res.write(JSON.stringify({ message: { role: "assistant", content: tokens[i] }, done: false }) + "\n");
        if (i === 0) await new Promise((r) => setTimeout(r, 220));
        else await new Promise((r) => setTimeout(r, 25));
      }
      res.write(JSON.stringify({ message: { role: "assistant", content: "" }, done: true }) + "\n");
      res.end();
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise((r) => fakeOllama.listen(0, "127.0.0.1", r));
  const ollamaPort = fakeOllama.address().port;
  const serverPort = 8200 + Math.floor(Math.random() * 150);
  const base = `http://127.0.0.1:${serverPort}`;

  const child = spawn(process.execPath, [join(root, "src", "index.js")], {
    cwd: root,
    env: {
      ...process.env,
      LLM_PROVIDER: "ollama",
      OLLAMA_URL: `http://127.0.0.1:${ollamaPort}`,
      OLLAMA_MODEL: "qwen3:4b",
      QUASNOOZE_KEY: "",
      PINCH_KEY: "",
      QUASNOOZE_AUTO: "low",
      PINCH_PORT: String(serverPort),
      PINCH_HOST: "127.0.0.1",
      PINCH_DATA: dataDir,
      PINCH_WORKSPACE: wsDir,
      TELEGRAM_TOKEN: "",
      WHISPER_URL: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.resume();
  child.stderr.resume();

  try {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        const h = await fetch(`${base}/api/health`);
        if (h.ok) break;
      } catch { /* retrying */ }
      await new Promise((r) => setTimeout(r, 120));
    }

    // 1) Start turn with Idempotency-Key, capture the first event id, then DESTROY the TCP socket mid-turn.
    const firstPart = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ sessionId: "sess-a", text: "write once.txt with exact-once and reply" });
      const req = http.request(`${base}/api/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(payload),
          "idempotency-key": "idem-midturn-1",
        },
      }, (res) => {
        const turnId = res.headers["x-turn-id"];
        let buf = "";
        let done = false;
        res.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          const frames = parseSseFrames(buf);
          const withId = frames.filter((f) => f.id);
          if (!done && withId.length >= 1) {
            done = true;
            res.destroy();
            req.destroy();
            resolve({ turnId, frames: withId });
          }
        });
        res.on("end", () => {
          if (!done) resolve({ turnId, frames: parseSseFrames(buf) });
        });
        res.on("error", (err) => {
          if (!done) reject(err);
        });
      });
      req.on("error", (err) => {
        if (err.code !== "ECONNRESET") reject(err);
      });
      req.write(payload);
      req.end();
    });

    assert.ok(firstPart.turnId, "POST /api/chat must return x-turn-id");
    assert.ok(firstPart.frames.length >= 1, "must receive at least one event before disconnect");
    const lastSeenId = firstPart.frames.at(-1).id;
    assert.match(lastSeenId, new RegExp(`^${firstPart.turnId}:\\d+$`));

    // Wait briefly so the turn continues running on the server after the socket dropped.
    await new Promise((r) => setTimeout(r, 450));

    // 2) Cross-session isolation check over real HTTP.
    const crossRes = await fetch(`${base}/api/chat/stream?turnId=${encodeURIComponent(firstPart.turnId)}&sessionId=sess-b`, {
      headers: { "Last-Event-ID": lastSeenId },
    });
    assert.equal(crossRes.status, 404, "another session must never replay sess-a's events");
    await crossRes.text();

    // 3) Resume with Last-Event-ID on the owning session. Answer any pending approval
    //    over real HTTP as it arrives, so write_file runs once under full approval gating.
    const resumeRes = await fetch(`${base}/api/chat/stream?turnId=${encodeURIComponent(firstPart.turnId)}&sessionId=sess-a`, {
      headers: { "Last-Event-ID": lastSeenId },
    });
    assert.equal(resumeRes.status, 200);
    const reader = resumeRes.body.getReader();
    const decoder = new TextDecoder();
    let resumeBuf = "";
    const approvedIds = new Set();
    const maybeApprove = async (raw) => {
      for (const f of parseSseFrames(raw)) {
        if (f.event === "step" && f.data?.type === "approval" && !approvedIds.has(f.data.id)) {
          approvedIds.add(f.data.id);
          await fetch(`${base}/api/approve`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: f.data.id, allowed: true }),
          });
        }
      }
    };
    // Also check if the approval already arrived in firstPart before disconnect.
    for (const f of firstPart.frames) {
      if (f.event === "step" && f.data?.type === "approval" && !approvedIds.has(f.data.id)) {
        approvedIds.add(f.data.id);
        await fetch(`${base}/api/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: f.data.id, allowed: true }),
        });
      }
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resumeBuf += decoder.decode(value, { stream: true });
      await maybeApprove(resumeBuf);
    }
    const resumedFrames = parseSseFrames(resumeBuf);
    assert.ok(resumedFrames.length >= 1, "resume must deliver remaining events");

    // 4) Combine both halves and verify every event ID is strictly monotonic and unique.
    const allFrames = [...firstPart.frames, ...resumedFrames];
    const allIds = allFrames.map((f) => f.id);
    assert.equal(new Set(allIds).size, allIds.length, "reconnected stream must never duplicate an event");
    const seqs = allIds.map((id) => parseEventId(id).seq);
    for (let i = 1; i < seqs.length; i++) {
      assert.equal(seqs[i], seqs[i - 1] + 1, "sequence must be contiguous with no gaps or duplicates");
    }
    const finalFrame = allFrames.find((f) => f.event === "final");
    assert.ok(finalFrame, "resumed turn must deliver final event");
    assert.match(finalFrame.data.text, /First chunk, second chunk, final token\./);

    // 5) Re-send the exact same message with the exact same Idempotency-Key.
    const llmCountBeforeResend = llmRequests;
    const dupRes = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "idem-midturn-1",
      },
      body: JSON.stringify({ sessionId: "sess-a", text: "write once.txt with exact-once and reply" }),
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.headers.get("x-idempotent-replay"), "true");
    assert.equal(dupRes.headers.get("x-turn-id"), firstPart.turnId);
    const dupFrames = parseSseFrames(await dupRes.text());
    const dupFinal = dupFrames.find((f) => f.event === "final");
    assert.ok(dupFinal, "idempotent resend must return the completed final frame");
    assert.equal(llmRequests, llmCountBeforeResend, "idempotent resend must never invoke the model a second time");
    assert.equal(existsSync(join(wsDir, "once.txt")), true);
    assert.equal(readFileSync(join(wsDir, "once.txt"), "utf8"), "exact-once");
    assert.ok(finalFrame.data.receiptSummary, "final event must carry receiptSummary");
    assert.equal(finalFrame.data.receiptSummary.requested, 1, "exactly one operation requested");
    assert.equal(finalFrame.data.receiptSummary.applied, 1, "exactly one operation applied");
    assert.equal(finalFrame.data.receiptSummary.failed, 0, "zero failed operations");
    assert.deepEqual(dupFinal.data.receiptSummary, finalFrame.data.receiptSummary);
  } finally {
    try { child.kill("SIGKILL"); } catch { /* ignore */ }
    try { fakeOllama.closeAllConnections?.(); } catch { /* ignore */ }
    await new Promise((r) => fakeOllama.close(r));
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(wsDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test("app-shell QuasnoozeStream reconnects with exponential backoff, deduplicates, and reports eviction", async () => {
  const src = readFileSync(join(root, "public", "app-shell.js"), "utf8");
  const sandbox = {
    window: { location: { pathname: "/index.html", search: "" }, localStorage: { getItem: () => null, setItem: () => {} } },
    document: {
      readyState: "complete",
      hidden: false,
      documentElement: { setAttribute() {}, getAttribute: () => "dark" },
      addEventListener() {},
      getElementById: () => null,
      querySelector: () => null,
      body: { insertBefore() {}, classList: { remove() {}, add() {} }, firstChild: null },
      createElement: () => ({ setAttribute() {}, appendChild() {}, append() {}, addEventListener() {}, classList: { toggle() {} }, style: {} }),
    },
    crypto: globalThis.crypto,
    TextDecoder,
    Response,
    Headers,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  createContext(sandbox);
  new Script(src, { filename: "public/app-shell.js" }).runInContext(sandbox);

  const S = sandbox.QuasnoozeStream;
  assert.ok(S, "QuasnoozeStream must be exposed by app-shell.js");
  assert.equal(S.reconnectDelayMs(0), 250);
  assert.equal(S.reconnectDelayMs(1), 500);
  assert.equal(S.reconnectDelayMs(2), 1000);
  assert.equal(S.reconnectDelayMs(5), 4000);

  // Simulate dropped initial POST stream followed by overlapping replay on GET resume.
  const calls = [];
  const sleeps = [];
  const framesSeen = [];
  let reconnects = 0;
  let evictedCount = 0;
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    if (calls.length === 1) {
      const partial = `id: tx1:1\nevent: step\ndata: {"type":"delta","text":"Hel"}\n\n`;
      return new Response(partial, { status: 200, headers: { "content-type": "text/event-stream", "x-turn-id": "tx1" } });
    }
    // Second call replays tx1:1 (duplicate!) plus tx1:2 and final tx1:3.
    const rest =
      `id: tx1:1\nevent: step\ndata: {"type":"delta","text":"Hel"}\n\n` +
      `id: tx1:2\nevent: step\ndata: {"type":"delta","text":"lo"}\n\n` +
      `id: tx1:3\nevent: final\ndata: {"text":"Hello"}\n\n`;
    return new Response(rest, { status: 200, headers: { "content-type": "text/event-stream", "x-turn-id": "tx1" } });
  };

  await S.streamWithReconnect({
    url: "/api/chat",
    resumeUrl: "/api/chat/stream",
    sessionId: "s-ui",
    headers: { "content-type": "application/json" },
    body: { text: "hi" },
    idempotencyKey: "k-ui-1",
    fetchImpl: mockFetch,
    sleepImpl: async (ms) => { sleeps.push(ms); },
    onReconnect: () => { reconnects += 1; },
    onEvicted: () => { evictedCount += 1; },
    onFrame: (f) => framesSeen.push(f),
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["Idempotency-Key"], "k-ui-1");
  assert.equal(calls[1].method, "GET");
  assert.equal(calls[1].headers["Last-Event-ID"], "tx1:1");
  assert.deepEqual(sleeps, [250]);
  assert.equal(reconnects, 1);
  assert.equal(evictedCount, 0);
  assert.deepEqual(framesSeen.map((f) => f.id), ["tx1:1", "tx1:2", "tx1:3"]);

  // Explicit 410 evicted response notifies onEvicted instead of silence.
  let gotEvicted = false;
  await S.streamWithReconnect({
    url: "/api/chat",
    fetchImpl: async () => new Response("{}", { status: 410 }),
    onEvicted: () => { gotEvicted = true; },
  });
  assert.equal(gotEvicted, true);

  // Panel HTML still parses cleanly and carries the #321 wiring.
  const indexHtml = readFileSync(join(root, "public", "index.html"), "utf8");
  const panelSrc = indexHtml.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
  assert.doesNotThrow(() => new Script(panelSrc, { filename: "public/index.html" }));
  assert.match(indexHtml, /Idempotency-Key/);
  assert.match(indexHtml, /reconnected — resuming/);
  assert.match(indexHtml, /\/api\/chat\/cancel/);
});
