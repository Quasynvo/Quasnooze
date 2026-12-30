/**
 * voice-local-stream-http.test.js — /api/voice/stream over a real socket when
 * the on-device process engine (issue #181) is the configured transport.
 *
 * The engine is a fake whisper-cli script in a temp dir (pointed to by
 * QUASNOOZE_LOCAL_STT_BINARY), selected before the server module loads, so
 * this exercises the real precedence rule: a configured local engine wins
 * over the HTTP stream URL, partials carry stablePrefix, and the response
 * shape stays the one the page already speaks — swapping engines needs no
 * UI change.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pinch-local-http-"));
const fakeBin = join(root, "whisper-cli");
writeFileSync(fakeBin, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const args = process.argv.slice(2);
const get = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const prefix = get("-of");
const counterPath = join(dirname(process.argv[1]), "count.txt");
let n = 0; try { n = Number(readFileSync(counterPath, "utf8")) || 0; } catch {}
writeFileSync(counterPath, String(n + 1));
const texts = JSON.parse(process.env.FAKE_STT_TEXTS_JSON || '["hello"]');
writeFileSync(prefix + ".json", JSON.stringify({ transcription: [{ text: texts[Math.min(n, texts.length - 1)] }] }));
`);
chmodSync(fakeBin, 0o755);
const fakeModel = join(root, "ggml-fake.bin");
writeFileSync(fakeModel, "fake model for detection");

const data = mkdtempSync(join(tmpdir(), "pinch-local-http-data-"));
process.env.PINCH_DATA = data;
process.env.PINCH_WORKSPACE = data;
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_KEY = "local-http-key";
process.env.QUASNOOZE_LOCAL_STT_ENGINE = "whisper-cpp-cli";
process.env.QUASNOOZE_LOCAL_STT_BINARY = fakeBin;
process.env.QUASNOOZE_LOCAL_STT_MODEL = fakeModel;
process.env.QUASNOOZE_LOCAL_STT_PARTIAL_MS = "200";
process.env.FAKE_STT_TEXTS_JSON = '["the cat","the cat sat","the cat sat down"]';

const { createQuasnoozeServer } = await import("../src/server.js");
const { ensureData } = await import("../src/store.js");
ensureData();
const server = createQuasnoozeServer();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const headers = { "content-type": "application/json", "x-pinch-key": "local-http-key" };

after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  rmSync(data, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

test("capability: the configured process engine is reported as the transport", async () => {
  const res = await fetch(`${base}/api/voice/stream`, { headers });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.available, true);
  assert.equal(body.transport, "process");
  assert.equal(body.engine, "whisper-cpp-cli");
  assert.equal(body.partialMs, 200);
  assert.equal(body.localOnly, true);
});

test("POST frames: partials with stablePrefix, one final, partialIsMessage false", {
  skip: process.platform === "win32" && "the fake engine is a shebang script, which Windows cannot launch",
}, async () => {
  const frames = Array.from({ length: 5 }, () => ({ audio: Buffer.alloc(3200).toString("base64"), mime: "audio/L16" }));
  const res = await fetch(`${base}/api/voice/stream`, { method: "POST", headers, body: JSON.stringify({ frames }) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.transport, "process");
  assert.equal(body.engine, "whisper-cpp-cli");
  assert.equal(body.partialIsMessage, false);
  assert.equal(body.text, "the cat sat down");
  const types = body.events.map((e) => e.type);
  assert.deepEqual(types, ["partial", "partial", "final"]);
  assert.equal(body.events[1].stablePrefix, "the cat");
});

test("POST WebM frames: typed refusal naming the accepted formats, no hang, no text", async () => {
  const frames = [{ audio: Buffer.from("webm").toString("base64"), mime: "audio/webm" }];
  const res = await fetch(`${base}/api/voice/stream`, { method: "POST", headers, body: JSON.stringify({ frames }) });
  const body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.text, null);
  assert.equal(body.code, "LOCAL_STT_UNSUPPORTED_AUDIO");
  assert.match(body.error, /audio\/wav/);
});
