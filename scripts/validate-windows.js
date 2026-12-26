#!/usr/bin/env node
/**
 * scripts/validate-windows.js — One-command Windows validation orchestrator.
 *
 *   npm run validate:windows
 *   npm run validate:windows -- --model qwen3:4b --out reports/windows-validation.json
 *   npm run validate:windows -- --installer-report dist/windows-installer-validation-report.json
 *
 * Reuses existing Quasnooze validation/evaluation scripts without duplicating
 * scoring logic, never auto-downloads models, never activates the microphone,
 * never reads personal documents, and never uploads data.
 *
 * Emits strict statuses: PASS | FAIL | BLOCKED | PARTIAL | NOT_RUN.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";

const argv = process.argv.slice(2);
const readArg = (flag, fallback = "") => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const model = readArg("--model", "qwen3:4b");
const outPath = resolve(readArg("--out", join("reports", "windows-validation.json")));
const mdPath = resolve(readArg("--markdown", join("reports", "windows-validation.md")));
const installerReport = readArg("--installer-report", "");
const isWindows = process.platform === "win32";

function runCmd(cmd, args, { env = null, timeout = 300_000 } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout,
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 20 * 1024 * 1024,
  });
  const tail = `${r.stdout || ""}\n${r.stderr || ""}`.trim().split("\n").slice(-6).join(" ").slice(0, 320);
  return {
    ok: r.status === 0,
    exitCode: r.status,
    durationMs: Date.now() - t0,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    error: r.error ? String(r.error.message || r.error) : "",
    tail,
  };
}

function redact(text) {
  const home = os.homedir();
  let s = String(text || "");
  if (home) s = s.split(home).join("<HOME>");
  return s.replace(/(?:sk-|ghp_|gho_|xox[abp]-)[A-Za-z0-9_-]{8,}/g, "<REDACTED>");
}

function checkOllama(targetModel) {
  const list = runCmd("ollama", ["list"], { timeout: 15_000 });
  if (list.error || list.exitCode !== 0) {
    return {
      status: "BLOCKED",
      available: false,
      modelPresent: false,
      models: [],
      selectedDigest: null,
      detail: list.error ? "Ollama CLI not installed or not on PATH." : `Ollama unreachable: ${redact(list.tail)}`,
    };
  }
  const lines = list.stdout.split(/\r?\n/).slice(1).map((l) => l.trim()).filter(Boolean);
  const models = lines.map((line) => {
    const parts = line.split(/\s+/);
    return { name: parts[0], id: parts[1] || "", size: parts[2] ? `${parts[2]} ${parts[3] || ""}`.trim() : "" };
  });
  const match = models.find((m) => m.name === targetModel || m.name.startsWith(`${targetModel}:`));
  return {
    status: match ? "PASS" : "BLOCKED",
    available: true,
    modelPresent: Boolean(match),
    models,
    selectedDigest: match?.id || null,
    detail: match
      ? `Ollama running with ${match.name} (digest ${match.id || "unknown"}).`
      : `Ollama reachable (${models.length} model(s)), but requested model "${targetModel}" is not installed. Run: ollama pull ${targetModel}`,
  };
}

const checks = [];
const addCheck = (id, label, status, detail, extra = {}) => {
  checks.push({ id, label, status, detail: redact(detail), ...extra });
};

// 1. Runtime check
const nodeMajor = Number(process.versions.node.split(".")[0]);
addCheck(
  "runtime",
  "Node.js runtime (>= 22)",
  nodeMajor >= 22 ? "PASS" : "FAIL",
  `Node ${process.versions.node} on ${process.platform}/${process.arch}${isWindows ? "" : " (non-Windows host — does NOT verify physical Windows hardware)"}`,
);

// 2. Git commit / app version
const gitSha = runCmd("git", ["rev-parse", "HEAD"], { timeout: 10_000 }).stdout.trim() || "unknown";
let appVersion = "unknown";
try {
  appVersion = String(JSON.parse(readFileSync("package.json", "utf8")).version || "unknown");
} catch { /* ignore */ }

// 3. Ollama availability + installed model digest (no auto-download)
const ollama = checkOllama(model);
addCheck("ollama", `Local Ollama (${model})`, ollama.status, ollama.detail, {
  modelsInstalled: ollama.models.length,
  selectedDigest: ollama.selectedDigest,
});

// 4. Existing isolated evaluations (only when requested model is installed locally)
if (ollama.modelPresent) {
  const accReport = join("reports", "acceptance-report.json");
  const acc = runCmd(process.execPath, ["scripts/evaluate-acceptance.js", "--model", model], { timeout: 600_000 });
  addCheck(
    "evaluate-acceptance",
    "30-scenario acceptance evaluation",
    acc.ok ? "PASS" : "FAIL",
    acc.ok ? `Completed (${acc.durationMs} ms) -> ${accReport}` : acc.tail,
    { reportRef: existsSync(accReport) ? accReport : null, durationMs: acc.durationMs },
  );

  const aiReport = join("reports", "ai-eval-report.json");
  const ai = runCmd(process.execPath, ["scripts/evaluate-ai.js", "--compare-modes", "--standard", "--model", model], { timeout: 900_000 });
  addCheck(
    "evaluate-ai",
    "Standard AI evaluation (--compare-modes)",
    ai.ok ? "PASS" : "FAIL",
    ai.ok ? `Completed (${ai.durationMs} ms) -> ${aiReport}` : ai.tail,
    { reportRef: existsSync(aiReport) ? aiReport : null, durationMs: ai.durationMs },
  );
} else {
  addCheck("evaluate-acceptance", "30-scenario acceptance evaluation", "BLOCKED", `Skipped: local model "${model}" is not installed (no auto-download).`);
  addCheck("evaluate-ai", "Standard AI evaluation (--compare-modes)", "BLOCKED", `Skipped: local model "${model}" is not installed (no auto-download).`);
}

// 5. Isolated persistence & workflow sanity via existing Phase 13/14 targeted tests
const tmpData = mkdtempSync(join(tmpdirPath(), "qz-winval-"));
try {
  const coreCheck = runCmd(
    process.execPath,
    ["--test", "test/phase12-6-reliability.test.js", "test/phase13-intelligence.test.js"],
    { env: { PINCH_DATA: tmpData, PINCH_NO_OPEN: "1" }, timeout: 120_000 },
  );
  addCheck(
    "persistence-and-workflows",
    "Isolated persistence, TZ & recurring workflow checks",
    coreCheck.ok ? "PASS" : "FAIL",
    coreCheck.ok ? `Passed (${coreCheck.durationMs} ms)` : coreCheck.tail,
    { durationMs: coreCheck.durationMs },
  );
} finally {
  rmSync(tmpData, { recursive: true, force: true });
}

// 6. Voice capability probe (does NOT activate microphone)
if (isWindows && existsSync("scripts/desktop-doctor.js")) {
  const voice = runCmd(process.execPath, ["scripts/desktop-doctor.js", "--json"], { timeout: 30_000 });
  addCheck("voice-capabilities", "Windows voice capability probe (no mic activation)", voice.ok ? "PASS" : "PARTIAL", voice.tail || "Probe completed.");
} else {
  addCheck("voice-capabilities", "Windows voice capability probe (no mic activation)", "NOT_RUN", "Physical Windows host required for native speech probe.");
}

// 7. Installer provenance when supplied
if (installerReport) {
  try {
    const parsed = JSON.parse(readFileSync(installerReport, "utf8"));
    addCheck(
      "installer-provenance",
      "Windows installer validation report",
      parsed?.gitCommitSha === gitSha ? "PASS" : "PARTIAL",
      `Report SHA ${String(parsed?.gitCommitSha || "missing").slice(0, 7)} vs HEAD ${gitSha.slice(0, 7)}.`,
      { reportRef: installerReport },
    );
  } catch (err) {
    addCheck(
      "installer-provenance",
      "Windows installer validation report",
      "FAIL",
      err?.code === "ENOENT"
        ? `Supplied report not found: ${installerReport}`
        : `Unreadable report: ${err.message}`,
    );
  }
} else {
  addCheck("installer-provenance", "Windows installer validation report", "NOT_RUN", "Pass --installer-report <path> to validate a packaged build.");
}

// 8. Reuse existing product readiness gate
const vpArgs = ["scripts/validate-product.js", "--json"];
if (installerReport && existsSync(installerReport)) vpArgs.push("--installer-report", installerReport);
const vp = runCmd(process.execPath, vpArgs, { timeout: 180_000 });
let vpSummary = null;
try {
  vpSummary = JSON.parse(vp.stdout);
} catch { /* fallback to tail */ }
addCheck(
  "product-readiness",
  "Product readiness gate (scripts/validate-product.js)",
  vp.ok ? "PASS" : (vpSummary?.maturity ? "PARTIAL" : "FAIL"),
  vpSummary?.maturity ? `Overall maturity: ${vpSummary.maturity}` : (vp.tail || "Exited non-zero."),
);

const report = {
  schemaVersion: 1,
  kind: "windows-validation-summary",
  generatedAt: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.versions.node,
  physicalWindowsHost: isWindows,
  gitCommitSha: gitSha,
  appVersion,
  requestedModel: model,
  ollama,
  overallMaturity: vpSummary?.maturity || "ENGINEERING_PREVIEW",
  productionReady: false,
  note: isWindows
    ? "Executed on Windows host. No personal documents read, no models downloaded, no microphone activated, no uploads performed."
    : "Executed on a non-Windows host. Physical Windows companion, installer, and native speech remain unverified.",
  checks,
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");

const mdLines = [
  "# Quasnooze Windows Validation Summary",
  "",
  `- **Generated:** ${report.generatedAt}`,
  `- **Commit:** \`${gitSha.slice(0, 7)}\` (v${appVersion})`,
  `- **Host:** \`${process.platform}/${process.arch}\` (physical Windows: **${isWindows ? "yes" : "no"}**)`,
  `- **Model requested:** \`${model}\` (digest: \`${ollama.selectedDigest || "unavailable"}\`)`,
  `- **Overall maturity:** \`${report.overallMaturity}\` (\`productionReady: false\`)`,
  "",
  "| Check | Status | Detail |",
  "|---|---|---|",
  ...checks.map((c) => `| ${c.label} | **${c.status}** | ${c.detail.replace(/\\/g, "\\\\").replace(/\|/g, "\\|")} |`),
  "",
  `> ${report.note}`,
  "",
];
mkdirSync(dirname(mdPath), { recursive: true });
writeFileSync(mdPath, mdLines.join("\n"), "utf8");

if (argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(mdLines.join("\n"));
  console.log(`Saved JSON: ${outPath}`);
  console.log(`Saved MD:   ${mdPath}`);
}

function tmpdirPath() {
  return os.tmpdir();
}
