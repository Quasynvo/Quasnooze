import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { parseComputerCommand as parse, handleComputerCommand as handle } from "../src/hands-free.js";
import { answer } from "../src/local-answers.js";
import { mkdtemp, copyFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Exercise actual bridge code without loading personal settings or starting Windows.
async function loadBridge(t) {
  const dir = await mkdtemp(join(tmpdir(), "quasnooze-bridge-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "package.json"), '{"type":"module"}');
  for (const name of ["windows-companion.js", "hands-free.js", "local-answers.js", "clock-line.js"])
    await copyFile(new URL("../src/" + name, import.meta.url), join(dir, name));
  await writeFile(join(dir, "config.js"), 'export const ROOT="",config={ownerName:"Test",authKey:"",port:7777,summonKey:{modifiers:3,key:"P",label:"Ctrl+Alt+P"},llm:{presetLabel:"Ollama",provider:"ollama",presetLocal:true,ollamaModel:"test-model",openaiModel:"test-model"}};');
  await writeFile(join(dir, "desktop.js"), 'export const desktop={};');
  await writeFile(join(dir, "outbound.js"), 'export function registerSender(){}');
  return import(pathToFileURL(join(dir, "windows-companion.js")).href);
}

test("single, bounded native commands", () => {
  for (const [text, action, value] of [
    ["Open Paint.", "launch", "Paint"], ["switch to Microsoft Edge", "focus", "Microsoft Edge"],
    ["please scroll Down", "scroll", "down"], ["type Hello!", "draft", "Hello!"],
    ["search the web for C# examples", "search", "C# examples"],
    ["start Notepad", "launch", "Notepad"],
    ["open Google", "open_url", "https://www.google.com/"],
    ["open Google and search for cats", "search", "cats"],
    ["search for cats on Google", "search", "cats"],
  ]) assert.deepEqual(parse(text), { action, value });
});
test("compound open-and-type names the two steps instead of pretending", () => {
  const parsed = parse("open Notepad and type hello there");
  assert.match(parsed.reason, /One step at a time/);
  assert.match(parsed.reason, /open Notepad/);
  assert.match(parsed.reason, /type hello there/);
});
test("unsupported or sensitive phrases never reach the host", async () => {
  let calls = 0;
  for (const text of ["do not open Paint", "open Paint and then Chrome", "open https://example.org",
    "open cmd /c run", "type password secret", "type 123456", "type abc@example.org", "type my name is Joe",
    "search google for my address", "type hello\nworld", "type " + "A".repeat(400), "delete files", "submit"]) {
    assert.ok(parse(text).reason, text);
    await handle({ text }, { os() { calls++; } });
  }
  assert.equal(calls, 0);
});
test("native denial does not echo raw errors", async () => {
  const result = await handle({ text: "type Hello" }, { async os() { throw Object.assign(new Error("private"), { code: "DENIED" }); } });
  assert.equal(result, "Cancelled. Nothing was submitted.");
});
test("100 local round trips bypass chat, suppress concurrent duplicates and ignore stale results", async (t) => {
  const { startWindowsCompanion } = await loadBridge(t);
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const sent = [];
  child.stdin.on("data", chunk => sent.push(JSON.parse(chunk.toString())));
  const emit = event => child.stdout.write(JSON.stringify(event) + "\n");
  let chats = 0;
  const runtime = { state: {}, busy: false, approval: null, update() {}, attach() {}, detach() {}, async request() { chats++; } };
  const host = startWindowsCompanion({ platform: "win32", spawnChild: () => child, runtime });
  try {
    emit({ type: "ready" });
    assert.equal(sent.shift().op, "init");
    for (let i = 1; i <= 100; i++) {
      const nonce = i.toString(16).padStart(32, "0");
      const cmd = { type: "computer", nonce, text: "scroll up" };
      emit(cmd); emit(cmd);
      await tick();
      assert.equal(sent.length, 1);
      const op = sent.shift();
      assert.equal(op.kind, "local_command");
      assert.equal(op.nonce, nonce);
      const result = { type: "result", id: op.id, ok: true, text: "Scrolled.", data: null };
      emit(result); emit(result);
      await tick();
      assert.deepEqual(sent.splice(0), [{ op: "computer_reply", nonce, text: "Scrolled." }]);
    }
    assert.equal(chats, 0);
  } finally { host.stop(); child.emit("exit"); }
});

function engine(n, fail = []) {
  const calls = [];
  async function request(path, body) {
    if (path === "tags") return { models: [{ name: "remote", size: 1, remote_host: "other" }, ...Array.from({ length: n }, (_, i) => ({ name: "m" + i, size: 10 }))] };
    if (path === "show") return { model_info: {}, capabilities: ["completion"] };
    calls.push(body);
    if (fail.includes(calls.length)) throw Error("unavailable");
    return { done: true, message: { content: "answer " + calls.length } };
  }
  return { calls, request };
}
const signal = new AbortController().signal;
test("one selected model, no substitution or remote fallback", async () => {
  const { calls, request } = engine(3);
  assert.match(await answer("question", "m1", signal, request), /m1 — answer 1/);
  for (const name of ["remote", "missing"]) assert.match(await answer("question", name, signal, request), /No compatible/);
  assert.equal(calls.length, 1);
});
test("Auto generates four perspectives even with one model, then synthesizes", async () => {
  for (const count of [1, 2, 5]) {
    const { calls, request } = engine(count);
    assert.match(await answer("question", "Auto", signal, request), /4\/4 drafts.*answer 5/);
    assert.equal(calls.length, 5);
    assert.equal(new Set(calls.map(c => c.model)).size, Math.min(4, count));
    assert.equal(new Set(calls.slice(0, 4).map(c => c.messages[0].content)).size, 4);
    assert.equal(JSON.parse(calls[4].messages[1].content).drafts.length, 4);
  }
});
test("Auto labels partial results and failed synthesis", async () => {
  assert.match(await answer("question", "Auto", signal, engine(1, [2, 3, 4]).request), /1\/4 drafts.*no synthesis/);
  assert.match(await answer("question", "Auto", signal, engine(2, [5]).request), /no synthesis/);
  assert.match(await answer("question", "Auto", signal, engine(0).request), /No compatible/);
});
test("stop cancels the remaining drafts", async () => {
  const ctrl = new AbortController(), fake = engine(1);
  await assert.rejects(answer("question", "Auto", ctrl.signal, async (p, b) => {
    if (p === "chat") ctrl.abort();
    return fake.request(p, b);
  }), { name: "AbortError" });
  assert.equal(fake.calls.length, 1);
});
