#!/usr/bin/env node
/**
 * scripts/validate-product.js — one-command local product validation.
 *
 *   npm run validate:product
 *   npm run validate:product -- --real-model --out validation-report.json
 *   npm run validate:product -- --voice-hardware
 *
 * Emits strictly PASS / FAIL / BLOCKED / NOT RUN / NOT APPLICABLE with NO
 * personal user paths, tokens, transcripts, or fabricated results.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import os from "node:os";
import { recommendOllamaModel } from "../src/model-choice.js";

const argv = process.argv.slice(2);
const wantRealModel = argv.includes("--real-model");
const wantVoiceHardware = argv.includes("--voice-hardware");
const wantJson = argv.includes("--json");
const outIdx = argv.indexOf("--out");
const outPath = outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1] : "";

function runStep(id, label, cmd, args, { env } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 20 * 1024 * 1024,
  });
  const ms = Date.now() - t0;
  const tail = `${r.stdout || ""}\n${r.stderr || ""}`.trim().split("\n").slice(-6).join("\n");
  return {
    id,
    label,
    status: r.status === 0 ? "PASS" : r.status === 2 ? "BLOCKED" : "FAIL",
    exitCode: r.status,
    durationMs: ms,
    summary: r.status === 0 ? "ok" : tail.slice(0, 400),
  };
}

function hasPlaywright() {
  const probe = spawnSync(process.execPath, ["-e", "try{require('playwright')}catch{require('playwright-core')}"], { encoding: "utf8" });
  return probe.status === 0;
}

const rec = recommendOllamaModel({ totalMemBytes: os.totalmem() });
const report = {
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    ramGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    recommendedModel: rec.model,
  },
  checks: [],
};

// 1. Automated test suite
report.checks.push(runStep("tests", "Automated unit & integration tests (node --test)", process.execPath, ["--test"]));

// 2. Security & static audit
report.checks.push(runStep("audit", "Security & static audit (scripts/audit.js)", process.execPath, ["scripts/audit.js"]));

// 3. Deterministic bench freshness
report.checks.push(runStep("bench", "Quasnooze Bench baseline freshness", process.execPath, ["scripts/bench.js", "--check", "--no-suite"]));

// 4. Static demo preview integrity
report.checks.push(runStep("demo_site", "Static demo site parity check", process.execPath, ["scripts/build-demo-site.js", "--check"]));

// 5. Real-model benchmark harness (fixture sanity — NOT real-model evidence)
report.checks.push(runStep("benchmark_fixture", "Benchmark harness math/scoring check (--fixture)", process.execPath, ["scripts/benchmark-real.js", "--fixture", "--json"]));

// 6. Browser UI & accessibility checks
if (hasPlaywright()) {
  report.checks.push(runStep("desktop_ui", "Desktop multi-screen UI checks (Chromium)", process.execPath, ["scripts/check-desktop-ui.cjs"]));
  report.checks.push(runStep("desktop_a11y", "Desktop keyboard/dialog accessibility checks (Chromium)", process.execPath, ["scripts/check-desktop-accessibility.cjs"]));
} else {
  report.checks.push({
    id: "desktop_ui",
    label: "Desktop multi-screen UI checks (Chromium)",
    status: "BLOCKED",
    durationMs: 0,
    summary: "Playwright / Chromium not installed in this environment. Runs in GitHub Actions `desktop-ui` job.",
  });
  report.checks.push({
    id: "desktop_a11y",
    label: "Desktop keyboard/dialog accessibility checks (Chromium)",
    status: "BLOCKED",
    durationMs: 0,
    summary: "Playwright / Chromium not installed in this environment. Runs in GitHub Actions `desktop-ui` job.",
  });
}

// 7. Windows companion compile & speech prerequisite doctor
if (process.platform === "win32") {
  report.checks.push(runStep("windows_doctor", "Windows desktop doctor (--self-test)", process.execPath, ["scripts/desktop-doctor.js", "--self-test"]));
} else {
  report.checks.push({
    id: "windows_doctor",
    label: "Windows desktop doctor (--self-test)",
    status: "NOT APPLICABLE",
    durationMs: 0,
    summary: "Native Windows companion requires Windows 10/11 (runs in CI `windows-desktop` job and on Windows laptops).",
  });
}

// 8. Opt-in real Ollama benchmark
if (wantRealModel) {
  report.checks.push(runStep("benchmark_real", "Live Ollama model benchmark", process.execPath, ["scripts/benchmark-real.js"]));
} else {
  report.checks.push({
    id: "benchmark_real",
    label: "Live Ollama model benchmark",
    status: "NOT RUN",
    durationMs: 0,
    summary: "Opt-in: pass --real-model when Ollama is running locally.",
  });
}

// 9. Opt-in physical microphone / voice hardware check
if (wantVoiceHardware && process.platform === "win32") {
  report.checks.push(runStep("voice_hardware", "Physical microphone voice hardware evaluation", process.execPath, ["scripts/voice-hardware-capture.js"]));
} else if (wantVoiceHardware) {
  report.checks.push({
    id: "voice_hardware",
    label: "Physical microphone voice hardware evaluation",
    status: "BLOCKED",
    durationMs: 0,
    summary: "Physical Windows microphone evaluation requires a Windows 10/11 host with a microphone.",
  });
} else {
  report.checks.push({
    id: "voice_hardware",
    label: "Physical microphone voice hardware evaluation",
    status: "NOT RUN",
    durationMs: 0,
    summary: "Opt-in: pass --voice-hardware on Windows 10/11 with microphone consent.",
  });
}

const hasFail = report.checks.some((c) => c.status === "FAIL");
report.overall = hasFail ? "FAIL" : "PASS_WITH_LIMITATIONS";

if (outPath) writeFileSync(outPath, JSON.stringify(report, null, 2));
if (wantJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nQuasnooze Product Validation — ${report.overall}`);
  console.log(`  host: ${report.environment.platform}/${report.environment.arch} · Node ${report.environment.node} · RAM ${report.environment.ramGb} GB · recommended: ${report.environment.recommendedModel}\n`);
  for (const c of report.checks) {
    console.log(`  [${c.status.padEnd(14)}] ${c.label} (${c.durationMs} ms)`);
    if (c.status !== "PASS" && c.summary) {
      console.log(`                   ${c.summary.split("\n")[0]}`);
    }
  }
  console.log("\nWindows laptop full check:\n  pwsh -File scripts/validate-product.ps1 -RealModel\n");
}
process.exit(hasFail ? 1 : 0);
