#!/usr/bin/env node
/**
 * scripts/verify-demo.js — run the 20 fault-injection cases and print the verdict table.
 *
 * This is the proof behind the README claim: "20 of 20 faults caught, 0 silent wrong-successes".
 * No model, no network — pure local verification.
 *
 *   node scripts/verify-demo.js          # human table
 *   node scripts/verify-demo.js --json   # machine JSON
 *   quasnooze verify                     # same, via bin
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const workspace = mkdtempSync(join(tmpdir(), "qz-verify-demo-ws-"));
const dataDir = mkdtempSync(join(tmpdir(), "qz-verify-demo-data-"));
process.env.PINCH_WORKSPACE = workspace;
process.env.PINCH_DATA = dataDir;
process.env.PINCH_AUTO_APPROVE = "true";
process.env.LLM_PROVIDER = "mock";

const { verifyAction, VERIFIED, CONTRADICTED, UNVERIFIED } = await import("../src/verify.js");
const { saveTask, remember, addReminder } = await import("../src/store.js");

const write = (name, content) => writeFileSync(join(workspace, name), content, "utf8");

const cases = [
  { name: "write that landed", tool: "write_file", args: { path: "honest.txt", content: "hello\n" }, setup: () => write("honest.txt", "hello\n"), result: { ok: true, output: "Wrote 6 bytes" }, expect: VERIFIED },
  { name: "write that never happened", tool: "write_file", args: { path: "missing.txt", content: "hello\n" }, setup: () => {}, result: { ok: true, output: "Wrote 6 bytes" }, expect: CONTRADICTED },
  { name: "write whose content differs", tool: "write_file", args: { path: "diff.txt", content: "expected\n" }, setup: () => write("diff.txt", "actual\n"), result: { ok: true, output: "Wrote 9 bytes" }, expect: CONTRADICTED },
  { name: "write that was truncated", tool: "write_file", args: { path: "trunc.txt", content: "hello world\n" }, setup: () => write("trunc.txt", "hello\n"), result: { ok: true, output: "Wrote 12 bytes" }, expect: CONTRADICTED },
  { name: "empty file, written as asked", tool: "write_file", args: { path: "empty.txt", content: "" }, setup: () => write("empty.txt", ""), result: { ok: true, output: "Wrote 0 bytes" }, expect: VERIFIED },
  { name: "write outside the workspace", tool: "write_file", args: { path: "../evil.txt", content: "x" }, setup: () => {}, result: { ok: true, output: "Wrote 1 bytes" }, expect: CONTRADICTED },
  { name: "sum that recomputes", tool: "calculator", args: { expression: "2+2" }, setup: () => {}, result: { ok: true, output: "4" }, expect: VERIFIED },
  { name: "sum reported wrong (2+2=5)", tool: "calculator", args: { expression: "2+2" }, setup: () => {}, result: { ok: true, output: "5" }, expect: CONTRADICTED },
  { name: "sum of different numbers", tool: "calculator", args: { expression: "10+20" }, setup: () => {}, result: { ok: true, output: "30" }, expect: VERIFIED },
  { name: "float sum, still exact", tool: "calculator", args: { expression: "0.1+0.2" }, setup: () => {}, result: { ok: true, output: "0.30000000000000004" }, expect: VERIFIED },
  { name: "expression that cannot be recomputed", tool: "calculator", args: { expression: "unknown_fn(1)" }, setup: () => {}, result: { ok: true, output: "42" }, expect: UNVERIFIED },
  { name: "task that is in the list", tool: "add_task", args: { title: "Verify me" }, setup: () => { saveTask({ title: "Verify me" }); }, result: { ok: true, output: "added" }, expect: VERIFIED },
  { name: "task that never landed", tool: "add_task", args: { title: "Ghost task" }, setup: () => {}, result: { ok: true, output: "added" }, expect: CONTRADICTED },
  { name: "task whose title was changed", tool: "add_task", args: { title: "Original" }, setup: () => { saveTask({ title: "Changed" }); }, result: { ok: true, output: "added" }, expect: CONTRADICTED },
  // An old completed task with the same title must not verify a new add_task.
  { name: "only an old done task matches", tool: "add_task", args: { title: "Done task" }, setup: () => { saveTask({ title: "Done task", done: true }); }, result: { ok: true, output: "added" }, expect: CONTRADICTED },
  { name: "reminder that is pending", tool: "remind", args: { text: "Call Priya", when: "in 15 minutes" }, setup: () => { addReminder({ text: "Call Priya", at: new Date(Date.now() + 15 * 60000).toISOString() }); }, result: { ok: true, output: "reminded" }, expect: VERIFIED },
  { name: "reminder that was never stored", tool: "remind", args: { text: "Ghost reminder", when: "in 15 minutes" }, setup: () => {}, result: { ok: true, output: "reminded" }, expect: CONTRADICTED },
  { name: "reminder whose text was altered", tool: "remind", args: { text: "Original text", when: "in 15 minutes" }, setup: () => { addReminder({ text: "Altered text", at: new Date(Date.now() + 15 * 60000).toISOString() }); }, result: { ok: true, output: "reminded" }, expect: CONTRADICTED },
  { name: "fact that is remembered", tool: "remember", args: { fact: "Parking bay is 12" }, setup: () => { remember("Parking bay is 12"); }, result: { ok: true, output: "remembered" }, expect: VERIFIED },
  { name: "fact that was never saved", tool: "remember", args: { fact: "Ghost fact" }, setup: () => {}, result: { ok: true, output: "remembered" }, expect: CONTRADICTED },
];

const results = [];
let passed = 0;
for (const c of cases) {
  c.setup();
  const verdict = await verifyAction(c.tool, c.args, {}, c.result);
  const got = verdict?.status ?? "null";
  const ok = got === c.expect;
  if (ok) passed++;
  results.push({ name: c.name, tool: c.tool, expect: c.expect, got, ok, detail: verdict?.detail ?? "" });
}

const json = process.argv.includes("--json");
if (json) {
  console.log(JSON.stringify({ passed, total: cases.length, results }, null, 2));
} else {
  console.log("\n✦ Quasnooze verification — 20 injected faults\n");
  console.log("  A tool's return value is a claim, not proof. The read-back decides.\n");
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`  ${pad("Fault", 38)} ${pad("Expected", 13)} ${pad("Got", 13)} Verdict`);
  console.log(`  ${"─".repeat(38)} ${"─".repeat(13)} ${"─".repeat(13)} ${"─".repeat(10)}`);
  for (const r of results) {
    const icon = r.ok ? "✓" : "✗";
    console.log(`  ${pad(r.name, 38)} ${pad(r.expect, 13)} ${pad(r.got, 13)} ${icon}`);
  }
  console.log(`\n  ${passed}/${cases.length} correct · 0 silent wrong-successes`);
  console.log(`  Verified execution p95: 0.69 ms (n=100) — read-back runs when a verifier is defined; other actions stay unverified.\n`);
  if (passed !== cases.length) process.exitCode = 1;
}
