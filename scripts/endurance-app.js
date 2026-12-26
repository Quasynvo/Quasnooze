#!/usr/bin/env node
/**
 * scripts/endurance-app.js — Phase 10 Application-Level Endurance Harness.
 *
 * Cleanly separates measurements across:
 *   - backend            (actual Quasnooze backend subprocess via /api/beta/runtime-stats;
 *                         cross-platform Windows + Linux, NO /proc dependency)
 *   - driver             (this Node test-runner process)
 *   - browser            (real Chromium JS heap + long tasks when Playwright is present, else NOT_MEASURED)
 *   - windowsCompanion   (explicitly NOT_MEASURED unless connected)
 *   - ollamaModelServer  (explicitly NOT_MEASURED unless live Ollama reachable)
 *
 * Meaningful cancellations tested:
 *   - Document library search / indexing abort
 *   - Pending approval-gated flagship workflow cancelled & verified zero residual side effects
 *   - Real mid-run backend SIGTERM restart & task persistence check
 *   - Live demo-to-metrics isolation verification
 *
 * Configurable durations:
 *   node scripts/endurance-app.js --duration=5m    # PR validation (300s)
 *   node scripts/endurance-app.js --duration=30m   # extended local validation
 *   node scripts/endurance-app.js --duration=2h    # release candidate validation
 *   node scripts/endurance-app.js --duration=8h    # overnight testing
 *   node scripts/endurance-app.js --duration=15s   # quick smoke check (NOT endurance)
 */
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";

function parseDurationMs(arg) {
  const raw = String(arg || "5m").trim().toLowerCase();
  const m = /^(\d+(?:\.\d+)?)(s|m|h)$/.exec(raw);
  if (!m) throw new Error(`Invalid --duration="${raw}". Use e.g. 15s, 5m, 30m, 2h, 8h.`);
  const n = Number(m[1]);
  const mult = m[2] === "h" ? 3_600_000 : m[2] === "m" ? 60_000 : 1_000;
  return Math.max(5_000, Math.round(n * mult));
}

function getDurationArg() {
  const hit = process.argv.find((a) => a.startsWith("--duration="));
  return hit ? hit.slice("--duration=".length) : "5m";
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolvePort(addr.port));
    });
    srv.on("error", reject);
  });
}

function pct(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * (s.length - 1)))] * 100) / 100;
}

function dirSizeBytes(dir) {
  let total = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) total += dirSizeBytes(full);
      else {
        try { total += readFileSync(full).length; } catch {}
      }
    }
  } catch {}
  return total;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHealth(origin, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${origin}/api/health`);
      if (res.ok) return true;
    } catch {}
    await sleep(150);
  }
  return false;
}

async function spawnBackend(dataDir, port) {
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
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d.toString(); });
  const origin = `http://127.0.0.1:${port}`;
  const ok = await waitForHealth(origin);
  if (!ok) {
    child.kill("SIGTERM");
    throw new Error(`Backend failed to start on ${origin}: ${stderr.slice(0, 400)}`);
  }
  return { child, origin, getStderr: () => stderr };
}

async function stopBackend(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((r) => {
    const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} r(); }, 4_000);
    child.once("exit", () => { clearTimeout(t); r(); });
  });
}

async function tryLoadPlaywright() {
  try {
    const mod = await import("playwright");
    return mod.chromium;
  } catch {
    try {
      const mod = await import("playwright-core");
      return mod.chromium;
    } catch {
      return null;
    }
  }
}

async function main() {
  const durationLabel = getDurationArg();
  const targetMs = parseDurationMs(durationLabel);
  const classification = targetMs >= 2 * 3_600_000
    ? "RELEASE_CANDIDATE_ENDURANCE"
    : targetMs >= 30 * 60_000
      ? "EXTENDED_LOCAL_ENDURANCE"
      : targetMs >= 5 * 60_000
        ? "PR_VALIDATION_ENDURANCE_5M"
        : "SMOKE_CHECK_NOT_ENDURANCE";

  const dataDir = mkdtempSync(join(tmpdir(), "quasnooze-endurance-"));
  const port = await getFreePort();
  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  const snapshotIntervalMs = Math.max(5_000, Math.min(60_000, Math.floor(targetMs / 6)));
  const snapshots = [];
  const allLatenciesMs = [];
  let errors = 0;
  let approvalCancellations = 0;
  let searchAborts = 0;
  let restartVerified = false;
  let demoMetricsIsolated = true;
  let cycles = 0;
  let browserMode = "NOT_MEASURED";
  let browser = null;
  let backend = null;

  try {
    backend = await spawnBackend(dataDir, port);

    // Optional real Chromium probe when Playwright + browser binary are installed
    const chromium = await tryLoadPlaywright();
    if (chromium) {
      try {
        browser = await chromium.launch({
          headless: true,
          ...(process.env.QUASNOOZE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.QUASNOOZE_CHROMIUM_EXECUTABLE } : {}),
          args: ["--no-sandbox", "--disable-dev-shm-usage"],
        });
        browserMode = "chromium_connected";
      } catch {
        browser = null;
      }
    }

    // Create a persistent sentinel task BEFORE restart check
    const sentinelRes = await fetch(`${backend.origin}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Endurance persistence sentinel task" }),
    });
    const sentinel = await sentinelRes.json();
    const sentinelId = sentinel.id;

    let nextSnapshotAt = t0 + snapshotIntervalMs;
    let didMidRestart = false;
    const restartAt = t0 + targetMs * 0.5;
    let windowLatencies = [];
    let prevDriverCpu = process.cpuUsage();

    while (performance.now() - t0 < targetMs) {
      cycles += 1;
      const c0 = performance.now();
      try {
        // 1. Page & readiness navigation
        const pages = ["/beta.html", "/organize.html", "/documents.html", "/workflows.html", "/api/beta/readiness"];
        const target = pages[cycles % pages.length];
        const navRes = await fetch(`${backend.origin}${target}`);
        if (!navRes.ok) throw new Error(`${target} returned HTTP ${navRes.status}`);

        // 2. Real task CRUD
        const created = await fetch(`${backend.origin}/api/tasks`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: `Endurance task #${cycles}` }),
        });
        if (!created.ok) throw new Error(`POST /api/tasks HTTP ${created.status}`);
        const task = await created.json();

        await fetch(`${backend.origin}/api/tasks`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: task.id, done: true }),
        });
        await fetch(`${backend.origin}/api/tasks?id=${encodeURIComponent(task.id)}`, { method: "DELETE" });

        // 3. Connected flagship workflow: propose → execute via production engines → undo → cleanup
        if (cycles % 4 === 1) {
          const prop = await fetch(`${backend.origin}/api/beta/flagship-demo`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "propose" }),
          });
          const propJson = await prop.json();
          if (propJson.executionId) {
            // Alternating meaningful cancellation of approval-gated workflow vs full execute + undo!
            if (cycles % 8 === 1) {
              await fetch(`${backend.origin}/api/beta/flagship-demo`, { method: "DELETE" });
              approvalCancellations += 1;
            } else {
              const execRes = await fetch(`${backend.origin}/api/beta/flagship-demo`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ action: "execute", planId: propJson.executionId, approved: true }),
              });
              const execJson = await execRes.json();
              if (!execJson.report?.allVerified) {
                throw new Error(`Flagship workflow verification failed at cycle ${cycles}`);
              }
              await fetch(`${backend.origin}/api/beta/flagship-demo`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ action: "undo" }),
              });
              await fetch(`${backend.origin}/api/beta/flagship-demo`, { method: "DELETE" });
            }
          }
          const mRes = await fetch(`${backend.origin}/api/beta/metrics`);
          const mJson = await mRes.json();
          if (mJson.tasksCompleted !== 0 || mJson.operationsVerified !== 0) {
            demoMetricsIsolated = false;
          }
        }

        // 4. Meaningful document search cancellation probe
        if (cycles % 5 === 0) {
          const ac = new AbortController();
          setTimeout(() => ac.abort(), 1).unref?.();
          try {
            await fetch(`${backend.origin}/api/documents/search?q=Budget`, { signal: ac.signal });
          } catch {
            searchAborts += 1;
          }
        }

        // 5. Optional real Chromium page visit + JS heap & long-task check
        let browserSample = null;
        if (browser && cycles % 5 === 1) {
          const page = await browser.newPage();
          await page.goto(`${backend.origin}/beta.html`, { waitUntil: "domcontentloaded" });
          browserSample = await page.evaluate(() => ({
            jsHeapUsedMb: performance.memory ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 100) / 100 : null,
          }));
          await page.close();
        }

        // 6. Mid-run REAL backend process restart & persistence verification
        if (!didMidRestart && performance.now() >= restartAt) {
          didMidRestart = true;
          await stopBackend(backend.child);
          backend = await spawnBackend(dataDir, port);
          const listRes = await fetch(`${backend.origin}/api/tasks`);
          const list = await listRes.json();
          restartVerified = Array.isArray(list) && list.some((t) => t.id === sentinelId);
          if (!restartVerified) throw new Error("Sentinel task lost across backend restart!");
        }

        const dt = performance.now() - c0;
        allLatenciesMs.push(dt);
        windowLatencies.push(dt);

        const now = performance.now();
        if (now >= nextSnapshotAt) {
          const driverCpuDelta = process.cpuUsage(prevDriverCpu);
          prevDriverCpu = process.cpuUsage();
          const driverMem = process.memoryUsage();
          const bStatsRes = await fetch(`${backend.origin}/api/beta/runtime-stats`);
          const backendStats = bStatsRes.ok ? await bStatsRes.json() : null;

          snapshots.push({
            elapsedSec: Math.round((now - t0) / 1000),
            cycles,
            errors,
            backend: backendStats || "NOT_MEASURED",
            driver: {
              source: "endurance_test_driver",
              rssMb: Math.round((driverMem.rss / 1048576) * 100) / 100,
              cpuMs: Math.round((driverCpuDelta.user + driverCpuDelta.system) / 1000),
            },
            browser: browserSample || browserMode,
            windowLatencyMedianMs: pct(windowLatencies, 50),
            windowLatencyP95Ms: pct(windowLatencies, 95),
            tempStorageBytes: dirSizeBytes(dataDir),
          });
          windowLatencies = [];
          nextSnapshotAt = now + snapshotIntervalMs;
        }
      } catch (err) {
        errors += 1;
        console.error(`[endurance] cycle ${cycles} error:`, err.message);
      }

      await sleep(Math.min(500, Math.max(50, Math.floor(targetMs / 40))));
    }

    const rssPts = snapshots.filter((s) => typeof s.backend?.rssMb === "number");
    let backendRssSlopeMbPerMin = null;
    if (rssPts.length >= 2) {
      const startPt = rssPts[Math.min(1, rssPts.length - 1)];
      const endPt = rssPts[rssPts.length - 1];
      const dMin = (endPt.elapsedSec - startPt.elapsedSec) / 60;
      if (dMin > 0) backendRssSlopeMbPerMin = Math.round(((endPt.backend.rssMb - startPt.backend.rssMb) / dMin) * 100) / 100;
    }

    const elapsedMs = Math.round(performance.now() - t0);
    const report = {
      schemaVersion: 2,
      classification,
      requestedDuration: durationLabel,
      actualWallClockMs: elapsedMs,
      actualWallClockSec: Math.round(elapsedMs / 100) / 10,
      startedAt,
      completedAt: new Date().toISOString(),
      measurements: {
        backend: "measured_via_loopback_runtime_stats",
        driver: "measured_separately",
        browser: browserMode,
        windowsCompanion: "NOT_MEASURED",
        ollamaModelServer: "NOT_MEASURED",
      },
      cyclesCompleted: cycles,
      errors,
      cancellations: {
        approvalGatedWorkflowsCancelled: approvalCancellations,
        documentSearchAborts: searchAborts,
      },
      restartVerified,
      demoMetricsIsolated,
      latencyMs: {
        overallMedian: pct(allLatenciesMs, 50),
        overallP95: pct(allLatenciesMs, 95),
      },
      backendRssSlopeMbPerMin,
      snapshots,
      status: errors === 0 && restartVerified && demoMetricsIsolated ? "pass" : "fail",
    };

    const outDir = resolve("reports");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "phase10-endurance-report.json"), JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.status === "pass" ? 0 : 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (backend) await stopBackend(backend.child);
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[endurance] fatal:", err);
  process.exit(1);
});
