/**
 * store-concurrency.test.js — three writers, one file format (issue #320).
 *
 * The terminal, the panel and the Windows host all read-modify-write the same
 * JSON in the same data directory. This file proves the two mechanisms that
 * make that safe, from the outside wherever possible:
 *
 *   • real child processes racing on the same store — no lost updates;
 *   • a lock left by a process that died is reclaimed, not waited on forever;
 *   • a live holder makes the second writer fail loudly after the timeout,
 *     never overwrite silently;
 *   • a write built on a stale read is refused, and the read-modify-write
 *     retries with the fresh value instead of dropping the other writer's work.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const data = mkdtempSync(join(os.tmpdir(), "quasnooze-concurrency-"));
process.env.PINCH_DATA = data;
process.env.QUASNOOZE_DATA = data;

const store = await import("../src/store.js");

const tasksFile = () => join(data, "tasks.json");
const remindersFile = () => join(data, "reminders.json");
const lockFile = () => join(data, ".writer.lock");
const archiveFile = (name) => join(data, "archive", `${name}.jsonl`);
const readTasks = () => JSON.parse(readFileSync(tasksFile(), "utf8"));
const archivedTasks = () =>
  existsSync(archiveFile("tasks"))
    ? readFileSync(archiveFile("tasks"), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l).record)
    : [];

const storeUrl = new URL("../src/store.js", import.meta.url).href;
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Run a snippet of ES module source in a real child process sharing `data`. */
function runChild(source, env = {}) {
  const script = `
    process.env.PINCH_DATA = ${JSON.stringify(data)};
    process.env.QUASNOOZE_DATA = ${JSON.stringify(data)};
    const store = await import(${JSON.stringify(storeUrl)});
    ${source}
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, ...env },
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const done = new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
  return { child, done };
}

test("two real child processes adding tasks at the same time lose nothing", async () => {
  // 40 each, under the 100-record cap, so the count on disk is the whole story.
  const writer = (tag) => `
    for (let i = 0; i < 40; i++) {
      store.saveTask({ id: "${tag}-" + i, title: "${tag} task " + i, createdAt: new Date().toISOString() });
    }
    console.log("done");
  `;
  const a = runChild(writer("alpha"));
  const b = runChild(writer("beta"));
  const [ra, rb] = await Promise.all([a.done, b.done]);

  assert.equal(ra.code, 0, `writer alpha failed: ${ra.stderr}`);
  assert.equal(rb.code, 0, `writer beta failed: ${rb.stderr}`);

  const stored = readTasks();
  assert.equal(stored.length, 80, "every task from both processes survived");
  const ids = new Set(stored.map((t) => t.id));
  assert.equal(ids.size, 80, "no duplicate ids, no overwritten records");
  assert.equal(stored.filter((t) => t.id.startsWith("alpha-")).length, 40);
  assert.equal(stored.filter((t) => t.id.startsWith("beta-")).length, 40);
});

test("past the cap, both writers' records still exist — live or archived, never gone", async () => {
  const writer = (tag) => `
    for (let i = 0; i < 100; i++) {
      store.saveTask({ id: "${tag}-" + i, title: "${tag} " + i, createdAt: new Date().toISOString() });
    }
    console.log("done");
  `;
  const a = runChild(writer("gamma"));
  const b = runChild(writer("delta"));
  const [ra, rb] = await Promise.all([a.done, b.done]);
  assert.equal(ra.code, 0, ra.stderr);
  assert.equal(rb.code, 0, rb.stderr);

  const live = readTasks().filter((t) => /^(gamma|delta)-/.test(t.id));
  const archived = archivedTasks().filter((t) => /^(gamma|delta)-/.test(t.id));
  const all = new Set([...live, ...archived].map((t) => t.id));
  assert.equal(all.size, 200, "200 records written by two processes, 200 still recoverable");
  assert.ok(live.length <= 100, "the live queue respects its cap");
});

test("reminders added by two processes at once all survive", async () => {
  rmSync(remindersFile(), { force: true });
  const writer = (tag) => `
    for (let i = 0; i < 60; i++) {
      store.addReminder({ id: "${tag}-" + i, text: "${tag} " + i, at: new Date(Date.now() + i * 1000).toISOString() });
    }
    console.log("done");
  `;
  const [ra, rb] = await Promise.all([runChild(writer("rem-a")).done, runChild(writer("rem-b")).done]);
  assert.equal(ra.code, 0, ra.stderr);
  assert.equal(rb.code, 0, rb.stderr);
  const stored = JSON.parse(readFileSync(remindersFile(), "utf8"));
  assert.equal(stored.length, 120, "no reminder was lost to the other process");
});

test("memory written by two processes at once keeps every fact", async () => {
  const writer = (tag) => `
    for (let i = 0; i < 25; i++) store.remember("${tag} fact " + i + " ${tag}-" + i + "x");
    console.log(store.exportMemory().facts.length);
  `;
  const [ra, rb] = await Promise.all([runChild(writer("mem-a")).done, runChild(writer("mem-b")).done]);
  assert.equal(ra.code, 0, ra.stderr);
  assert.equal(rb.code, 0, rb.stderr);
  const facts = store.exportMemory().facts;
  assert.equal(facts.filter((f) => /^mem-a fact/.test(f.text)).length, 25, "every fact from the first process is there");
  assert.equal(facts.filter((f) => /^mem-b fact/.test(f.text)).length, 25, "every fact from the second process is there");
});

test("a lock left by a dead process is reclaimed, and said so", async () => {
  // A pid that certainly is not running: a child that has already exited.
  const { done, child } = runChild('console.log("bye");');
  await done;
  writeFileSync(lockFile(), JSON.stringify({
    pid: child.pid,
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    bootEpoch: Math.round((Date.now() - Math.round(os.uptime() * 1000)) / 60000) * 60000,
    token: "dead",
  }));

  store.takeStoreNotices();
  const started = performance.now();
  store.saveTask({ id: "after-dead-lock", title: "survived", createdAt: new Date().toISOString() });
  const waited = performance.now() - started;

  assert.ok(waited < 1000, `reclaiming a dead lock must not wait on the timeout (waited ${waited.toFixed(0)} ms)`);
  assert.deepEqual(store.loadTasks().map((t) => t.id).includes("after-dead-lock"), true);

  const reclaimed = store.takeStoreNotices().filter((n) => n.kind === "lock-reclaimed");
  assert.equal(reclaimed.length, 1, "the reclaim is reported, not silent");
  assert.equal(reclaimed[0].holder.pid, child.pid);
  assert.match(reclaimed[0].reason, /gone|boot/);
  assert.equal(existsSync(lockFile()), false, "the lock is released after the write");
});

test("a live holder makes the next writer fail loudly instead of overwriting", () => {
  writeFileSync(lockFile(), JSON.stringify({
    pid: process.pid, // alive: this very process
    startedAt: new Date().toISOString(),
    token: "held-elsewhere",
  }));
  const previous = process.env.QUASNOOZE_LOCK_TIMEOUT_MS;
  process.env.QUASNOOZE_LOCK_TIMEOUT_MS = "120";
  try {
    const before = readFileSync(tasksFile(), "utf8");
    assert.throws(
      () => store.saveTask({ id: "blocked", title: "must not land", createdAt: new Date().toISOString() }),
      (err) => err.code === "ESTOREBUSY" && /another Quasnooze writer/.test(err.message) && /QUASNOOZE_LOCK_TIMEOUT_MS/.test(err.message),
      "the error names the other writer and the way out",
    );
    assert.equal(readFileSync(tasksFile(), "utf8"), before, "nothing was written while the lock was held");
  } finally {
    rmSync(lockFile(), { force: true });
    if (previous === undefined) delete process.env.QUASNOOZE_LOCK_TIMEOUT_MS;
    else process.env.QUASNOOZE_LOCK_TIMEOUT_MS = previous;
  }
});

test("a write built on a stale read is refused, and the file is untouched", () => {
  const { version } = store.readVersioned(tasksFile(), []);
  // Another process lands a record between our read and our write.
  store.saveTask({ id: "concurrent", title: "arrived in between", createdAt: new Date().toISOString() });
  const before = readFileSync(tasksFile(), "utf8");

  assert.throws(
    () => store.writeVersioned(tasksFile(), JSON.stringify([]), version),
    (err) => err.code === "ESTALE" && /changed since it was read/.test(err.message),
  );
  assert.equal(readFileSync(tasksFile(), "utf8"), before, "the stale write never reached the disk");
});

test("the read-modify-write retries with the fresh value instead of dropping it", () => {
  const file = tasksFile();
  const before = new Set(store.loadTasks().map((t) => t.id));
  let interfered = false;

  const result = store.mutateJson(
    file,
    [],
    (tasks, attempt) => {
      if (attempt === 1 && !interfered) {
        // Deterministic interleaving: a second writer lands inside our window.
        interfered = true;
        store.saveTask({ id: "interleaved", title: "from another writer", createdAt: new Date().toISOString() });
      }
      return [...tasks, { id: "mine", title: "after the interleave", createdAt: new Date().toISOString() }];
    },
    { label: "tasks" },
  );

  assert.equal(interfered, true, "the interleaving actually happened");
  assert.equal(result.filter((t) => t.id === "mine").length, 1);
  const ids = store.loadTasks().map((t) => t.id);
  assert.ok(ids.includes("mine"), "our record survived");
  assert.ok(ids.includes("interleaved"), "and so did the record that arrived mid-flight");
  assert.ok(ids.length >= before.size + 1);
});

test("a writer that never settles gives up with an error, not a silent overwrite", () => {
  const file = tasksFile();
  assert.throws(
    () =>
      store.mutateJson(
        file,
        [],
        (tasks) => {
          // Never stops changing: every attempt races itself.
          store.saveTask({ id: `churn-${Math.random()}`, title: "churn", createdAt: new Date().toISOString() });
          return [...tasks, { id: `mine-${Math.random()}`, title: "never lands", createdAt: new Date().toISOString() }];
        },
        { attempts: 3, label: "tasks" },
      ),
    (err) => err.code === "ESTALEEXHAUSTED" && /kept changing/.test(err.message),
  );
  // The failed write left nothing of its own behind; everything another writer
  // landed is still there, live or archived (the cap is 100).
  const liveAndArchived = [...store.loadTasks(), ...archivedTasks()].map((t) => t.id);
  assert.ok(liveAndArchived.some((id) => id.startsWith("churn-")), "the competing writer's records survived our failure");
  assert.ok(!liveAndArchived.some((id) => id.startsWith("mine-")), "nothing from the abandoned write was applied");
});

test("lock state is inspectable for doctor, and a single-process write stays cheap", () => {
  const state = store.storeLockState();
  assert.equal(state.held, false, "no lock is held between writes");
  assert.equal(typeof state.timeoutMs, "number");
  assert.match(state.lockFile, /\.writer\.lock$/);

  // Warm the first write so key setup and cold module/JIT work are not charged
  // to the measurement. The measured median is the regression signal; the p95
  // ceiling leaves room for a hosted Windows runner to scan/rename a file
  // slowly without failing the suite for an environmental stall.
  for (let i = 0; i < 10; i++) {
    store.saveTask({ id: `warmup-${i}`, title: "latency warmup", createdAt: new Date().toISOString() });
  }
  const durations = [];
  for (let i = 0; i < 200; i++) {
    const started = performance.now();
    store.saveTask({ id: `lat-${i}`, title: "latency", createdAt: new Date().toISOString() });
    durations.push(performance.now() - started);
  }
  durations.sort((a, b) => a - b);
  const p50 = durations[Math.floor(durations.length / 2)];
  const p95 = durations[Math.floor(durations.length * 0.95)];
  const p95BudgetMs = process.platform === "win32" ? 500 : 50;
  assert.ok(p50 < 50, `a locked write must stay cheap (p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms)`);
  assert.ok(
    p95 < p95BudgetMs,
    `a locked write must stay inside the per-turn budget (p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, budget ${p95BudgetMs} ms)`,
  );
});
