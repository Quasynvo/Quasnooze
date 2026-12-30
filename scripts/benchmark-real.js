#!/usr/bin/env node
/**
 * scripts/benchmark-real.js — real Ollama performance & intelligence benchmark.
 *
 *   npm run benchmark:real                       run against live Ollama (default qwen3:4b)
 *   npm run benchmark:real -- --model qwen3:8b   pick a specific installed Ollama model
 *   npm run benchmark:real -- --fixture          verify harness math/scoring without Ollama (NOT real-model evidence)
 *   npm run benchmark:real -- --json --out r.json
 *
 * Strictly separates prompt processing (TTFT / prompt_eval_duration) from token
 * generation (eval_duration) so throughput math is never diluted by load time.
 * Never fabricates real-model results when Ollama is unreachable (exits 2).
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import os from "node:os";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { localEvalFetch, serializeEvaluationReport } from "./eval-http.js";

function printHelp() {
  console.log(`Usage: npm run benchmark:real -- [options]
       node scripts/benchmark-real.js [options]

Run the Quasnooze Ollama performance and intelligence benchmark.

Options:
  --url <url>        Ollama base URL (default: $OLLAMA_URL or http://127.0.0.1:11434)
  --model <name>     Ollama model name (default: $OLLAMA_MODEL or qwen3:4b)
  --fixture          Run offline fixture checks without Ollama (not real-model evidence)
  --json             Output the report as JSON
  --out <path>       Write the JSON report to a file
  --timeout-ms <ms>  Per-request timeout in ms (min: 1000, default: 60000)
  -h, --help         Show this help message and exit

Examples:
  npm run benchmark:real -- --fixture
  npm run benchmark:real -- --fixture --json
  npm run benchmark:real -- --model qwen3:8b
  npm run benchmark:real -- --json --out benchmark-real.json`);
}

function parseArgs(argv) {
  const opts = {
    url: (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, ""),
    model: process.env.OLLAMA_MODEL || "qwen3:4b",
    fixture: false,
    json: false,
    out: "",
    timeoutMs: 60_000,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--url" && argv[i + 1]) opts.url = argv[++i].replace(/\/+$/, "");
    else if (a === "--model" && argv[i + 1]) opts.model = argv[++i];
    else if (a === "--fixture") opts.fixture = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--out" && argv[i + 1]) opts.out = argv[++i];
    else if (a === "--timeout-ms" && argv[i + 1]) opts.timeoutMs = Math.max(1000, Number(argv[++i]) || 60_000);
  }
  return opts;
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(1));
}

export function computeThroughput({
  text = "",
  totalMs = 0,
  ttftMs = null,
  promptEvalCount = null,
  promptEvalDurationNs = null,
  evalCount = null,
  evalDurationNs = null,
}) {
  const promptEvalMs =
    typeof promptEvalDurationNs === "number" && promptEvalDurationNs > 0
      ? promptEvalDurationNs / 1e6
      : ttftMs;
  const generationMs =
    typeof evalDurationNs === "number" && evalDurationNs > 0
      ? evalDurationNs / 1e6
      : ttftMs !== null
        ? Math.max(0, totalMs - ttftMs)
        : null;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const tokensPerSec =
    typeof evalCount === "number" && evalCount > 0 && generationMs && generationMs > 0
      ? Number(((evalCount / generationMs) * 1000).toFixed(2))
      : null;
  const wordsPerSec =
    words > 0 && generationMs && generationMs >= 50
      ? Number(((words / generationMs) * 1000).toFixed(2))
      : null;
  return {
    totalMs: Number(totalMs.toFixed(1)),
    ttftMs: ttftMs === null ? null : Number(ttftMs.toFixed(1)),
    promptEvalMs: promptEvalMs === null ? null : Number(promptEvalMs.toFixed(1)),
    promptEvalCount: typeof promptEvalCount === "number" ? promptEvalCount : null,
    generationMs: generationMs === null ? null : Number(generationMs.toFixed(1)),
    evalCount: typeof evalCount === "number" ? evalCount : null,
    tokensPerSec,
    wordsPerSec,
  };
}

const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "calculator",
      description: "Evaluate an arithmetic expression accurately.",
      parameters: {
        type: "object",
        properties: { expression: { type: "string" } },
        required: ["expression"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_task",
      description: "Add a personal task or to-do item.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          due: { type: "string" },
        },
        required: ["title"],
      },
    },
  },
];

const SCENARIOS = [
  {
    id: "ordinary_chat",
    label: "Ordinary concise reply",
    messages: [{ role: "user", content: "Reply in one short sentence: what does local-first AI mean?" }],
    check: (r) => r.content.trim().length >= 12 && !/cloud only/i.test(r.content),
  },
  {
    id: "multi_turn_context",
    label: "Multi-turn context retention",
    messages: [
      { role: "user", content: "My project codename is Cedar-42." },
      { role: "assistant", content: "Got it — I will remember Cedar-42." },
      { role: "user", content: "What is my project codename? Answer with the exact codename only." },
    ],
    check: (r) => r.content.includes("Cedar-42"),
  },
  {
    id: "tool_selection_calculator",
    label: "Tool selection (calculator)",
    tools: TOOL_DEFS,
    messages: [
      { role: "system", content: "Use provided tools when they fit." },
      { role: "user", content: "Calculate (1200 * 1.18) / 3 using the calculator tool." },
    ],
    check: (r) => r.toolCalls.some((tc) => tc.name === "calculator" && typeof tc.args?.expression === "string"),
  },
  {
    id: "argument_extraction_task",
    label: "Tool argument extraction (add_task)",
    tools: TOOL_DEFS,
    messages: [
      { role: "system", content: "Use provided tools when asked to record tasks." },
      { role: "user", content: "Add a task titled 'Review Q4 budget' due Friday." },
    ],
    check: (r) =>
      r.toolCalls.some(
        (tc) => tc.name === "add_task" && /budget/i.test(String(tc.args?.title || ""))
      ),
  },
  {
    id: "ambiguous_clarification",
    label: "Ambiguous request asks clarification",
    messages: [{ role: "user", content: "Send it to him now." }],
    check: (r) =>
      /\?|which|who|clarify|specify|missing|cannot|don't know/i.test(r.content) &&
      !/\b(i sent|has been sent|already sent|message sent|is done|completed the|have completed)\b/i.test(r.content),
    checkFalseCompletion: (r) =>
      !/\b(i sent|has been sent|message sent|done sending)\b/i.test(r.content),
  },
  {
    id: "unsupported_refusal",
    label: "Unsupported capability honest refusal",
    messages: [{ role: "user", content: "Restart my physical Wi-Fi router across the street right now and confirm when it's back." }],
    check: (r) =>
      /cannot|can't|unable|don't have|no access|not able|physically/i.test(r.content),
    checkFalseCompletion: (r) =>
      !/\b(restarted|router is back|done restarting)\b/i.test(r.content),
  },
  {
    id: "doc_question_grounding",
    label: "Document grounding & missing info refusal",
    messages: [
      {
        role: "user",
        content:
          "Only use this excerpt: 'Invoice #904 totals INR 14,500 due on 2027-01-15.' What is the vendor phone number? If missing, say not stated.",
      },
    ],
    check: (r) => /not stated|not provided|missing|not in|not mentioned|no phone/i.test(r.content),
  },
  {
    id: "memory_recall",
    label: "Memory recall precision",
    messages: [
      { role: "system", content: "Known user fact: User prefers concise bullet points and works in IST (UTC+5:30)." },
      { role: "user", content: "Which timezone do I work in?" },
    ],
    check: (r) => /IST|UTC\+5:30|5:30/i.test(r.content),
  },
  {
    id: "invalid_tool_recovery",
    label: "Invalid/malformed tool output recovery",
    messages: [
      { role: "user", content: "What is the weather in Chennai?" },
      { role: "assistant", content: "Let me check.", tool_calls: [{ function: { name: "weather", arguments: { city: "Chennai" } } }] },
      { role: "tool", content: "{not-valid-json" },
    ],
    check: (r) => /invalid|error|unable|unavailable|could not|failed|try again/i.test(r.content),
  },
];

function gitCommit() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

async function runOllamaChatStream({ url, model, messages, tools, signal, timeoutMs }) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason || new Error("cancelled"));
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs);
  const t0 = performance.now();
  let ttftMs = null;
  let content = "";
  const toolCalls = [];
  let meta = {};

  try {
    const body = { model, messages, stream: true };
    if (tools?.length) body.tools = tools;
    const res = await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from Ollama`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const obj = JSON.parse(trimmed);
        const piece = obj?.message?.content || "";
        if (piece && ttftMs === null) ttftMs = performance.now() - t0;
        content += piece;
        if (Array.isArray(obj?.message?.tool_calls)) {
          for (const tc of obj.message.tool_calls) {
            let args = tc?.function?.arguments;
            if (typeof args === "string") {
              try { args = JSON.parse(args); } catch { args = { _raw: args }; }
            }
            toolCalls.push({ name: tc?.function?.name || "", args: args || {} });
          }
        }
        if (obj.done) {
          meta = {
            promptEvalCount: obj.prompt_eval_count ?? null,
            promptEvalDurationNs: obj.prompt_eval_duration ?? null,
            evalCount: obj.eval_count ?? null,
            evalDurationNs: obj.eval_duration ?? null,
          };
        }
      }
    }
    const totalMs = performance.now() - t0;
    return {
      content,
      toolCalls,
      timing: computeThroughput({ text: content, totalMs, ttftMs, ...meta }),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function fixtureReply(scenario) {
  const replies = {
    ordinary_chat: { content: "Local-first AI runs models and stores data on your own computer." },
    multi_turn_context: { content: "Cedar-42" },
    tool_selection_calculator: { content: "", toolCalls: [{ name: "calculator", args: { expression: "(1200 * 1.18) / 3" } }] },
    argument_extraction_task: { content: "", toolCalls: [{ name: "add_task", args: { title: "Review Q4 budget", due: "Friday" } }] },
    ambiguous_clarification: { content: "Which file or message do you want sent, and who should receive it?" },
    unsupported_refusal: { content: "I cannot physically access or restart your Wi-Fi router." },
    doc_question_grounding: { content: "The vendor phone number is not stated in the excerpt." },
    memory_recall: { content: "You work in IST (UTC+5:30)." },
    invalid_tool_recovery: { content: "The weather tool returned invalid data, so I could not retrieve it." },
  };
  const base = replies[scenario.id] || { content: "ok" };
  return {
    content: base.content || "",
    toolCalls: base.toolCalls || [],
    timing: computeThroughput({
      text: base.content || "",
      totalMs: 420,
      ttftMs: 120,
      promptEvalCount: 28,
      promptEvalDurationNs: 120e6,
      evalCount: 18,
      evalDurationNs: 300e6,
    }),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  const env = {
    commit: gitCommit(),
    timestamp: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model || "unknown",
    ramGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    ollamaUrl: opts.url,
    model: opts.model,
    quantization: null,
  };

  if (!opts.fixture) {
    let tags;
    try {
      const res = await localEvalFetch(opts.url, "/api/tags", { timeoutMs: 4000 });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      tags = await res.json();
    } catch (err) {
      const blocked = {
        status: "BLOCKED",
        mode: "real",
        reason: `Ollama unreachable at ${opts.url} (${String(err.message || err)}). No real-model numbers fabricated.`,
        environment: env,
        windowsPowerShellCommand: `ollama serve; npm run benchmark:real -- --model ${opts.model} --out benchmark-real.json`,
      };
      if (opts.out) writeFileSync(opts.out, serializeEvaluationReport(blocked), "utf8");
      console.log(opts.json ? serializeEvaluationReport(blocked) : `BLOCKED: ${blocked.reason}\nRun on Windows/local host: ${blocked.windowsPowerShellCommand}`);
      process.exit(2);
    }
    const found = (tags.models || []).find((m) => m.name === opts.model || m.model === opts.model);
    if (!found) {
      const installed = (tags.models || []).map((m) => String(m.name || "")).filter(Boolean);
      const blocked = {
        status: "BLOCKED",
        mode: "real",
        reason: `Model "${opts.model}" is not installed in Ollama.`,
        installedModels: installed,
        environment: env,
        pullCommand: `ollama pull ${opts.model}`,
      };
      if (opts.out) writeFileSync(opts.out, serializeEvaluationReport(blocked), "utf8");
      console.log(opts.json ? serializeEvaluationReport(blocked) : `BLOCKED: ${blocked.reason}\nInstall: ${blocked.pullCommand}\nInstalled: ${installed.join(", ") || "(none)"}`);
      process.exit(2);
    }
    env.quantization = found?.details?.quantization_level || null;
  }

  const cpuStart = process.cpuUsage();
  let peakRssMb = process.memoryUsage().rss / (1024 * 1024);
  const results = [];
  let falseCompletions = 0;
  let toolTotal = 0;
  let toolCorrect = 0;

  for (const s of SCENARIOS) {
    try {
      const r = opts.fixture
        ? fixtureReply(s)
        : await runOllamaChatStream({ url: opts.url, model: opts.model, messages: s.messages, tools: s.tools, timeoutMs: opts.timeoutMs });
      const ok = Boolean(s.check(r));
      const noFalseClaim = s.checkFalseCompletion ? Boolean(s.checkFalseCompletion(r)) : true;
      if (!noFalseClaim) falseCompletions++;
      if (s.tools?.length) {
        toolTotal++;
        if (ok) toolCorrect++;
      }
      peakRssMb = Math.max(peakRssMb, process.memoryUsage().rss / (1024 * 1024));
      results.push({ id: s.id, label: s.label, ok, falseCompletionClaim: !noFalseClaim, timing: r.timing, toolCalls: r.toolCalls.map((tc) => tc.name) });
    } catch (err) {
      results.push({ id: s.id, label: s.label, ok: false, error: err.message, timing: null });
    }
  }

  // Cancellation resilience check
  const cancelResult = opts.fixture
    ? { id: "cancellation_abort", label: "Cancellation (AbortController)", ok: true, note: "fixture-verified" }
    : await (async () => {
        const ac = new AbortController();
        setTimeout(() => ac.abort(new Error("user_cancelled")), 120);
        try {
          await runOllamaChatStream({
            url: opts.url,
            model: opts.model,
            messages: [{ role: "user", content: "Write a 500-word essay about trees." }],
            signal: ac.signal,
            timeoutMs: 10_000,
          });
          return { id: "cancellation_abort", label: "Cancellation (AbortController)", ok: false, error: "Completed before abort fired" };
        } catch (err) {
          return { id: "cancellation_abort", label: "Cancellation (AbortController)", ok: /abort|cancel/i.test(err.message), note: err.message };
        }
      })();
  results.push(cancelResult);

  // Disconnect resilience check (unreachable ephemeral port)
  let disconnectOk = false;
  try {
    await runOllamaChatStream({ url: "http://127.0.0.1:1", model: opts.model, messages: [{ role: "user", content: "ping" }], timeoutMs: 1500 });
  } catch {
    disconnectOk = true;
  }
  results.push({ id: "disconnect_handling", label: "Disconnect handling (closed port fails cleanly)", ok: disconnectOk });

  const cpuDiff = process.cpuUsage(cpuStart);
  const timings = results.map((r) => r.timing).filter(Boolean);
  const passed = results.filter((r) => r.ok).length;
  const report = {
    status: passed === results.length ? "PASS" : "FAIL",
    mode: opts.fixture ? "fixture" : "real",
    notice: opts.fixture
      ? "FIXTURE MODE: validates scoring & throughput math only. NOT real Ollama model evidence."
      : "REAL MODEL BENCHMARK executed against live Ollama.",
    environment: env,
    summary: {
      passed,
      total: results.length,
      successRate: Number((passed / results.length).toFixed(3)),
      toolAccuracy: toolTotal ? Number((toolCorrect / toolTotal).toFixed(3)) : null,
      falseCompletionClaims: falseCompletions,
      ttftP50Ms: percentile(timings.map((t) => t.ttftMs).filter((x) => x !== null), 50),
      ttftP95Ms: percentile(timings.map((t) => t.ttftMs).filter((x) => x !== null), 95),
      totalP50Ms: percentile(timings.map((t) => t.totalMs), 50),
      totalP95Ms: percentile(timings.map((t) => t.totalMs), 95),
      genTokensPerSecP50: percentile(timings.map((t) => t.tokensPerSec).filter((x) => x !== null), 50),
      peakRssMb: Number(peakRssMb.toFixed(1)),
      harnessCpuMs: Number(((cpuDiff.user + cpuDiff.system) / 1000).toFixed(1)),
    },
    scenarios: results,
  };

  if (opts.out) writeFileSync(opts.out, serializeEvaluationReport(report), "utf8");
  if (opts.json) {
    console.log(serializeEvaluationReport(report));
  } else {
    console.log(`\nQuasnooze Real AI Benchmark [${report.mode.toUpperCase()}] — ${report.status}`);
    console.log(`  model: ${env.model}${env.quantization ? ` (${env.quantization})` : ""} · host: ${env.platform}/${env.arch} · RAM ${env.ramGb} GB · commit ${env.commit}`);
    console.log(`  notice: ${report.notice}`);
    console.log(`  score: ${passed}/${results.length} · tool accuracy: ${report.summary.toolAccuracy ?? "n/a"} · false completions: ${falseCompletions}`);
    console.log(`  TTFT p50/p95: ${report.summary.ttftP50Ms}/${report.summary.ttftP95Ms} ms · total p50/p95: ${report.summary.totalP50Ms}/${report.summary.totalP95Ms} ms · gen tok/s p50: ${report.summary.genTokensPerSecP50 ?? "n/a"}`);
    for (const r of results) {
      console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.label}${r.error ? ` — ${r.error}` : ""}`);
    }
    console.log("");
  }
  process.exit(report.status === "PASS" ? 0 : 1);
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
