#!/usr/bin/env node
/**
 * scripts/endurance-app.js — Phase 9E Real Application-Level Endurance Harness.
 *
 * Launches a REAL Quasnooze backend subprocess against an isolated temporary
 * PINCH_DATA directory, drives realistic paced HTTP workloads (plus optional
 * headless Chromium navigation when Playwright is installed), performs a real
 * backend restart mid-run to verify persistence, checks demo-to-metrics
 * isolation, and records periodic time-series resource & latency trends.
 *
 * Configurable wall-clock durations:
 *   node scripts/endurance-app.js --duration=5m    # PR validation (300s)
 *   node scripts/endurance-app.js --duration=30m   # extended local validation
 *   node scripts/endurance-app.js --duration=2h    # release candidate validation
 *   node scripts/endurance-app.js --duration=8h    # overnight testing
 *   node scripts/endurance-app.js --duration=15s   # quick smoke check (NOT endurance)
 *
 * Never modifies real user data. Never claims hours of endurance unless that
 * exact wall-clock duration actually completed.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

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
  const loopDelay = monitorEventLoopDelay({ resolution: 20 });
  loopDelay.enable();

  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  const snapshotIntervalMs = Math.max(5_000, Math.min(60_000, Math.floor(targetMs / 6)));
  const snapshots = [];
  const allLatenciesMs = [];
  let errors = 0;
  let cancellations = 0;
  let restartVerified = false;
  let demoMetricsIsolated = true;
  let cycles = 0;
  let browserMode = "http_backend_only_chromium_unavailable";
  let browser = null;
  let backend = null;

  try {
    backend = await spawnBackend(dataDir, port);

    // Optional real Chromium probe when Playwright + browser binary are installed.
    const chromium = await tryLoadPlaywright();
    if (chromium) {
      try {
        browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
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
    let prevCpu = process.cpuUsage();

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

        // 3. Periodic flagship demo + metrics isolation check
        if (cycles % 3 === 1) {
          const prop = await fetch(`${backend.origin}/api/beta/flagship-demo`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "propose" }),
          });
          const propJson = await prop.json();
          if (propJson.planId) {
            await fetch(`${backend.origin}/api/beta/flagship-demo`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ action: "execute", planId: propJson.planId, approved: true }),
            });
            await fetch(`${backend.origin}/api/beta/flagship-demo`, { method: "DELETE" });
          }
          const mRes = await fetch(`${backend.origin}/api/beta/metrics`);
          const mJson = await mRes.json();
          if (mJson.tasksCompleted !== 0 || mJson.operationsVerified !== 0) {
            demoMetricsIsolated = false;
          }
        }

        // 4. Optional Chromium real-page visit every 5th cycle
        if (browser && cycles % 5 === 1) {
          const page = await browser.newPage();
          await page.goto(`${backend.origin}/beta.html`, { waitUntil: "domcontentloaded" });
          await page.close();
        }

        // 5. Intentional mid-flight abort cancellation check
        if (cycles % 4 === 0) {
          const ac = new AbortController();
          setTimeout(() => ac.abort(), 1).unref?.();
          try {
            await fetch(`${backend.origin}/api/beta/readiness`, { signal: ac.signal });
          } catch {
            cancellations += 1;
          }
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
      } catch (err) {
        errors += 1;
        console.error(`[endurance] cycle ${cycles} error:`, err.message);
      }

      const now = performance.now();
      if (now >= nextSnapshotAt) {
        const cpuDelta = process.cpuUsage(prevCpu);
        prevCpu = process.cpuUsage();
        const mem = process.memoryUsage();
        let backendRssMb = null;
        try {
          const stat = readFileSync(`/proc/${backend.child.pid}/status`, "utf8");
          const match = /VmRSS:\s+(\d+)\s+kB/.exec(stat);
          if (match) backendRssMb = Math.round((Number(match[1]) / 1024) * 100) / 100;
        } catch {}
        snapshots.push({
          elapsedSec: Math.round((now - t0) / 1000),
          cycles,
          errors,
          backendRssMb,
          driverRssMb: Math.round((mem.rss / 1048576) * 100) / 100,
          driverCpuMs: Math.round((cpuDelta.user + cpuDelta.system) / 1000),
          eventLoopP50Ms: Math.round((loopDelay.percentile(50) / 1e6) * 100) / 100,
          eventLoopP99Ms: Math.round((loopDelay.percentile(99) / 1e6) * 100) / 100,
          activeHandles: process._getActiveHandles ? process._getActiveHandles().length : null,
          windowLatencyMedianMs: pct(windowLatencies, 50),
          windowLatencyP95Ms: pct(windowLatencies, 95),
          tempStorageBytes: dirSizeBytes(dataDir),
        });
        windowLatencies = [];
        loopDelay.reset();
        nextSnapshotAt = now + snapshotIntervalMs;
      }

      // Realistic pacing pause
      await sleep(Math.min(500, Math.max(50, Math.floor(targetMs / 40))));
    }

    // Warm-up-adjusted backend RSS trend
    const rssPts = snapshots.filter((s) => typeof s.backendRssMb === "number");
    let rssSlopeMbPerMin = null;
    if (rssPts.length >= 2) {
      const startPt = rssPts[Math.min(1, rssPts.length - 1)];
      const endPt = rssPts[rssPts.length - 1];
      const dMin = (endPt.elapsedSec - startPt.elapsedSec) / 60;
      if (dMin > 0) rssSlopeMbPerMin = Math.round(((endPt.backendRssMb - startPt.backendRssMb) / dMin) * 100) / 100;
    }

    const elapsedMs = Math.round(performance.now() - t0);
    const report = {
      schemaVersion: 1,
      classification,
      requestedDuration: durationLabel,
      actualWallClockMs: elapsedMs,
      actualWallClockSec: Math.round(elapsedMs / 100) / 10,
      startedAt,
      completedAt: new Date().toISOString(),
      browserMode,
      cyclesCompleted: cycles,
      errors,
      cancellationsObserved: cancellations,
      restartVerified,
      demoMetricsIsolated,
      latencyMs: {
        overallMedian: pct(allLatenciesMs, 50),
        overallP95: pct(allLatenciesMs, 95),
      },
      rssSlopeMbPerMin,
      snapshots,
      status: errors === 0 && restartVerified && demoMetricsIsolated ? "pass" : "fail",
    };

    const outDir = resolve("reports");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "phase9-endurance-report.json"), JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.status === "pass" ? 0 : 1;
  } finally {
    loopDelay.disable();
    if (browser) await browser.close().catch(() => {});
    if (backend) await stopBackend(backend.child);
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[endurance] fatal:", err);
  process.exit(1);
});
