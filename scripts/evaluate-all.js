#!/usr/bin/env node
/**
 * evaluate-all.js — the unified eval gate (#537).
 *
 * Quasnooze has many evaluators (voice scenarios, retrieval, conversation,
 * fast-path latency, acceptance, bench checks) but each had its own exit
 * behaviour and none ran under one verdict. This runner executes the
 * OFFLINE, deterministic set — the ones that need no model, network or
 * microphone — and reports one gate: PASS only if every member passes.
 *
 * The heavyweight or model-backed evaluators (evaluate-ai, speech,
 * voice-hardware, speculative, documents, coverage-holdout…) stay
 * opt-in/manual by design: CI cannot run them without a model, and a
 * gate that always skips is theatre. `verify` (npm test + audit + bench
 * --check) remains the release contract; this gate complements it.
 *
 * Usage:
 *   node scripts/evaluate-all.js            # run the gate, exit 0/1
 *   node scripts/evaluate-all.js --json     # machine-readable
 *   node scripts/evaluate-all.js --list     # just the members
 *   npm run evaluate:all
 *
 * Each member is spawned as its own process so a hang or crash in one
 * cannot mask the others; a timeout fails that member, not the run.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const EVAL_GATE_MEMBERS = Object.freeze([
  Object.freeze({ id: "voice-scenarios", script: "scripts/evaluate-voice-scenarios.js", why: "simulated voice users vs the real pipeline (132 trials)" }),
  Object.freeze({ id: "conversation", script: "scripts/evaluate-conversation.js", why: "scripted multi-turn conversation contracts" }),
  Object.freeze({ id: "retrieval", script: "scripts/evaluate-retrieval.js", why: "Recall@5 / MRR@5 / Recall@1 over the bench corpus" }),
  Object.freeze({ id: "fast-path-latency", script: "scripts/evaluate-fast-path-latency.js", why: "deterministic fast-path latency budget" }),
  Object.freeze({ id: "acceptance", script: "scripts/evaluate-acceptance.js", why: "product acceptance assertions" }),
  Object.freeze({ id: "bench-check", script: "scripts/bench.js", args: Object.freeze(["--check", "--no-suite"]), why: "benchmark baseline drift check" }),
]);

export const EVAL_GATE_TIMEOUT_MS = 600_000;

function runMember(member, { timeoutMs = EVAL_GATE_TIMEOUT_MS, cwd = process.cwd() } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [member.script, ...(member.args || []), "--json"], {
      cwd, stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true,
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* gone */ }
      const kill = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 5_000);
      kill.unref?.();
    }, timeoutMs);
    child.stdout?.on("data", (d) => { if (out.length < 2_000_000) out += d; });
    child.stderr?.on("data", (d) => { if (err.length < 64_000) err += d; });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ id: member.id, ok: false, code: null, ms: Date.now() - started, error: String(e.message || e), tail: String(err).trim().split("\n").slice(-3).join(" ") });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let parsed = null;
      try { parsed = JSON.parse(out); } catch { /* text reporters are fine */ }
      resolve({
        id: member.id,
        ok: code === 0,
        code,
        ms: Date.now() - started,
        ...(parsed ? { summary: summarize(parsed) } : {}),
        tail: parsed ? "" : String(out || err).trim().split("\n").slice(-3).join(" ").slice(0, 600),
      });
    });
  });
}

/** One-line human summary of a member's JSON, when it has obvious fields. */
export function summarize(parsed) {
  if (!parsed || typeof parsed !== "object") return "ran";
  const rate = parsed.overallRate ?? parsed.rate ?? parsed.accuracy;
  if (typeof rate === "number") return `${Math.round(rate * 1000) / 10}%`;
  if (parsed.verdict && typeof parsed.verdict === "object") return parsed.verdict.pass ? "pass" : "fail";
  if (Array.isArray(parsed.rows)) return `${parsed.rows.length} scenarios`;
  if (typeof parsed.recallAt5 === "number") return `R@5 ${parsed.recallAt5}`;
  return "ran";
}

export async function runEvalGate({ members = EVAL_GATE_MEMBERS, timeoutMs, cwd } = {}) {
  const results = [];
  for (const member of members) {
    results.push(await runMember(member, { timeoutMs, cwd }));
  }
  const failed = results.filter((r) => !r.ok);
  return {
    ok: failed.length === 0,
    members: results,
    failed: failed.map((r) => r.id),
    totalMs: results.reduce((s, r) => s + r.ms, 0),
    ranAt: new Date().toISOString(),
  };
}

export function renderEvalGate(gate) {
  const lines = ["", "  Quasnooze eval gate — offline deterministic evaluators", ""];
  for (const r of gate.members) {
    const member = EVAL_GATE_MEMBERS.find((m) => m.id === r.id);
    lines.push(`  ${r.ok ? "PASS" : "FAIL"}  ${r.id.padEnd(20)} ${String(Math.round(r.ms / 100) / 10).padStart(6)}s  ${r.summary || r.error || ""}`);
    if (!r.ok && r.tail) lines.push(`        ${r.tail.slice(0, 200)}`);
    if (member) lines.push(`        ${member.why}`);
  }
  lines.push("", `  ${gate.ok ? "GATE PASS" : `GATE FAIL (${gate.failed.join(", ")})`} · ${gate.members.length} members · ${(gate.totalMs / 1000).toFixed(1)}s`, "");
  return lines.join("\n");
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const args = process.argv.slice(2);
  if (args.includes("--list")) {
    for (const m of EVAL_GATE_MEMBERS) console.log(`${m.id.padEnd(20)} ${m.script} — ${m.why}`);
    process.exit(0);
  }
  try {
    const gate = await runEvalGate({});
    console.log(args.includes("--json") ? JSON.stringify(gate, null, 2) : renderEvalGate(gate));
    process.exit(gate.ok ? 0 : 1);
  } catch (err) {
    console.error(`evaluate-all: ${err.message}`);
    process.exit(2);
  }
}
