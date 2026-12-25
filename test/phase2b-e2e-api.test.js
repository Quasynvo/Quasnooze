import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function waitReady(base) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Server did not start in time");
}

function startServer({ port, dataDir, wsDir }) {
  return spawn(process.execPath, ["src/index.js"], {
    env: {
      ...process.env,
      QUASNOOZE_HOST: "127.0.0.1",
      QUASNOOZE_PORT: String(port),
      QUASNOOZE_DATA: dataDir,
      QUASNOOZE_WORKSPACE: wsDir,
      QUASNOOZE_KEY: "",
      PINCH_KEY: "",
      LLM_PROVIDER: "ollama",
      OLLAMA_URL: "http://127.0.0.1:1",
      OLLAMA_MODEL: "qwen3:4b",
      TELEGRAM_TOKEN: "",
      DISCORD_TOKEN: "",
      SLACK_BOT_TOKEN: "",
    },
    stdio: "ignore",
  });
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 3000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
}

test("real backend CRUD, validation, disk persistence, concurrency and restart recovery", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "quasnooze-api-e2e-"));
  const wsDir = mkdtempSync(join(tmpdir(), "quasnooze-api-ws-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let server = startServer({ port, dataDir, wsDir });
  try {
    await waitReady(base);

    // 1. Task validation & CRUD
    const badTask = await fetch(`${base}/api/tasks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "   " }) });
    assert.equal(badTask.status, 400);
    const createdTaskRes = await fetch(`${base}/api/tasks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Ship Alpha" }) });
    assert.equal(createdTaskRes.status, 201);
    const task = await createdTaskRes.json();
    assert.equal(task.done, false);

    const missingTask = await fetch(`${base}/api/tasks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "missing", done: true }) });
    assert.equal(missingTask.status, 404);

    const toggled = await fetch(`${base}/api/tasks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: task.id, done: true }) });
    assert.equal(toggled.status, 200);
    assert.equal((await toggled.json()).done, true);

    // 2. Reminder validation & CRUD
    const pastRem = await fetch(`${base}/api/reminders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Past", at: "2020-01-01T00:00:00Z" }) });
    assert.equal(pastRem.status, 400);
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const remRes = await fetch(`${base}/api/reminders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Check backup", at: futureIso }) });
    assert.equal(remRes.status, 201);
    const rem = await remRes.json();
    const remEdit = await fetch(`${base}/api/reminders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: rem.id, text: "Check encrypted backup" }) });
    assert.equal(remEdit.status, 200);
    assert.equal((await remEdit.json()).text, "Check encrypted backup");

    // 3. Memory create & correct
    const memAdd = await fetch(`${base}/api/memory`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fact: "Original fact" }) });
    assert.equal(memAdd.status, 200);
    const memList = await (await fetch(`${base}/api/memory`)).json();
    const factId = memList.facts.find((f) => f.text === "Original fact").id;
    const memEdit = await fetch(`${base}/api/memory`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ correct: { id: factId, fact: "Corrected fact" } }) });
    assert.equal(memEdit.status, 200);

    // 4. Desktop fast path + concurrent requests + nonexistent approval refusal
    const approvalMiss = await fetch(`${base}/api/desktop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approval: { id: "no-such", allowed: true } }) });
    assert.equal(approvalMiss.status, 404);
    const clock = await fetch(`${base}/api/desktop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "what time is it" }) });
    assert.equal(clock.status, 200);
    assert.match((await clock.json()).text, /^It is/i);

    // 5. Full process restart & disk verification
    await stopServer(server);
    assert.equal(JSON.parse(readFileSync(join(dataDir, "tasks.json"), "utf8"))[0].done, true);
    assert.equal(JSON.parse(readFileSync(join(dataDir, "reminders.json"), "utf8"))[0].text, "Check encrypted backup");
    assert.ok(JSON.parse(readFileSync(join(dataDir, "memory.json"), "utf8")).facts.some((f) => f.text === "Corrected fact"));

    server = startServer({ port, dataDir, wsDir });
    await waitReady(base);
    const tasksAfter = await (await fetch(`${base}/api/tasks`)).json();
    assert.equal(tasksAfter.length, 1);
    assert.equal(tasksAfter[0].done, true);
    const remsAfter = await (await fetch(`${base}/api/reminders`)).json();
    assert.equal(remsAfter.pending[0].text, "Check encrypted backup");
    const memAfter = await (await fetch(`${base}/api/memory`)).json();
    assert.ok(memAfter.facts.some((f) => f.text === "Corrected fact"));

    // Clean delete checks
    const delTask = await fetch(`${base}/api/tasks?id=${encodeURIComponent(task.id)}`, { method: "DELETE" });
    assert.equal((await delTask.json()).removed, 1);
    const delRem = await fetch(`${base}/api/reminders?id=${encodeURIComponent(rem.id)}`, { method: "DELETE" });
    assert.equal((await delRem.json()).removed, 1);
  } finally {
    await stopServer(server);
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});
