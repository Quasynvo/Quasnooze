import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { createBetaFlagshipDemo } from "../src/beta-flagship.js";

function freePort() {
  return new Promise((r, rej) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); });
    s.on("error", rej);
  });
}

async function startRealServer(dataDir, port, extraEnv = {}) {
  const child = spawn(
    process.execPath,
    ["-e", 'import("./src/server.js").then(m => { const s = m.createQuasnoozeServer(); s.listen(Number(process.env.PINCH_PORT), "127.0.0.1"); })'],
    {
      cwd: resolve("."),
      env: {
        ...process.env,
        PINCH_DATA: dataDir,
        PINCH_HOST: "127.0.0.1",
        PINCH_PORT: String(port),
        PINCH_KEY: "",
        PINCH_PROVIDER: "ollama",
        OLLAMA_HOST: "http://127.0.0.1:19999",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${origin}/api/health`);
      if (res.ok) return { child, origin };
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  child.kill("SIGTERM");
  throw new Error("Real server failed to boot in test");
}

async function stopRealServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((r) => {
    const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} r(); }, 3_000);
    child.once("exit", () => { clearTimeout(t); r(); });
  });
}

test("Phase 9F: real backend handles model-offline readiness, demo isolation, concurrent requests, restart persistence & foreign-origin block", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "quasnooze-p9f-"));
  const port = await freePort();
  let srv = null;
  try {
    // Seed a corrupt disposable config file to verify safe startup
    writeFileSync(join(dataDir, "reminders.json"), "{not-valid-json");

    srv = await startRealServer(dataDir, port);

    // 1. Model disconnected → honest readiness, unaffected tools keep working
    const readyRes = await fetch(`${srv.origin}/api/beta/readiness`);
    assert.equal(readyRes.status, 200);
    const ready = await readyRes.json();
    assert.equal(ready.readyForChat, false);
    assert.equal(ready.readyWithoutModel, true);

    // 2. Demo activity over REAL HTTP MUST NOT contaminate genuine user metrics
    await fetch(`${srv.origin}/api/beta/metrics`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    const dStart = await fetch(`${srv.origin}/api/beta/demo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "start" }),
    });
    assert.equal(dStart.status, 200);
    await fetch(`${srv.origin}/api/beta/demo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "step", stepId: "task" }),
    });
    await fetch(`${srv.origin}/api/beta/demo`, { method: "DELETE" });

    const metricsRes = await fetch(`${srv.origin}/api/beta/metrics`);
    const metrics = await metricsRes.json();
    assert.equal(metrics.enabled, true);
    assert.equal(metrics.tasksCompleted, 0);
    assert.equal(metrics.operationsVerified, 0);
    assert.equal(metrics.recoverySuccesses, 0);
    assert.deepEqual(metrics.featureUsage, {});

    // 3. Concurrent burst of 12 simultaneous task creates
    const created = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        fetch(`${srv.origin}/api/tasks`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: `Concurrent task ${i}` }),
        }),
      ),
    );
    assert.ok(created.every((r) => r.status === 201));

    // 4. Foreign Origin header refused (403)
    const evil = await fetch(`${srv.origin}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ title: "Should be blocked" }),
    });
    assert.equal(evil.status, 403);

    // 5. Client cancellation mid-flight leaves server healthy
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() => fetch(`${srv.origin}/api/beta/readiness`, { signal: ac.signal }));
    const healthAfterAbort = await fetch(`${srv.origin}/api/health`);
    assert.equal(healthAfterAbort.status, 200);

    // 6. Restart backend cleanly → all 12 tasks survive with zero duplicates
    await stopRealServer(srv.child);
    srv = await startRealServer(dataDir, port);
    const listRes = await fetch(`${srv.origin}/api/tasks`);
    const tasks = await listRes.json();
    assert.equal(tasks.length, 12);

    // 7. /beta.html served cleanly
    const betaPage = await fetch(`${srv.origin}/beta.html`);
    assert.equal(betaPage.status, 200);
    const html = await betaPage.text();
    assert.ok(html.includes("Connected Flagship Demonstration"));
  } finally {
    if (srv) await stopRealServer(srv.child);
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Phase 9F: flagship demo detects file modified externally after propose", () => {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-p9f-mod-"));
  try {
    const flagship = createBetaFlagshipDemo({ dataDir: dir });
    const prop = flagship.propose({ ollamaReachable: false });
    // Simulate external user edit after preview
    const target = join(flagship.sandboxDir, "files", "bench-project-v2.md");
    writeFileSync(target, "EXTERNALLY MODIFIED BY USER\n");
    const res = flagship.executeApproved({ planId: prop.planId, approved: true });
    assert.equal(res.report.allVerified, false, "SHA-256 verification must catch external modification");
    const moved = readFileSync(join(flagship.sandboxDir, "files", "project-docs", "bench-project-v2.md"), "utf8");
    assert.equal(moved, "EXTERNALLY MODIFIED BY USER\n", "user edit must be preserved without silent overwrite");
    assert.equal(flagship.cleanup().sandboxRemoved, true);
    assert.equal(existsSync(flagship.sandboxDir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
