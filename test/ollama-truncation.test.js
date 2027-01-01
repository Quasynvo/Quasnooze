/**
 * ollama-truncation.test.js — a length-capped reply is salvaged, not discarded.
 *
 * Reported from the desktop companion: saying "hi" (a social talk turn,
 * capped at a small token budget) surfaced only
 * "Model unavailable: the model reached its response token limit before
 * finishing" — the Ollama streaming path threw on done_reason "length"
 * and threw away the partial reply with it. The OpenAI transport already
 * salvages this case (partial text + a "cut short" note); these tests pin
 * the Ollama transport to the same behaviour:
 *
 *   - usable text + length  -> reply returned, marked truncated, noted
 *   - no text + length      -> still an error (nothing to show)
 *   - tool calls + length   -> still an error (never run a partial call)
 *   - clean stop            -> untouched, no note
 *
 * Loopback fake Ollama only; no real model, no network beyond 127.0.0.1.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

process.env.PINCH_WORKSPACE = mkdtempSync(join(tmpdir(), "qn-trunc-ws-"));
process.env.PINCH_DATA = mkdtempSync(join(tmpdir(), "qn-trunc-data-"));
process.env.LLM_PROVIDER = "ollama";
process.env.PINCH_FAST_PATH = "off";

const chunk = (content, extra = {}) => JSON.stringify({ message: { content }, done: false, ...extra });
const toolChunk = (name) =>
  JSON.stringify({ message: { content: "", tool_calls: [{ function: { name, arguments: {} } }] }, done: false });

const modelServer = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const body = JSON.parse(raw || "{}");
  const text = JSON.stringify(body.messages || []);
  const stream = Boolean(body.stream);

  const lines = (arr) => arr.join("\n") + "\n";
  const finish = { done: true, done_reason: "stop" };
  let payload;
  if (text.includes("case-salvage")) {
    payload = stream
      ? lines([chunk("Hello! Great to see you. "), chunk("Tell me about your day..."), JSON.stringify({ message: { content: "" }, done: true, done_reason: "length" })])
      : JSON.stringify({ message: { content: "Hello! Great to see you. Tell me about your day..." }, done: true, done_reason: "length" });
  } else if (text.includes("case-empty")) {
    payload = stream
      ? lines([JSON.stringify({ message: { content: "" }, done: true, done_reason: "length" })])
      : JSON.stringify({ message: { content: "" }, done: true, done_reason: "length" });
  } else if (text.includes("case-tools")) {
    payload = stream
      ? lines([toolChunk("calculator"), JSON.stringify({ message: { content: "let me check" }, done: true, done_reason: "length" })])
      : JSON.stringify({ message: { content: "let me check", tool_calls: [{ function: { name: "calculator", arguments: {} } }] }, done: true, done_reason: "length" });
  } else {
    payload = stream
      ? lines([chunk("All good here."), JSON.stringify({ message: { content: "" }, ...finish })])
      : JSON.stringify({ message: { content: "All good here." }, ...finish });
  }
  res.writeHead(200, { "content-type": stream ? "application/x-ndjson" : "application/json" });
  res.end(payload);
});
await new Promise((r) => modelServer.listen(0, "127.0.0.1", r));
process.env.OLLAMA_URL = `http://127.0.0.1:${modelServer.address().port}`;

let brain;
before(async () => {
  ({ brain } = await import("../src/brain.js"));
});

after(async () => {
  modelServer.closeAllConnections?.();
  await new Promise((r) => modelServer.close(r));
});

// allowFallback: false pins the turn to the Ollama transport under test —
// otherwise the expected-error cases would crawl the router's whole
// fallback chain (each remote attempt on its own long timeout).
const say = (marker, opts = {}) =>
  brain.chat([{ role: "user", content: marker }], { allowFallback: false, ...opts });

test("streaming length-cap with usable text returns the partial reply, marked", async () => {
  const out = await say("case-salvage", { onDelta: () => {} });
  assert.match(out.content, /Hello! Great to see you\. Tell me about your day\.\.\./);
  assert.match(out.content, /hit its output limit — the reply was cut short/);
  assert.equal(out.truncated, true);
});

test("streaming length-cap with no text still fails loudly", async () => {
  await assert.rejects(say("case-empty", { onDelta: () => {} }), /response token limit before finishing/);
});

test("streaming length-cap mid tool-call refuses rather than returning partial calls", async () => {
  await assert.rejects(say("case-tools", { onDelta: () => {} }), /mid tool-call/);
});

test("a clean stop is returned untouched, with no cut-short note", async () => {
  const out = await say("case-clean", { onDelta: () => {} });
  assert.equal(out.content, "All good here.");
  assert.equal(out.truncated, undefined);
});

test("non-streaming length-cap salvages the same way", async () => {
  const out = await say("case-salvage");
  assert.match(out.content, /Tell me about your day\.\.\./);
  assert.match(out.content, /cut short/);
  assert.equal(out.truncated, true);
  // ...and refuses a length-capped tool call, exactly like streaming.
  await assert.rejects(say("case-tools"), /mid tool-call/);
});
