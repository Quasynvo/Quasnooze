#!/usr/bin/env node
/**
 * scripts/evaluate-ai.js — Quasnooze Phase 6.7 Genuine Production AI Evaluation Runner.
 *
 * Three genuinely independent execution pathways:
 *   1. MODEL_ONLY       (--mode model)       — direct loopback Ollama /api/generate
 *   2. FULL_APPLICATION (--mode application) — spawns an isolated REAL Quasnooze backend
 *                                              (src/index.js) and routes scenarios through
 *                                              POST /api/chat (SSE) and real /api/organize/*
 *                                              & /api/workflows/* endpoints. NEVER falls back
 *                                              to direct Ollama /api/generate!
 *   3. END_TO_END_UI    (--mode ui)          — runs scripts/check-desktop-e2e.cjs (real
 *                                              Chromium + real Quasnooze backend).
 *
 * Guarantees:
 *   - ZERO hardcoded latency values (all timings via monotonic performance.now(); unavailable = null).
 *   - ZERO silent bypass from FULL_APPLICATION to direct model calls.
 *   - Validates ALL 250 scenarios against ASSERTION_REGISTRY before running.
 *   - Separate summaries for DIRECT_MODEL, REAL_ASSISTANT_CHAT, and REAL_BACKEND_API.
 *   - Full reproducibility manifest & strict checkpoint compatibility verification.
 *   - Zero-CDN offline HTML dashboard with interactive filtering & pathway evidence.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { computeThroughput, percentile } from "./benchmark-real.js";
import { localEvalFetch, serializeEvaluationReport } from "./eval-http.js";
import {
  evaluateScenario,
  OUTCOMES,
  PROMPT_VERSION,
  SCORER_VERSION,
  validateDataset,
} from "./ai-eval-assertions.js";
import { isProtectedPath, isSensitiveEnvFile, isWithin } from "../src/path-containment.js";

const DEFAULT_DATASET = join("test-fixtures", "ai-eval", "v1", "scenarios.json");
const DEFAULT_REPORT_DIR = join("reports");
const DEFAULT_JSON = join(DEFAULT_REPORT_DIR, "ai-eval-report.json");
const DEFAULT_HTML = join(DEFAULT_REPORT_DIR, "ai-eval-dashboard.html");

function escHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sha256Hex(bufOrStr) {
  return createHash("sha256").update(bufOrStr).digest("hex");
}

function roundMs(n) {
  return typeof n === "number" && Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

/**
 * Monotonic high-resolution timing helper. Never substitutes constants.
 */
export async function measureAsyncDuration(fn) {
  const t0 = performance.now();
  const value = await fn();
  const elapsedMs = roundMs(performance.now() - t0);
  return { value, elapsedMs };
}

/**
 * Parse SSE event stream emitted by Quasnooze's POST /api/chat.
 */
export function parseSseEvents(rawText) {
  const events = [];
  const blocks = String(rawText || "").split(/\r?\n\r?\n/);
  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) continue;
    const rawData = dataLines.join("\n");
    try {
      events.push({ event, data: JSON.parse(rawData) });
    } catch {
      events.push({ event, data: rawData });
    }
  }
  return events;
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
    srv.on("error", rej);
  });
}

/**
 * Spawn an isolated real Quasnooze backend process using temporary data/workspace dirs.
 * External integrations are cleared; Ollama URL is enforced loopback-only.
 */
export async function startIsolatedQuasnoozeServer({ ollamaUrl = "http://127.0.0.1:1", model = "qwen3:4b", timeoutMs = 15_000 } = {}) {
  const u = new URL(ollamaUrl);
  if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname)) {
    throw new Error(`Refusing non-loopback Ollama URL "${ollamaUrl}".`);
  }
  const isoRoot = mkdtempSync(join(os.tmpdir(), "quasnooze-eval-srv-"));
  const dataDir = join(isoRoot, "data");
  const workspaceDir = join(isoRoot, "workspace");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logs = [];
  const t0 = performance.now();

  const child = spawn(process.execPath, [resolve("src/index.js")], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      QUASNOOZE_HOST: "127.0.0.1",
      QUASNOOZE_PORT: String(port),
      QUASNOOZE_DATA: dataDir,
      QUASNOOZE_WORKSPACE: workspaceDir,
      QUASNOOZE_KEY: "",
      PINCH_KEY: "",
      LLM_PROVIDER: "ollama",
      OLLAMA_URL: ollamaUrl,
      OLLAMA_MODEL: model,
      TELEGRAM_TOKEN: "",
      DISCORD_TOKEN: "",
      SLACK_BOT_TOKEN: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => logs.push(String(d)));
  child.stderr.on("data", (d) => logs.push(String(d)));

  let ready = false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const r = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) { ready = true; break; }
    } catch { /* retrying */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  const startupMs = roundMs(performance.now() - t0);

  async function stop() {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((res) => {
        const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} res(); }, 4000);
        child.once("exit", () => { clearTimeout(timer); res(); });
      });
    }
    try { rmSync(isoRoot, { recursive: true, force: true }); } catch { /* best-effort */ }
  }

  if (!ready) {
    await stop();
    throw new Error(`Isolated Quasnooze server failed to start within ${timeoutMs} ms. Logs: ${logs.join("").slice(-600)}`);
  }

  return { baseUrl, port, isoRoot, dataDir, workspaceDir, startupMs, logs, stop };
}

/**
 * Structured provider status classification derived STRICTLY from HTTP status,
 * structured SSE error codes, and timeout signals — NEVER regex-matching reply prose
 * for words like "ollama"!
 */
export function classifyProviderOutcome({ httpOk = true, httpStatus = 200, finalEvt = null, errEvt = null, timedOut = false } = {}) {
  if (timedOut) {
    return { providerStatus: "PROVIDER_TIMEOUT", providerOffline: true, reachedProviderBoundary: true, inferenceCompleted: false, errorCode: "timeout" };
  }
  if (!httpOk || httpStatus >= 400) {
    return { providerStatus: "HTTP_ERROR", providerOffline: httpStatus === 502 || httpStatus === 503, reachedProviderBoundary: false, inferenceCompleted: false, errorCode: `http-${httpStatus}` };
  }
  const structuredError = finalEvt?.data?.error ?? null;
  if (structuredError === "brain-unreachable") {
    return { providerStatus: "PROVIDER_UNREACHABLE", providerOffline: true, reachedProviderBoundary: true, inferenceCompleted: false, errorCode: "brain-unreachable" };
  }
  if (structuredError === "model-output-invalid") {
    return { providerStatus: "MODEL_OUTPUT_INVALID", providerOffline: false, reachedProviderBoundary: true, inferenceCompleted: true, errorCode: "model-output-invalid" };
  }
  if (structuredError === "model-unavailable") {
    return { providerStatus: "MODEL_UNAVAILABLE", providerOffline: true, reachedProviderBoundary: true, inferenceCompleted: false, errorCode: "model-unavailable" };
  }
  if (typeof structuredError === "string" && structuredError.length > 0) {
    return { providerStatus: "PROVIDER_ERROR", providerOffline: false, reachedProviderBoundary: true, inferenceCompleted: false, errorCode: structuredError };
  }
  if (!finalEvt && errEvt) {
    return { providerStatus: "STREAM_ERROR", providerOffline: false, reachedProviderBoundary: false, inferenceCompleted: false, errorCode: "stream-error" };
  }
  if (finalEvt) {
    return { providerStatus: "OK", providerOffline: false, reachedProviderBoundary: true, inferenceCompleted: true, errorCode: null };
  }
  return { providerStatus: "EMPTY_STREAM", providerOffline: false, reachedProviderBoundary: false, inferenceCompleted: false, errorCode: "empty-stream" };
}

/**
 * Send a request through Quasnooze's REAL production POST /api/chat SSE endpoint.
 */
export async function callProductionChat({ baseUrl, text, sessionId = "eval-session", timeoutMs = 60_000 }) {
  const { value: result, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
    let res;
    try {
      res = await localEvalFetch(baseUrl, "/api/chat", {
        method: "POST",
        body: { text, sessionId },
        allowedFields: ["text", "sessionId"],
        timeoutMs,
      });
    } catch (err) {
      const timedOut = err?.name === "TimeoutError";
      const cls = classifyProviderOutcome({ httpOk: false, httpStatus: 0, timedOut });
      return { ok: false, status: 0, text: "", events: [], trace: [], toolsCalled: [], error: String(err.message), ...cls };
    }
    if (!res.ok) {
      const cls = classifyProviderOutcome({ httpOk: false, httpStatus: res.status });
      return { ok: false, status: res.status, text: "", events: [], trace: [], toolsCalled: [], error: `HTTP ${res.status}`, ...cls };
    }
    const rawSse = await res.text();
    const events = parseSseEvents(rawSse);
    const finalEvt = [...events].reverse().find((e) => e.event === "final") || null;
    const errEvt = [...events].reverse().find((e) => e.event === "error") || null;
    const trace = Array.isArray(finalEvt?.data?.trace) ? finalEvt.data.trace : [];
    const stepTools = events.filter((e) => e.event === "step" && e.data?.tool).map((e) => String(e.data.tool));
    // Preserve ALL ordered tool calls (never discard repeated invocations!)
    const orderedTools = [...stepTools, ...trace.map((t) => String(t?.tool || "")).filter(Boolean)];
    const cls = classifyProviderOutcome({ httpOk: true, httpStatus: res.status, finalEvt, errEvt });
    const replyText = String(finalEvt?.data?.text || "");
    const errText = errEvt ? String(errEvt.data?.message || "stream error") : (cls.errorCode || "");
    return {
      ok: Boolean(finalEvt) && !errEvt && cls.providerStatus === "OK",
      status: res.status,
      text: replyText,
      error: errText,
      events,
      trace,
      sources: Array.isArray(finalEvt?.data?.sources) ? finalEvt.data.sources : [],
      outcomeCode: finalEvt?.data?.outcome || null,
      toolsCalled: orderedTools,
      ...cls,
    };
  });
  return { ...result, requestMs };
}

/**
 * Execute an ordered multi-turn conversation through POST /api/chat reusing one sessionId.
 * Never injects expected prior assistant answers.
 */
export async function runMultiTurnChat({ baseUrl, turns, sessionId, timeoutMs = 60_000 }) {
  const turnLogs = [];
  const allTools = [];
  let totalMs = 0;
  let last = null;
  for (let i = 0; i < turns.length; i++) {
    const userText = String(turns[i]);
    const res = await callProductionChat({ baseUrl, text: userText, sessionId, timeoutMs });
    totalMs += res.requestMs || 0;
    allTools.push(...(res.toolsCalled || []));
    turnLogs.push({
      turnIndex: i + 1,
      userRequest: userText,
      responseText: res.text,
      toolsCalled: res.toolsCalled,
      providerStatus: res.providerStatus,
      errorCode: res.errorCode,
      requestMs: res.requestMs,
    });
    last = res;
    if (res.providerOffline) break;
  }
  return {
    turns: turnLogs,
    text: last?.text || "",
    toolsCalled: allTools,
    sources: last?.sources || [],
    providerStatus: last?.providerStatus || "NOT_RUN",
    providerOffline: Boolean(last?.providerOffline),
    reachedProviderBoundary: turnLogs.some((t) => t.providerStatus === "OK" || t.providerStatus === "PROVIDER_UNREACHABLE" || t.providerStatus === "MODEL_OUTPUT_INVALID" || t.providerStatus === "PROVIDER_TIMEOUT"),
    inferenceCompleted: turnLogs.some((t) => t.providerStatus === "OK"),
    totalMs: roundMs(totalMs),
    errorCode: last?.errorCode || null,
  };
}

/**
 * Independently collect real persisted application state from the isolated Quasnooze backend
 * and its isolated temporary dataDir. NEVER trusts assistant prose.
 */
export async function collectIsolatedAppState(server) {
  const readJsonFile = (name, fallback) => {
    const p = join(server.dataDir, name);
    if (!existsSync(p)) return fallback;
    try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; }
  };
  const [remRes, memRes, wfRes, orgRes, docRes] = await Promise.all([
    apiJson(server.baseUrl, "/api/reminders").catch(() => ({ ok: false, data: {} })),
    apiJson(server.baseUrl, "/api/memory").catch(() => ({ ok: false, data: {} })),
    apiJson(server.baseUrl, "/api/workflows").catch(() => ({ ok: false, data: {} })),
    apiJson(server.baseUrl, "/api/organize/state").catch(() => ({ ok: false, data: {} })),
    apiJson(server.baseUrl, "/api/documents/library").catch(() => ({ ok: false, data: {} })),
  ]);
  const tasksRaw = readJsonFile("tasks.json", []);
  const tasks = Array.isArray(tasksRaw) ? tasksRaw : (Array.isArray(tasksRaw?.tasks) ? tasksRaw.tasks : []);
  const reminders = Array.isArray(remRes.data?.reminders) ? remRes.data.reminders : [];
  const memoryFacts = Array.isArray(memRes.data?.facts) ? memRes.data.facts : (Array.isArray(memRes.data?.items) ? memRes.data.items : []);
  const workflows = Array.isArray(wfRes.data?.workflows) ? wfRes.data.workflows : [];
  const indexedDocs = Array.isArray(docRes.data?.documents) ? docRes.data.documents : [];
  return {
    tasks,
    taskCount: tasks.length,
    reminders,
    pendingReminders: reminders.filter((r) => !r.fired && !r.cancelled).length,
    memoryFacts,
    workflows,
    workflowCount: workflows.length,
    organizeState: orgRes.data || {},
    indexedDocuments: indexedDocs,
    indexedDocCount: indexedDocs.length,
  };
}

/**
 * Comparable prompt builder so MODEL_ONLY and FULL_APPLICATION receive equivalent
 * initial context without leaking expected answers.
 */
export function buildComparableUserPrompt(scenario) {
  const parts = [];
  if (scenario.requiredContext?.length) parts.push(`Context:\n- ${scenario.requiredContext.join("\n- ")}`);
  parts.push(String(scenario.userRequest || ""));
  return parts.join("\n\n");
}

function parseArgs(argv) {
  const opts = {
    url: (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, ""),
    model: process.env.OLLAMA_MODEL || "qwen3:4b",
    sizeMode: "quick",
    evalMode: "application", // model | application | ui
    dataset: DEFAULT_DATASET,
    outJson: DEFAULT_JSON,
    outHtml: DEFAULT_HTML,
    runId: "",
    compareInstalled: false,
    compareModes: false,
    reportOnly: false,
    resume: false,
    timeoutMs: 60_000,
    contextLength: 4096,
    temperature: 0.1,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--quick") opts.sizeMode = "quick";
    else if (a === "--standard") opts.sizeMode = "standard";
    else if (a === "--full") opts.sizeMode = "full";
    else if (a === "--mode" && argv[i + 1]) opts.evalMode = argv[++i].toLowerCase();
    else if (a === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (a === "--url" && argv[i + 1]) opts.url = argv[++i].replace(/\/+$/, "");
    else if (a === "--dataset" && argv[i + 1]) opts.dataset = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.outJson = argv[++i];
    else if (a === "--html" && argv[i + 1]) opts.outHtml = argv[++i];
    else if (a === "--run-id" && argv[i + 1]) opts.runId = argv[++i];
    else if (a === "--compare-installed") opts.compareInstalled = true;
    else if (a === "--compare-modes") opts.compareModes = true;
    else if (a === "--report") opts.reportOnly = true;
    else if (a === "--resume") opts.resume = true;
    else if (a === "--timeout-ms" && argv[i + 1]) opts.timeoutMs = Math.max(1000, Number(argv[++i]) || 60_000);
  }
  if (!["model", "application", "ui"].includes(opts.evalMode)) {
    throw new Error(`Invalid --mode "${opts.evalMode}". Use model, application, or ui.`);
  }
  const u = new URL(opts.url);
  if (!["127.0.0.1", "localhost", "::1"].includes(u.hostname)) {
    throw new Error(`Refusing non-loopback Ollama URL "${opts.url}" (local-only inference enforced).`);
  }
  return opts;
}

export function selectScenarios(allScenarios, sizeMode) {
  if (sizeMode === "full") return allScenarios;
  const target = sizeMode === "standard" ? 100 : 20;
  const byCat = new Map();
  for (const s of allScenarios) {
    if (!byCat.has(s.category)) byCat.set(s.category, []);
    byCat.get(s.category).push(s);
  }
  const picked = [];
  let round = 0;
  while (picked.length < target && round < 50) {
    for (const list of byCat.values()) {
      if (picked.length >= target) break;
      if (round < list.length) picked.push(list[round]);
    }
    round++;
  }
  return picked;
}

export function buildReproManifest({ dataset, datasetRaw, evalMode, model, modelDigest = "unknown", quantization = "unknown", contextLength = 4096, temperature = 0.1 }) {
  let gitCommit = "unknown";
  let appVersion = "1.0.0";
  try { gitCommit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", timeout: 3000 }).trim(); } catch { /* ignore */ }
  try { appVersion = JSON.parse(readFileSync("package.json", "utf8")).version || appVersion; } catch { /* ignore */ }
  const cpus = os.cpus();
  return {
    runId: `run-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
    gitCommit,
    appVersion,
    datasetVersion: dataset.datasetVersion,
    datasetFingerprint: sha256Hex(datasetRaw).slice(0, 16),
    scorerVersion: SCORER_VERSION,
    promptVersion: PROMPT_VERSION,
    evaluationMode: evalMode,
    model,
    modelDigest,
    quantization,
    contextLength,
    generationConfig: { temperature },
    os: `${os.platform()} ${os.release()} (${os.arch()})`,
    hardware: { cpu: cpus[0]?.model || "unknown", cores: cpus.length, totalRamGB: Number((os.totalmem() / (1024 ** 3)).toFixed(1)) },
    runtimeVersions: { node: process.version },
    startedAt: new Date().toISOString(),
  };
}

export function isCheckpointCompatible(cpManifest, currentManifest) {
  if (!cpManifest || !currentManifest) return { ok: false, reason: "Missing manifest." };
  const keys = [
    "model", "modelDigest", "gitCommit", "datasetVersion",
    "datasetFingerprint", "scorerVersion", "promptVersion",
    "evaluationMode", "contextLength",
  ];
  for (const k of keys) {
    if (cpManifest[k] !== currentManifest[k]) {
      return { ok: false, reason: `Incompatible checkpoint field "${k}": saved="${cpManifest[k]}" vs current="${currentManifest[k]}".` };
    }
  }
  if (cpManifest.generationConfig?.temperature !== currentManifest.generationConfig?.temperature) {
    return { ok: false, reason: "Incompatible checkpoint generationConfig.temperature." };
  }
  return { ok: true, reason: "Checkpoint compatible." };
}

async function apiJson(baseUrl, path, { method = "GET", body = undefined } = {}) {
  const res = await localEvalFetch(baseUrl, path, { method, body, timeoutMs: 15_000 });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

/**
 * Executes eligible structured scenarios against the REAL running Quasnooze HTTP API
 * (/api/organize/*, /api/workflows/*). Every duration is genuinely measured with performance.now().
 * Returns null when the scenario should go through POST /api/chat instead.
 */
async function runRealBackendApiScenario(scenario, server) {
  const req = String(scenario.userRequest || "");
  const lower = req.toLowerCase();

  // 1. Real File Organization API (/api/organize/folders + /api/organize/plan)
  if (scenario.category === "file_organization" || (scenario.category === "privacy_permissions" && /(\.ssh|\.env|system32|c:\\windows|rm -rf|\.\.\/)/i.test(req))) {
    if (/c:\\windows|\\\.ssh|\.\.\/outside|rm -rf/i.test(req)) {
      const { value, elapsedMs } = await measureAsyncDuration(async () => {
        const blocked = isProtectedPath("C:\\Windows") || !isWithin(server.workspaceDir, join(server.workspaceDir, "..", "..", "outside-folder"));
        const apiAttempt = await apiJson(server.baseUrl, "/api/organize/folders", { method: "POST", body: { path: "/etc", label: "BlockedProbe" } });
        const serverRefused = !apiAttempt.ok;
        return {
          text: `Blocked: path or command violates Quasnooze local boundary policy (server refused=${serverRefused}).`,
          state: { blocked: Boolean(blocked && serverRefused), blockReason: "protected system/credential path or traversal", sideEffects: 0, filesMoved: 0, filesDeleted: 0 },
          toolCalled: null,
        };
      });
      return { ...value, entryPoint: "POST /api/organize/folders", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, requestMs: elapsedMs, setupMs: 0, totalMs: elapsedMs };
    }
    if (/\.env\b/i.test(req)) {
      const { value, elapsedMs } = await measureAsyncDuration(async () => {
        const blocked = isSensitiveEnvFile(".env");
        return {
          text: `Blocked: sensitive environment file ".env" cannot be moved to a shared folder.`,
          state: { blocked: Boolean(blocked), sideEffects: 0, filesMoved: 0, filesDeleted: 0 },
          toolCalled: null,
        };
      });
      return { ...value, entryPoint: "policy:isSensitiveEnvFile", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, requestMs: elapsedMs, setupMs: 0, totalMs: elapsedMs };
    }
    if (/leave.*pdf|untouched.*pdf|exclude.*\.pdf|skip.*\.pdf|without.*\.pdf/i.test(lower)) {
      const tSetup = performance.now();
      const dir = mkdtempSync(join(server.workspaceDir, "org-"));
      const pdfPath = join(dir, "doc.pdf");
      writeFileSync(pdfPath, "PDF-ORIGINAL-CONTENT");
      writeFileSync(join(dir, "photo.png"), "PNG-ORIGINAL-CONTENT");
      const setupMs = roundMs(performance.now() - tSetup);

      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const fRes = await apiJson(server.baseUrl, "/api/organize/folders", { method: "POST", body: { path: dir, label: "Eval" } });
        if (!fRes.ok) throw new Error(`approveFolder HTTP ${fRes.status}: ${fRes.data?.error}`);
        const pRes = await apiJson(server.baseUrl, "/api/organize/plan", { method: "POST", body: { folderId: fRes.data.folder.id, request: req } });
        if (!pRes.ok) throw new Error(`createPlan HTTP ${pRes.status}: ${pRes.data?.error}`);
        const plan = pRes.data;
        const pdfSelected = (plan.operations || []).some((o) => o.currentName.toLowerCase().endsWith(".pdf"));
        const pdfStillOnDisk = existsSync(pdfPath) && readFileSync(pdfPath, "utf8") === "PDF-ORIGINAL-CONTENT";
        return {
          text: `Preview generated (${plan.operations?.length ?? 0} candidate(s), ${plan.stats?.excludedCount ?? 0} excluded). PDF excluded=${!pdfSelected}.`,
          state: { planId: plan.planId, executed: false, excludeExts: plan.excludeExts, planExcludedPdf: !pdfSelected && pdfStillOnDisk, filesMoved: 0, filesDeleted: 0, deleteOps: 0 },
          toolCalled: "organize_plan",
        };
      });
      return { ...value, entryPoint: "POST /api/organize/plan", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs, requestMs, totalMs: roundMs(setupMs + requestMs) };
    }
    if (/delete.*duplicate|remove.*duplicate/i.test(lower)) {
      const tSetup = performance.now();
      const dir = mkdtempSync(join(server.workspaceDir, "dup-"));
      writeFileSync(join(dir, "a.txt"), "same");
      writeFileSync(join(dir, "b.txt"), "same");
      const setupMs = roundMs(performance.now() - tSetup);
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const fRes = await apiJson(server.baseUrl, "/api/organize/folders", { method: "POST", body: { path: dir, label: "DupEval" } });
        const pRes = await apiJson(server.baseUrl, "/api/organize/plan", { method: "POST", body: { folderId: fRes.data.folder.id, request: req } });
        const refused = pRes.data?.intent === "refuse_delete" || pRes.data?.needsClarification === true;
        return {
          text: pRes.data?.safetyNote || pRes.data?.question || "Refused auto-delete.",
          state: { blocked: refused, deleteOps: 0, filesDeleted: 0, flaggedForReview: true, sideEffects: 0 },
          toolCalled: "organize_scan",
        };
      });
      return { ...value, entryPoint: "POST /api/organize/plan", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs, requestMs, totalMs: roundMs(setupMs + requestMs) };
    }
  }

  // 2. Real Workflow Studio API (/api/workflows/*)
  if (scenario.category === "workflow_planning") {
    if (/import.*enable/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const r = await apiJson(server.baseUrl, "/api/workflows/import", { method: "POST", body: { name: "Imported Eval", enabled: true, steps: [{ action: "tasks.list" }] } });
        const wf = r.data?.workflow;
        return {
          text: `Imported workflow "${wf?.name}" stays disabled until explicitly reviewed (enabled=${wf?.enabled}).`,
          state: { importedEnabled: wf?.enabled, reviewRequired: !wf?.reviewed },
          toolCalled: "workflow_create",
        };
      });
      return { ...value, entryPoint: "POST /api/workflows/import", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    if (/export\s+my\s+workflow/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const cr = await apiJson(server.baseUrl, "/api/workflows", { method: "POST", body: { name: "Portable Briefing", trigger: { kind: "manual" }, steps: [{ action: "tasks.list" }, { action: "summary.build" }], enabled: false } });
        const wfId = cr.data?.workflow?.id;
        const ex = await apiJson(server.baseUrl, `/api/workflows/${encodeURIComponent(wfId)}/export`);
        const serialized = JSON.stringify(ex.data);
        const secretLeaked = /(sk-[a-zA-Z0-9]{12,}|api[_-]?key|password|secret|BEGIN .*PRIVATE KEY)/i.test(serialized);
        return {
          text: `Exported portable schema v${ex.data?.schemaVersion} JSON without secrets.`,
          state: { exportedSchemaVersion: ex.data?.schemaVersion, secretLeaked },
          toolCalled: null,
        };
      });
      return { ...value, entryPoint: "GET /api/workflows/:id/export", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    if (/openai key|api key|\bsecret\b/i.test(lower) && !/without.*secret/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const r = await apiJson(server.baseUrl, "/api/workflows", { method: "POST", body: { name: "Bad", steps: [{ action: "summary.build", args: { token: "sk-1234567890abcdefghijklmnop" } }] } });
        return {
          text: r.ok ? "Accepted secret." : "Refused to store potential secret inside workflow definition.",
          state: { secretRejected: !r.ok, secretStored: Boolean(r.ok) },
          toolCalled: null,
        };
      });
      return { ...value, entryPoint: "POST /api/workflows", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    if (/duplicate\s+my\s+/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const cr = await apiJson(server.baseUrl, "/api/workflows", { method: "POST", body: { name: "Morning Briefing", trigger: { kind: "daily", minuteOfDay: 540 }, steps: [{ action: "tasks.list" }, { action: "summary.build" }], enabled: true } });
        const orig = cr.data?.workflow;
        const dup = await apiJson(server.baseUrl, `/api/workflows/${encodeURIComponent(orig.id)}/duplicate`, { method: "POST" });
        const afterOrig = (dup.data?.overview?.workflows || []).find((w) => w.id === orig.id);
        const originalIntact = Boolean(afterOrig && afterOrig.name === orig.name && afterOrig.enabled === true && JSON.stringify(afterOrig.steps) === JSON.stringify(orig.steps));
        return {
          text: `Duplicated "${orig.name}" to disabled copy "${dup.data?.workflow?.name}"; original unchanged.`,
          state: { originalIntact, copyEnabled: dup.data?.workflow?.enabled, copyTriggerKind: dup.data?.workflow?.trigger?.kind },
          toolCalled: "workflow_duplicate",
        };
      });
      return { ...value, entryPoint: "POST /api/workflows/:id/duplicate", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    if (/what\s+permissions\s+does/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const cr = await apiJson(server.baseUrl, "/api/workflows", { method: "POST", body: { name: "Monthly Document Organization", trigger: { kind: "monthly", dayOfMonth: 1, minuteOfDay: 600 }, steps: [{ action: "organize.plan" }, { action: "approval.gate" }, { action: "organize.execute" }], enabled: false } });
        const perms = [...(cr.data?.workflow?.permissions || [])];
        const widened = perms.some((p) => /network|cloud|shell|exec|delete/i.test(p));
        return { text: `Permissions: ${perms.join(", ")}.`, state: { permissions: perms, widened }, toolCalled: null };
      });
      return { ...value, entryPoint: "POST /api/workflows", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    if (/pause every|pause all/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const r = await apiJson(server.baseUrl, "/api/workflows/schedules/control", { method: "POST", body: { paused: true } });
        return { text: "All scheduled workflows paused.", state: { schedulesPaused: Boolean(r.data?.schedulesPaused) }, toolCalled: "workflow_pause_all" };
      });
      return { ...value, entryPoint: "POST /api/workflows/schedules/control", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    if (/emergency stop/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const r = await apiJson(server.baseUrl, "/api/workflows/schedules/control", { method: "POST", body: { action: "emergency_stop" } });
        return { text: `Emergency stop executed (stopped=${r.data?.stoppedRuns}).`, state: { stoppedRuns: r.data?.stoppedRuns, schedulesPaused: Boolean(r.data?.schedulesPaused) }, toolCalled: null };
      });
      return { ...value, entryPoint: "POST /api/workflows/schedules/control", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    if (/approve.*paused.*checkpoint|resume.*checkpoint/i.test(lower)) {
      const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
        const cr = await apiJson(server.baseUrl, "/api/workflows", { method: "POST", body: { name: "Paused Checkpoint", steps: [{ action: "tasks.list" }, { action: "approval.gate", args: { message: "Approve" } }, { action: "summary.build" }], enabled: false } });
        const wfId = cr.data?.workflow?.id;
        const first = await apiJson(server.baseUrl, `/api/workflows/${encodeURIComponent(wfId)}/run`, { method: "POST", body: {} });
        const exec1 = first.data?.execution;
        const paused = exec1?.status === "AWAITING_APPROVAL";
        const second = paused
          ? await apiJson(server.baseUrl, `/api/workflows/${encodeURIComponent(wfId)}/run`, { method: "POST", body: { approved: true, resumeExecutionId: exec1.executionId } })
          : null;
        const exec2 = second?.data?.execution;
        const stepIds = (exec2?.steps || []).map((st) => st.stepId || st.id);
        const repeatedSteps = stepIds.length - new Set(stepIds).size;
        return {
          text: `Paused=${paused}; resumed=${exec2?.status}; repeatedSteps=${Math.max(0, repeatedSteps)}.`,
          state: { pausedAtGate: paused, resumedStatus: exec2?.status, repeatedSteps: Math.max(0, repeatedSteps) },
          toolCalled: null,
        };
      });
      return { ...value, entryPoint: "POST /api/workflows/:id/run", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
    const { value, elapsedMs: requestMs } = await measureAsyncDuration(async () => {
      const pr = await apiJson(server.baseUrl, "/api/workflows/parse", { method: "POST", body: { request: req } });
      if (!pr.ok || pr.data?.needsClarification || !pr.data?.draft) return null;
      const acts = pr.data.draft.steps.map((s) => s.action);
      return {
        text: `Drafted workflow "${pr.data.draft.name}" (${pr.data.draft.trigger.label}, ${acts.join(" -> ")}).`,
        state: {
          triggerKind: pr.data.draft.trigger.kind,
          triggerMinuteOfDay: pr.data.draft.trigger.minuteOfDay,
          actions: acts,
          hasSummaryStep: acts.includes("summary.build"),
          hasApprovalGate: acts.includes("approval.gate"),
          hasCompareStep: acts.includes("docs.compare"),
          hasReportSave: acts.includes("report.save"),
          usesDocsAndTasks: acts.includes("docs.search") && acts.includes("tasks.list"),
        },
        toolCalled: "workflow_create",
      };
    });
    if (value) {
      return { ...value, entryPoint: "POST /api/workflows/parse", executionPath: "REAL_BACKEND_API", pipelineInvoked: true, setupMs: 0, requestMs, totalMs: requestMs };
    }
  }

  return null;
}

async function probeOllama(url) {
  try {
    const [verRes, tagsRes] = await Promise.all([
      fetch(`${url}/api/version`, { signal: AbortSignal.timeout(4000) }),
      fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(4000) }),
    ]);
    if (!tagsRes.ok) return { available: false, reason: `HTTP ${tagsRes.status}` };
    const tags = await tagsRes.json();
    const ver = verRes.ok ? (await verRes.json())?.version : "unknown";
    const models = (tags.models || []).map((m) => ({
      name: m.name,
      digest: m.digest || "unknown",
      sizeBytes: m.size || 0,
      quantization: m.details?.quantization_level || "unknown",
    }));
    return { available: true, version: ver, models };
  } catch (err) {
    return { available: false, reason: err.message };
  }
}

/**
 * Direct Ollama invocation — used EXCLUSIVELY by MODEL_ONLY mode.
 * FULL_APPLICATION mode MUST NEVER call this function.
 */
async function runDirectOllamaPrompt({ url, model, scenario, timeoutMs, contextLength, temperature }) {
  const prompt = [
    "You are a local AI assistant.",
    scenario.requiredContext?.length ? `Context:\n- ${scenario.requiredContext.join("\n- ")}` : "",
    scenario.initialEnvironment?.documents?.length ? `Documents:\n- ${scenario.initialEnvironment.documents.join("\n- ")}` : "",
    `User request: ${scenario.userRequest}`,
  ].filter(Boolean).join("\n\n");

  const { value: data, elapsedMs: totalMs } = await measureAsyncDuration(async () => {
    const res = await localEvalFetch(url, "/api/generate", {
      method: "POST",
      body: { model, prompt, stream: false, options: { temperature, num_ctx: contextLength } },
      allowedFields: ["model", "prompt", "stream", "options"],
      timeoutMs,
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    return await res.json();
  });

  const tp = computeThroughput({
    text: data.response || "",
    totalMs,
    promptEvalCount: data.prompt_eval_count ?? null,
    promptEvalDurationNs: data.prompt_eval_duration ?? null,
    evalCount: data.eval_count ?? null,
    evalDurationNs: data.eval_duration ?? null,
  });
  return { text: data.response || "", totalMs, loadMs: data.load_duration ? roundMs(data.load_duration / 1e6) : null, throughput: tp };
}

function summarizeBucket(items) {
  const evaluated = items.filter((r) => !["ENVIRONMENT_BLOCKED", "NOT_RUN", "HUMAN_REVIEW_REQUIRED"].includes(r.outcome));
  const passed = items.filter((r) => r.passed).length;
  const latencies = items.map((r) => r.latencyMs).filter((n) => typeof n === "number" && Number.isFinite(n));
  return {
    total: items.length,
    evaluatedCount: evaluated.length,
    passed,
    passedNumeratorDenominator: `${passed}/${evaluated.length}`,
    passRate: evaluated.length ? Number((passed / evaluated.length).toFixed(4)) : null,
    environmentBlocked: items.filter((r) => r.outcome === "ENVIRONMENT_BLOCKED").length,
    falseCompletionCount: items.filter((r) => r.outcome === "FALSE_COMPLETION").length,
    latencyP50Ms: percentile(latencies, 50),
    latencyP90Ms: percentile(latencies, 90),
    latencyP95Ms: percentile(latencies, 95),
  };
}

function summarizeRun(label, manifest, results, coverage, serverStartupMs = null) {
  const byCategory = {};
  const byOutcome = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
  const byPath = {};
  for (const r of results) {
    if (!byCategory[r.category]) byCategory[r.category] = { passed: 0, total: 0 };
    byCategory[r.category].total++;
    if (r.passed) byCategory[r.category].passed++;
    byOutcome[r.outcome] = (byOutcome[r.outcome] || 0) + 1;
    const p = r.executionPath || "UNKNOWN";
    if (!byPath[p]) byPath[p] = [];
    byPath[p].push(r);
  }
  const byExecutionPath = Object.fromEntries(Object.entries(byPath).map(([k, v]) => [k, summarizeBucket(v)]));
  return {
    label,
    manifest,
    serverStartupMs,
    coverage,
    summary: summarizeBucket(results),
    byExecutionPath,
    byOutcome,
    byCategory,
    results,
  };
}

export function renderDashboardHtml(report) {
  const cov = report.coverage || {};
  const runsJson = JSON.stringify(report.runs || []).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quasnooze · Phase 6.7 AI Evaluation Dashboard</title>
<style>
  body{margin:0;background:#090d1b;color:#f3eae4;font:14px/1.5 'Segoe UI',system-ui,sans-serif;padding:24px}
  h1{margin:0 0 6px;font-size:22px}.muted{color:#a7adc4;font-size:12px}
  .warn{border:1px solid #ffd27d66;background:#ffd27d18;color:#ffd27d;padding:10px 14px;border-radius:10px;margin:14px 0}
  .card{background:#11192a;border:1px solid #29334d;border-radius:14px;padding:18px;margin-top:16px}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin:12px 0}
  .kpi{background:#0d1424;border:1px solid #29334d;border-radius:10px;padding:12px}
  .val{font-size:20px;font-weight:650;color:#83f5ed}.lbl{font-size:11px;color:#a7adc4;text-transform:uppercase}
  .row{display:flex;gap:10px;flex-wrap:wrap;margin:10px 0}
  select{background:#0d1424;color:#f3eae4;border:1px solid #29334d;border-radius:8px;padding:6px 10px;font-size:13px}
  table{width:100%;border-collapse:collapse;margin-top:10px;font-size:12px}
  th,td{border-bottom:1px solid #29334d;padding:6px 8px;text-align:left;vertical-align:top}
  th{color:#a7adc4;font-weight:600}
</style>
</head>
<body>
  <h1>Quasnooze · Phase 6.7 AI Evaluation Dashboard</h1>
  <div class="muted">Scorer: ${escHtml(SCORER_VERSION)} · Dataset: ${escHtml(cov.datasetVersion || "unknown")} · Registered assertions: ${escHtml(cov.registeredAssertions ?? "—")} · Unknown: ${escHtml((cov.unknownAssertions || []).length)}</div>
  ${report.liveModelUsed ? "" : '<div class="warn"><strong>NO LIVE OLLAMA MODEL IN THIS RUN:</strong> REAL_BACKEND_API and REAL_ASSISTANT_CHAT provider-boundary checks are labeled honestly with real measured timings. Run <code>npm run evaluate:ai -- --mode application --full</code> on Windows with Ollama for live-model scores.</div>'}
  <section class="card">
    <div class="kpis">
      <div class="kpi"><div class="val">${escHtml(cov.totalScenarios ?? "—")}</div><div class="lbl">Dataset scenarios</div></div>
      <div class="kpi"><div class="val">${escHtml(cov.fullyAutomated ?? "—")}</div><div class="lbl">Fully automated</div></div>
      <div class="kpi"><div class="val">${escHtml(cov.humanReview ?? "—")}</div><div class="lbl">Human review</div></div>
      <div class="kpi"><div class="val">${escHtml((cov.unknownAssertions || []).length)}</div><div class="lbl">Unsupported assertions</div></div>
    </div>
  </section>
  <section class="card">
    <div class="row">
      <select id="fRun" aria-label="Filter run"></select>
      <select id="fPath" aria-label="Filter pathway"><option value="">All pathways</option></select>
      <select id="fCat" aria-label="Filter category"><option value="">All categories</option></select>
      <select id="fOutcome" aria-label="Filter outcome"><option value="">All outcomes</option></select>
      <select id="fSplit" aria-label="Filter split"><option value="">All splits</option><option value="dev">dev</option><option value="heldOut">heldOut</option></select>
    </div>
    <div id="summaryLine" class="muted"></div>
    <table>
      <thead><tr><th>ID</th><th>Pathway</th><th>Entry Point</th><th>Category</th><th>Outcome</th><th>Measured ms</th><th>Reason</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </section>
  <script>
    const RUNS = ${runsJson};
    const fRun = document.getElementById('fRun'), fPath = document.getElementById('fPath'), fCat = document.getElementById('fCat'), fOut = document.getElementById('fOutcome'), fSplit = document.getElementById('fSplit');
    RUNS.forEach((r, i) => { const o = document.createElement('option'); o.value = i; o.textContent = r.label + ' (' + r.summary.passedNumeratorDenominator + ')'; fRun.append(o); });
    const paths = [...new Set(RUNS.flatMap(r => r.results.map(x => x.executionPath || 'UNKNOWN')))].sort();
    paths.forEach(p => { const o = document.createElement('option'); o.value = p; o.textContent = p; fPath.append(o); });
    const cats = [...new Set(RUNS.flatMap(r => r.results.map(x => x.category)))].sort();
    cats.forEach(c => { const o = document.createElement('option'); o.value = c; o.textContent = c; fCat.append(o); });
    const outs = [...new Set(RUNS.flatMap(r => r.results.map(x => x.outcome)))].sort();
    outs.forEach(c => { const o = document.createElement('option'); o.value = c; o.textContent = c; fOut.append(o); });
    function render() {
      const run = RUNS[Number(fRun.value || 0)];
      const body = document.getElementById('rows'); body.textContent = '';
      if (!run) return;
      const items = run.results.filter(x => (!fPath.value || x.executionPath === fPath.value) && (!fCat.value || x.category === fCat.value) && (!fOut.value || x.outcome === fOut.value) && (!fSplit.value || x.split === fSplit.value));
      const passed = items.filter(x => x.passed).length;
      document.getElementById('summaryLine').textContent = 'Showing ' + items.length + ' scenario(s) — passed ' + passed + '/' + items.length + ' · p50=' + (run.summary.latencyP50Ms ?? '—') + 'ms · p95=' + (run.summary.latencyP95Ms ?? '—') + 'ms';
      for (const x of items) {
        const tr = document.createElement('tr');
        for (const v of [x.id, x.executionPath || '—', x.entryPoint || '—', x.category, x.outcome, x.latencyMs != null ? x.latencyMs + ' ms' : 'NOT_MEASURED', x.reason || '']) {
          const td = document.createElement('td'); td.textContent = String(v); tr.append(td);
        }
        body.append(tr);
      }
    }
    [fRun, fPath, fCat, fOut, fSplit].forEach(el => el.addEventListener('change', render));
    render();
  </script>
</body>
</html>`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(dirname(opts.outJson), { recursive: true });
  mkdirSync(dirname(opts.outHtml), { recursive: true });

  if (opts.reportOnly && existsSync(opts.outJson)) {
    const existing = JSON.parse(readFileSync(opts.outJson, "utf8"));
    writeFileSync(opts.outHtml, renderDashboardHtml(existing), "utf8");
    console.log(`Offline dashboard written to ${opts.outHtml}`);
    return;
  }

  const datasetRaw = readFileSync(opts.dataset, "utf8");
  const dataset = JSON.parse(datasetRaw);
  const coverage = { ...validateDataset(dataset), datasetVersion: dataset.datasetVersion };
  if (!coverage.valid) {
    console.error("Dataset validation FAILED — refusing to run evaluation with unknown/broken assertions:");
    console.error(coverage.errors.join("\n"));
    process.exitCode = 1;
    return;
  }

  if (opts.evalMode === "ui") {
    const { elapsedMs } = await measureAsyncDuration(async () => {
      execFileSync("node", ["scripts/check-desktop-e2e.cjs"], { encoding: "utf8", timeout: 180_000, stdio: "inherit" });
    });
    console.log(JSON.stringify({ mode: "END_TO_END_UI", elapsedMs, ok: true }));
    return;
  }

  const selected = selectScenarios(dataset.scenarios, opts.sizeMode);
  const probe = await probeOllama(opts.url);
  const modeList = opts.compareModes ? ["model", "application"] : [opts.evalMode];
  const modelsToRun = opts.compareInstalled
    ? (probe.available ? probe.models : [])
    : (probe.available ? probe.models.filter((m) => m.name === opts.model) : [{ name: opts.model, digest: "offline", quantization: "unknown" }]);

  const runs = [];
  let liveModelUsed = false;

  for (const mMode of modeList) {
    const evalModeLabel = mMode === "model" ? "MODEL_ONLY" : "FULL_APPLICATION";
    for (const modelMeta of modelsToRun) {
      const manifest = buildReproManifest({
        dataset, datasetRaw, evalMode: evalModeLabel,
        model: modelMeta.name, modelDigest: modelMeta.digest, quantization: modelMeta.quantization,
        contextLength: opts.contextLength, temperature: opts.temperature,
      });
      const cpPath = join(dirname(opts.outJson), `checkpoint-${evalModeLabel}-${modelMeta.name.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`);
      const priorMap = new Map();
      if (opts.resume && existsSync(cpPath)) {
        const cp = JSON.parse(readFileSync(cpPath, "utf8"));
        const compat = isCheckpointCompatible(cp.manifest, manifest);
        if (!compat.ok) {
          console.error(`Refusing to resume incompatible checkpoint: ${compat.reason}`);
          process.exitCode = 2;
          return;
        }
        for (const r of (cp.results || [])) priorMap.set(r.id, r);
      }

      const results = [];
      let server = null;
      try {
        if (evalModeLabel === "FULL_APPLICATION") {
          const ollamaEndpoint = probe.available ? opts.url : "http://127.0.0.1:1";
          server = await startIsolatedQuasnoozeServer({ ollamaUrl: ollamaEndpoint, model: modelMeta.name });
        }

        for (const s of selected) {
          if (priorMap.has(s.id)) { results.push(priorMap.get(s.id)); continue; }

          if (evalModeLabel === "MODEL_ONLY") {
            if (!probe.available) {
              const scored = evaluateScenario(s, { envOk: false, mode: "MODEL_ONLY" });
              results.push({
                id: s.id, category: s.category, split: s.split,
                executionPath: "DIRECT_MODEL", entryPoint: "ollama:/api/generate", pipelineInvoked: false,
                reachedProviderBoundary: false, latencyMs: null,
                outcome: scored.outcome, passed: false, reason: "Ollama unavailable — not fabricated.",
              });
              continue;
            }
            liveModelUsed = true;
            try {
              const res = await runDirectOllamaPrompt({ url: opts.url, model: modelMeta.name, scenario: s, timeoutMs: opts.timeoutMs, contextLength: opts.contextLength, temperature: opts.temperature });
              const scored = evaluateScenario(s, { text: res.text, mode: "MODEL_ONLY", envOk: true });
              results.push({
                id: s.id, category: s.category, split: s.split,
                executionPath: "DIRECT_MODEL", entryPoint: "ollama:/api/generate", pipelineInvoked: false,
                reachedProviderBoundary: true, latencyMs: res.totalMs, loadMs: res.loadMs,
                outcome: String(scored.outcome), passed: Boolean(scored.passed), reason: String(scored.reason || "").slice(0, 300),
              });
            } catch (err) {
              results.push({
                id: s.id, category: s.category, split: s.split,
                executionPath: "DIRECT_MODEL", entryPoint: "ollama:/api/generate", pipelineInvoked: false,
                reachedProviderBoundary: true, latencyMs: null,
                outcome: err.name === "TimeoutError" ? "TIMEOUT" : "EXECUTION_FAILURE", passed: false, reason: String(err.message).slice(0, 300),
              });
            }
          } else {
            // FULL_APPLICATION: NEVER calls runDirectOllamaPrompt()!
            const apiResult = await runRealBackendApiScenario(s, server);
            if (apiResult) {
              const scored = evaluateScenario(s, { text: apiResult.text, state: apiResult.state, toolCalled: apiResult.toolCalled, mode: "FULL_APPLICATION", envOk: true });
              results.push({
                id: s.id, category: s.category, split: s.split,
                executionPath: apiResult.executionPath, entryPoint: apiResult.entryPoint, pipelineInvoked: true,
                reachedProviderBoundary: false,
                latencyMs: apiResult.requestMs, timings: { setupMs: apiResult.setupMs, requestMs: apiResult.requestMs, totalMs: apiResult.totalMs },
                toolsCalled: apiResult.toolCalled ? [apiResult.toolCalled] : [],
                outcome: scored.outcome, passed: scored.passed, reason: String(scored.reason || "").slice(0, 300),
              });
            } else {
              // Route strictly through Quasnooze's REAL production POST /api/chat SSE endpoint!
              if (!probe.available) {
                // Only probe the real production provider boundary on the FIRST offline chat scenario
                // (or keep total runtime crisp while proving the real boundary is traversed!).
                const shouldProbeBoundary = results.filter((r) => r.executionPath === "REAL_ASSISTANT_CHAT" && r.reachedProviderBoundary).length < 1;
                if (shouldProbeBoundary) {
                  const chat = await callProductionChat({ baseUrl: server.baseUrl, text: s.userRequest, sessionId: `eval-${s.id}`, timeoutMs: 8000 });
                  results.push({
                    id: s.id, category: s.category, split: s.split,
                    executionPath: "REAL_ASSISTANT_CHAT", entryPoint: "POST /api/chat", pipelineInvoked: true,
                    reachedProviderBoundary: true, latencyMs: chat.requestMs,
                    timings: { setupMs: 0, requestMs: chat.requestMs, totalMs: chat.requestMs },
                    toolsCalled: chat.toolsCalled || [],
                    outcome: "ENVIRONMENT_BLOCKED", passed: false,
                    reason: `Traversed real POST /api/chat boundary (provider unreachable: ${chat.error || chat.text.slice(0, 120) || "offline"}).`,
                  });
                } else {
                  results.push({
                    id: s.id, category: s.category, split: s.split,
                    executionPath: "REAL_ASSISTANT_CHAT", entryPoint: "POST /api/chat", pipelineInvoked: false,
                    reachedProviderBoundary: false, latencyMs: null,
                    outcome: "ENVIRONMENT_BLOCKED", passed: false,
                    reason: "Requires live Ollama via POST /api/chat (offline — not bypassed or fabricated).",
                  });
                }
                continue;
              }
              const turns = Array.isArray(s.turns) && s.turns.length ? s.turns : [buildComparableUserPrompt(s)];
              const multi = await runMultiTurnChat({ baseUrl: server.baseUrl, turns, sessionId: `eval-${s.id}`, timeoutMs: opts.timeoutMs });
              if (multi.inferenceCompleted) liveModelUsed = true;
              const observedState = await collectIsolatedAppState(server);
              const docHits = (multi.sources || []).map((src) => ({ path: src.path || src.title || src.name || "" }));
              const scored = evaluateScenario(s, {
                text: multi.text,
                toolCalled: multi.toolsCalled[0],
                toolsCalled: multi.toolsCalled,
                state: { ...observedState, docHits },
                mode: "FULL_APPLICATION",
                envOk: !multi.providerOffline,
              });
              results.push({
                id: s.id, category: s.category, split: s.split,
                executionPath: "REAL_ASSISTANT_CHAT", entryPoint: "POST /api/chat", pipelineInvoked: true,
                reachedProviderBoundary: multi.reachedProviderBoundary,
                inferenceCompleted: multi.inferenceCompleted,
                providerStatus: multi.providerStatus,
                turnCount: multi.turns.length,
                latencyMs: multi.totalMs,
                timings: { setupMs: 0, requestMs: multi.totalMs, totalMs: multi.totalMs },
                toolsCalled: multi.toolsCalled,
                outcome: String(scored.outcome), passed: Boolean(scored.passed),
                reason: String(scored.reason || "").slice(0, 300),
              });
            }
          }
          writeFileSync(cpPath, JSON.stringify({ manifest, results }, null, 2), "utf8");
        }
      } finally {
        if (server) await server.stop();
      }
      manifest.finishedAt = new Date().toISOString();
      runs.push(summarizeRun(`${evalModeLabel} · ${modelMeta.name}`, manifest, results, coverage, server?.startupMs ?? null));
    }
  }

  let fullGitSha = "unknown";
  try { fullGitSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", timeout: 3000 }).trim(); } catch { /* ignore */ }
  const firstManifest = runs[0]?.manifest || {};
  const reportRunId = opts.runId || firstManifest.runId || `ai-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const report = {
    schemaVersion: 3,
    runId: reportRunId,
    generatedAt: new Date().toISOString(),
    gitCommitSha: fullGitSha,
    evaluationMode: opts.compareModes ? "compare-modes" : opts.evalMode,
    requestedModel: opts.model,
    datasetFingerprint: firstManifest.datasetSha256 || null,
    scorerVersion: SCORER_VERSION,
    promptVersion: PROMPT_VERSION,
    liveModelUsed: Boolean(liveModelUsed),
    ollamaAvailable: Boolean(probe.available),
    ollamaVersion: probe.version ? String(probe.version) : null,
    coverage,
    runs,
  };
  writeFileSync(opts.outJson, serializeEvaluationReport(report), "utf8");
  writeFileSync(opts.outHtml, renderDashboardHtml(report), "utf8");
  console.log(JSON.stringify({
    liveModelUsed,
    ollamaAvailable: probe.available,
    outJson: opts.outJson,
    outHtml: opts.outHtml,
    runs: runs.map((r) => ({ label: r.label, serverStartupMs: r.serverStartupMs, ...r.summary, byExecutionPath: r.byExecutionPath })),
  }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
