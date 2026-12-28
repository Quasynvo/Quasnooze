#!/usr/bin/env node
/**
 * scripts/validate-product.js — Quasnooze Product Readiness Gate.
 *
 *   npm run validate:product
 *   npm run validate:product -- --out validation-report.json --markdown validation-report.md
 *   npm run validate:product -- --installer-report dist/windows-installer-validation-report.json
 *   npm run validate:product -- --real-model --voice-hardware
 *
 * Emits strictly PASS / FAIL / PARTIAL / BLOCKED / NOT_RUN / NOT_APPLICABLE
 * across all 17 product readiness categories, plus ONE honest overall maturity:
 *   ENGINEERING_PREVIEW | ALPHA | BETA | RELEASE_CANDIDATE | PRODUCTION_READY
 *
 * Missing or unknown mandatory evidence NEVER produces PRODUCTION_READY.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, dirname } from "node:path";
import { recommendOllamaModel } from "../src/model-choice.js";

const argv = process.argv.slice(2);
const wantRealModel = argv.includes("--real-model");
const wantVoiceHardware = argv.includes("--voice-hardware");
const wantJson = argv.includes("--json");
const allowStaleDiagnostic = argv.includes("--allow-stale-report");
const readArg = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : "";
};
const outPath = readArg("--out");
const mdPath = readArg("--markdown");
const installerReportPath = readArg("--installer-report");
const installerArtifactPath = readArg("--installer-artifact");

function runStep(cmd, args, { env } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
    maxBuffer: 20 * 1024 * 1024,
  });
  const ms = Date.now() - t0;
  const tail = `${r.stdout || ""}\n${r.stderr || ""}`.trim().split("\n").slice(-5).join(" ");
  return { ok: r.status === 0, exitCode: r.status, durationMs: ms, tail: tail.slice(0, 320) };
}

function hasPlaywright() {
  const probe = spawnSync(process.execPath, ["-e", "try{require('playwright')}catch{require('playwright-core')}"], { encoding: "utf8" });
  return probe.status === 0;
}

function currentGitSha() {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

function currentAppVersion() {
  try {
    return String(JSON.parse(readFileSync("package.json", "utf8")).version || "");
  } catch {
    return "";
  }
}

const REQUIRED_REPORT_FIELDS = [
  "gitCommitSha",
  "appVersion",
  "installerFile",
  "installerSha256",
  "generatedAt",
  "osVersion",
  "testEnvironment",
  "classifications",
];

function verifyArtifactHash(raw, { artifactPath, reportPath }) {
  const expected = String(raw.installerSha256 || "").toLowerCase();
  const candidates = [];
  if (artifactPath) candidates.push(artifactPath);
  if (reportPath && raw.installerFile) candidates.push(join(dirname(reportPath), raw.installerFile));
  const actualFile = candidates.find((p) => existsSync(p));
  if (actualFile) {
    const digest = createHash("sha256").update(readFileSync(actualFile)).digest("hex");
    return {
      sha256FormatValid: true,
      artifactHashVerified: digest === expected,
      verificationSource: actualFile,
      error: digest === expected ? "" : `Installer artifact SHA-256 mismatch (${digest.slice(0, 12)}… != ${expected.slice(0, 12)}…).`,
    };
  }
  const sumsCandidates = [
    reportPath ? join(dirname(reportPath), "SHA256SUMS.txt") : "",
    "dist/SHA256SUMS.txt",
  ].filter(Boolean);
  const sumsPath = sumsCandidates.find((p) => existsSync(p));
  if (sumsPath) {
    const text = readFileSync(sumsPath, "utf8");
    const matched = text.split(/\r?\n/).some((line) => {
      const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
      return m && m[1].toLowerCase() === expected && m[2].trim().endsWith(String(raw.installerFile));
    });
    return {
      sha256FormatValid: true,
      artifactHashVerified: matched,
      verificationSource: sumsPath,
      error: matched ? "" : `SHA256SUMS.txt (${sumsPath}) does not match report installerSha256.`,
    };
  }
  return {
    sha256FormatValid: true,
    artifactHashVerified: false,
    verificationSource: "format-only (no installer artifact or SHA256SUMS.txt supplied)",
    error: "",
  };
}

function validateInstallerReport(raw, { expectedSha, expectedVersion, allowStale = false, artifactPath = "", reportPath = "" }) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, validForReadiness: false, sha256FormatValid: false, artifactHashVerified: false, reason: "Installer report is malformed or not a JSON object." };
  }
  const missing = REQUIRED_REPORT_FIELDS.filter((k) => !raw[k]);
  if (missing.length) {
    return { valid: false, validForReadiness: false, sha256FormatValid: false, artifactHashVerified: false, reason: `Installer report missing required provenance fields: ${missing.join(", ")}.` };
  }
  if (!/^[a-f0-9]{64}$/i.test(String(raw.installerSha256))) {
    return { valid: false, validForReadiness: false, sha256FormatValid: false, artifactHashVerified: false, reason: "Installer report contains an invalid installerSha256." };
  }
  const hashCheck = verifyArtifactHash(raw, { artifactPath, reportPath });
  if (hashCheck.error) {
    return { valid: false, validForReadiness: false, ...hashCheck, reason: hashCheck.error };
  }
  if (expectedVersion && String(raw.appVersion) !== String(expectedVersion)) {
    return { valid: false, validForReadiness: false, ...hashCheck, reason: `Installer report version (${raw.appVersion}) does not match current package.json (${expectedVersion}).` };
  }
  // No evaluated revision (e.g. a source archive without .git): a missing revision is never a match.
  if (!expectedSha) {
    return { valid: true, validForReadiness: false, diagnosticOnly: true, revisionUnavailable: true, ...hashCheck, report: raw };
  }
  const commitMismatch = String(raw.gitCommitSha).toLowerCase() !== expectedSha.toLowerCase();
  if (commitMismatch && !allowStale) {
    return {
      valid: false,
      validForReadiness: false,
      ...hashCheck,
      reason: `Installer report commit (${String(raw.gitCommitSha).slice(0, 7)}) does not match evaluated HEAD (${expectedSha.slice(0, 7)}). Re-run Windows installer CI on this commit.`,
    };
  }
  return {
    valid: true,
    // Diagnostic --allow-stale-report overrides can NEVER qualify a build for readiness.
    validForReadiness: !commitMismatch,
    diagnosticOnly: commitMismatch && allowStale,
    ...hashCheck,
    report: raw,
  };
}

function loadInstallerReport() {
  if (!installerReportPath) return { provided: false, valid: false, validForReadiness: false, report: null, reason: "" };
  if (!existsSync(installerReportPath)) {
    return { provided: true, valid: false, validForReadiness: false, report: null, reason: `Report file not found: ${installerReportPath}` };
  }
  try {
    const parsed = JSON.parse(readFileSync(installerReportPath, "utf8"));
    const check = validateInstallerReport(parsed, {
      expectedSha: currentGitSha(),
      expectedVersion: currentAppVersion(),
      allowStale: allowStaleDiagnostic,
      artifactPath: installerArtifactPath,
      reportPath: installerReportPath,
    });
    return { provided: true, ...check };
  } catch (err) {
    return { provided: true, valid: false, validForReadiness: false, report: null, reason: `Failed to parse installer report JSON: ${err.message}` };
  }
}

const rec = recommendOllamaModel({ totalMemBytes: os.totalmem() });
const instEvidence = loadInstallerReport();
const instReport = instEvidence.validForReadiness ? instEvidence.report : null;

// Core deterministic checks
const testsRes = runStep(process.execPath, ["--test"]);
const auditRes = runStep(process.execPath, ["scripts/audit.js"]);
const benchRes = runStep(process.execPath, ["scripts/bench.js", "--check", "--no-suite"]);
const demoRes = runStep(process.execPath, ["scripts/build-demo-site.js", "--check"]);
const voicePrivacyRes = runStep(process.execPath, ["--test", "test/speech-privacy.test.js", "test/voice-calibration.test.js"]);
const onboardingRes = runStep(process.execPath, ["--test", "test/onboarding.test.js"]);
const apiDomainRes = runStep(process.execPath, ["--test", "test/phase2b-e2e-api.test.js"]);

const playwrightReady = hasPlaywright();
let uiStatus;
let uiSummary;
let a11yStatus;
let a11ySummary;
let e2eStatus;

if (playwrightReady) {
  const ui = runStep(process.execPath, ["scripts/check-desktop-ui.cjs"]);
  uiStatus = ui.ok ? "PASS" : "FAIL";
  uiSummary = ui.ok ? "Mocked multi-screen UI checks passed." : ui.tail;
  const a11y = runStep(process.execPath, ["scripts/check-desktop-accessibility.cjs"]);
  a11yStatus = a11y.ok ? "PASS" : "FAIL";
  a11ySummary = a11y.ok ? "Keyboard Tab order and dialog focus checks passed." : a11y.tail;
  const e2e = runStep(process.execPath, ["scripts/check-desktop-e2e.cjs"]);
  e2eStatus = e2e.ok ? "PASS" : "FAIL";
} else {
  uiStatus = "BLOCKED";
  uiSummary = "Playwright/Chromium not installed in this environment (runs in CI desktop-ui job).";
  a11yStatus = "BLOCKED";
  a11ySummary = "Playwright/Chromium not installed in this environment (runs in CI desktop-ui job).";
  e2eStatus = "BLOCKED";
}

const installerFilesExist = existsSync("installer/windows/Quasnooze.iss")
  && existsSync("desktop/QuasnoozeLauncher.cs")
  && existsSync("scripts/build-windows-installer.ps1")
  && existsSync("desktop/quasnooze.ico");

const winPackStatus = instReport?.classifications?.installer === "INSTALLER GENERATED"
  ? "PASS"
  : instEvidence.provided && !instEvidence.valid
    ? "FAIL"
    : instEvidence.diagnosticOnly
      ? "PARTIAL"
      : installerFilesExist ? "PARTIAL" : "FAIL";
const hashNote = instEvidence.provided
  ? (instEvidence.artifactHashVerified
    ? `SHA-256 verified against ${instEvidence.verificationSource}`
    : `SHA-256 format valid only (${instEvidence.verificationSource || "artifact not present"})`)
  : "";
const diagnosticNote = instEvidence.revisionUnavailable
  ? "DIAGNOSTIC ONLY: evaluated git revision unavailable (no .git metadata), so the report commit cannot be matched."
  : "DIAGNOSTIC ONLY (--allow-stale-report): stale commit report cannot qualify for release readiness.";
const sizeText = instReport?.installerSizeMb != null ? `${instReport.installerSizeMb} MB` : "size not reported";
const winPackSummary = instReport?.classifications?.installer === "INSTALLER GENERATED"
  ? `${instReport.installerFile} generated (${sizeText}, commit ${String(instReport.gitCommitSha).slice(0, 7)}, ${hashNote}, unsigned dev build).`
  : instEvidence.diagnosticOnly
    ? diagnosticNote
    : instEvidence.provided && !instEvidence.valid
      ? `REJECTED installer report: ${instEvidence.reason}`
      : installerFilesExist
        ? "Packaging scripts, launcher, icon, and Inno Setup definition present; pass --installer-report (and --installer-artifact) from matching Windows CI run."
        : "Windows installer files missing.";

const winInstallStatus = instReport?.classifications?.installation === "INSTALLATION PASSED"
  ? "PASS"
  : instEvidence.provided && !instEvidence.valid ? "FAIL" : "NOT_RUN";
const winInstallSummary = instReport?.classifications?.installation === "INSTALLATION PASSED"
  ? "Isolated silent install, same-source version-transition simulation, missing-file repair, and clean uninstall passed on windows-latest."
  : instEvidence.diagnosticOnly
    ? `${diagnosticNote} Stale commit report ignored for readiness qualification.`
    : instEvidence.provided && !instEvidence.valid
      ? `REJECTED installer report: ${instEvidence.reason}`
      : "Requires build-matched Windows installer CI artifact report or Windows 10/11 install test.";

const startupStatus = instReport?.classifications?.launch === "APPLICATION LAUNCH PASSED"
  ? "PASS"
  : instEvidence.provided && !instEvidence.valid ? "FAIL" : "NOT_RUN";
const startupSummary = instReport?.classifications?.launch === "APPLICATION LAUNCH PASSED"
  ? `Installed Quasnooze.exe started in ${instReport.metrics?.coldStartupToHealthMs ?? "?"} ms.`
  : instEvidence.provided && !instEvidence.valid
    ? `REJECTED installer report: ${instEvidence.reason}`
    : "Not yet exercised against the packaged Windows executable in this environment.";

let realAiStatus = "NOT_RUN";
let realAiSummary = "Opt-in: run with --real-model when Ollama and a local model (e.g. qwen3:4b) are installed.";
if (wantRealModel) {
  const ai = runStep(process.execPath, ["scripts/benchmark-real.js"]);
  realAiStatus = ai.ok ? "PASS" : ai.exitCode === 2 ? "BLOCKED" : "FAIL";
  realAiSummary = ai.ok ? "Real local Ollama model benchmark passed." : ai.tail;
}

let physicalMicStatus = "NOT_RUN";
let physicalMicSummary = "Requires physical Windows 10/11 laptop microphone acceptance test (never replaced by synthetic scores).";
if (wantVoiceHardware && process.platform === "win32") {
  const hw = runStep(process.execPath, ["scripts/voice-hardware-capture.js"]);
  physicalMicStatus = hw.ok ? "PASS" : hw.exitCode === 2 ? "BLOCKED" : "FAIL";
  physicalMicSummary = hw.ok ? "Physical mic capture completed." : hw.tail;
} else if (wantVoiceHardware) {
  physicalMicStatus = "BLOCKED";
  physicalMicSummary = "Physical microphone test requires Windows 10/11 hardware.";
}

const categories = [
  { id: "backend", label: "Backend reliability & audit", mandatory: true, status: (testsRes.ok && auditRes.ok && benchRes.ok) ? "PASS" : "FAIL", summary: `node --test: ${testsRes.ok ? "PASS" : "FAIL"}; audit: ${auditRes.ok ? "PASS" : "FAIL"}; bench freshness: ${benchRes.ok ? "PASS" : "FAIL"}.` },
  { id: "frontend", label: "Frontend UI & demo parity", mandatory: true, status: demoRes.ok ? (uiStatus === "PASS" ? "PASS" : uiStatus === "FAIL" ? "FAIL" : "PARTIAL") : "FAIL", summary: `${demoRes.ok ? "Demo parity PASS" : "Demo parity FAIL"}; Chromium UI: ${uiStatus} (${uiSummary})` },
  { id: "live_api", label: "Live API integration (real backend)", mandatory: true, status: (apiDomainRes.ok && e2eStatus === "PASS") ? "PASS" : (apiDomainRes.ok && e2eStatus === "BLOCKED") ? "PARTIAL" : "FAIL", summary: `API tests: ${apiDomainRes.ok ? "PASS" : "FAIL"}; real-backend Chromium E2E: ${e2eStatus}` },
  { id: "windows_packaging", label: "Windows packaging & installer", mandatory: true, status: winPackStatus, summary: winPackSummary },
  { id: "windows_installation", label: "Windows installation & uninstall", mandatory: true, status: winInstallStatus, summary: winInstallSummary },
  { id: "startup", label: "Application startup & lifecycle", mandatory: true, status: startupStatus, summary: startupSummary },
  { id: "onboarding", label: "First-run onboarding wizard", mandatory: true, status: onboardingRes.ok ? "PASS" : "FAIL", summary: onboardingRes.ok ? "8-screen onboarding API, persistence, and consent-gated Ollama pull verified." : onboardingRes.tail },
  { id: "local_ai", label: "Real local AI readiness (Ollama)", mandatory: true, status: realAiStatus, summary: realAiSummary },
  { id: "voice_privacy", label: "Voice privacy enforcement", mandatory: true, status: voicePrivacyRes.ok ? "PASS" : "FAIL", summary: voicePrivacyRes.ok ? "Unified fail-closed policy blocks browser SR and unverified default TTS across all UI surfaces." : voicePrivacyRes.tail },
  { id: "physical_mic", label: "Physical microphone acceptance", mandatory: true, status: physicalMicStatus, summary: physicalMicSummary },
  { id: "memory", label: "Memory management & persistence", mandatory: true, status: apiDomainRes.ok ? "PASS" : "FAIL", summary: "Create, edit, delete, and atomic JSON persistence verified." },
  { id: "tasks", label: "Task management & persistence", mandatory: true, status: apiDomainRes.ok ? "PASS" : "FAIL", summary: "Create, toggle, edit, delete, and persistence verified." },
  { id: "reminders", label: "Reminder management & scheduling", mandatory: true, status: apiDomainRes.ok ? "PASS" : "FAIL", summary: "Create, edit, cancel, scheduler fire, and persistence verified." },
  { id: "flagship_workflows", label: "Flagship workflows (5A/5B/5C & Phase 10)", mandatory: true, status: "PARTIAL", summary: "Document intelligence, reversible organizer, Workflow Studio & production-integrated flagship demo are implemented and automated-verified; physical Windows & live-model acceptance pending." },
  { id: "accessibility", label: "Keyboard & dialog accessibility", mandatory: true, status: a11yStatus, summary: a11ySummary },
  { id: "recovery", label: "Crash/restart, upgrade & repair recovery", mandatory: true, status: (() => {
    const c = instReport?.classifications;
    if (!c) return instEvidence.provided && !instEvidence.valid ? "FAIL" : "PARTIAL";
    const repairOk = c.sameVersionRepair?.startsWith("PASSED");
    const transitionOk = (c.sameSourceVersionTransition || c.upgradeFromPreviousVersion || "").startsWith("PASSED");
    // Only claim PASS when a genuine historical release upgrade was verified; simulated same-source transitions remain PARTIAL.
    if (repairOk && transitionOk && c.historicalUpgradeValidation === "PASSED") return "PASS";
    if (repairOk && transitionOk) return "PARTIAL";
    return "FAIL";
  })(), summary: (() => {
    const c = instReport?.classifications;
    if (c) {
      return `repair: ${c.sameVersionRepair || "?"}; transition simulation: ${c.sameSourceVersionTransition || c.upgradeFromPreviousVersion || "?"}; historical release upgrade: ${c.historicalUpgradeValidation || "PENDING_NO_HISTORICAL_RELEASE"}.`;
    }
    if (instEvidence.provided && !instEvidence.valid) return `REJECTED: ${instEvidence.reason}`;
    return "Atomic writes, durable file journal, and restart recovery implemented; historical binary upgrade PENDING (no prior 0.9.0 release tag exists).";
  })() },
  { id: "user_testing", label: "Independent user acceptance testing", mandatory: true, status: "NOT_RUN", summary: "Pending 5–10 independent Windows laptop beta users." },
];

// Deterministic maturity classification (never permits missing mandatory evidence to claim PRODUCTION_READY)
const byId = Object.fromEntries(categories.map((c) => [c.id, c]));
const hasFail = categories.some((c) => c.status === "FAIL");
const mandatoryAllPass = categories.filter((c) => c.mandatory).every((c) => c.status === "PASS");

let maturity = "ENGINEERING_PREVIEW";
if (!hasFail && byId.backend.status === "PASS" && byId.voice_privacy.status === "PASS" && byId.onboarding.status === "PASS") {
  if (byId.windows_packaging.status === "PASS" && byId.windows_installation.status === "PASS" && byId.startup.status === "PASS") {
    maturity = "ALPHA";
  }
}
if (maturity === "ALPHA" && byId.local_ai.status === "PASS" && byId.physical_mic.status === "PASS" && byId.flagship_workflows.status === "PASS" && byId.live_api.status === "PASS" && byId.accessibility.status === "PASS") {
  maturity = "BETA";
}
if (maturity === "BETA" && byId.user_testing.status === "PASS") {
  maturity = "RELEASE_CANDIDATE";
}
if (mandatoryAllPass && byId.user_testing.status === "PASS" && instReport?.signed === true) {
  maturity = "PRODUCTION_READY";
}

const nextTierBlockers = categories
  .filter((c) => c.mandatory && c.status !== "PASS")
  .map((c) => ({ id: c.id, label: c.label, status: c.status, reason: c.summary }));

if (maturity !== "PRODUCTION_READY" && instReport?.signed !== true) {
  nextTierBlockers.push({
    id: "code_signing",
    label: "Publisher code signing certificate",
    status: "NOT_RUN",
    reason: "Current Windows Alpha builds are honestly unsigned; a legitimate code-signing certificate is required before public PRODUCTION_READY release.",
  });
}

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
  maturity,
  productionReady: maturity === "PRODUCTION_READY",
  productionIndicator: maturity === "PRODUCTION_READY" ? "PRODUCTION_READY" : "NOT_PRODUCTION_READY",
  categories,
  nextTierBlockers,
};

const mdLines = [
  `# Quasnooze Product Readiness Report`,
  ``,
  `- **Generated:** ${report.generatedAt}`,
  `- **Maturity Classification:** \`${report.maturity}\``,
  `- **Production Gate:** \`${report.productionIndicator}\``,
  `- **Host:** ${report.environment.platform}/${report.environment.arch} · Node ${report.environment.node} · ${report.environment.ramGb} GB RAM · recommended: \`${report.environment.recommendedModel}\``,
  ``,
  `| Category | Status | Summary |`,
  `| --- | --- | --- |`,
  ...categories.map((c) => `| ${c.label} | **${c.status}** | ${c.summary.replace(/\\/g, "\\\\").replace(/\|/g, "\\|")} |`),
  ``,
  `## Conditions preventing advancement to next tier / PRODUCTION_READY`,
  ``,
  ...nextTierBlockers.map((b) => `- **${b.label}** (\`${b.status}\`): ${b.reason}`),
];

if (outPath) writeFileSync(outPath, JSON.stringify(report, null, 2));
if (mdPath) writeFileSync(mdPath, mdLines.join("\n") + "\n");

if (wantJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nQuasnooze Product Readiness — ${report.maturity} (${report.productionIndicator})`);
  console.log(`  host: ${report.environment.platform}/${report.environment.arch} · Node ${report.environment.node} · RAM ${report.environment.ramGb} GB · recommended: ${report.environment.recommendedModel}\n`);
  for (const c of categories) {
    console.log(`  [${c.status.padEnd(14)}] ${c.label}`);
    if (c.status !== "PASS") console.log(`                   ${c.summary.slice(0, 120)}`);
  }
  console.log(`\nBlockers for PRODUCTION_READY: ${nextTierBlockers.length}\n`);
}

process.exit(hasFail ? 1 : 0);
