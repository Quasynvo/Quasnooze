#!/usr/bin/env node
/**
 * evaluate-indic-fast-path.js — coverage and safety of the Tamil/Hindi
 * deterministic matcher (src/indic-fast-path.js via src/fast-path.js).
 *
 * Same asymmetry as scripts/fast-path-eval.js: a wrong route on a negative
 * exits 1; a missed positive is printed (it costs one model turn) but is
 * not an error.
 *
 * Usage:
 *   node scripts/evaluate-indic-fast-path.js [--json]
 *   npm run evaluate:indic
 */
import { readFileSync } from "node:fs";
import { matchFastIntent } from "../src/fast-path.js";

const corpus = JSON.parse(readFileSync("test-fixtures/indic-fast-path-corpus.json", "utf8"));
const asJson = process.argv.includes("--json");

const results = [];
for (const item of corpus.items) {
  const started = process.hrtime.bigint();
  const match = matchFastIntent(item.text);
  const micros = Number(process.hrtime.bigint() - started) / 1000;
  const got = match?.name ?? null;
  const argsOk = !item.intent || JSON.stringify(match?.args) === JSON.stringify(item.args);
  results.push({ ...item, got, argsOk, micros, correct: got === (item.intent ?? null) && argsOk });
}

const positives = results.filter((r) => r.intent);
const negatives = results.filter((r) => !r.intent);
const matched = positives.filter((r) => r.correct);
const wrongRoutes = negatives.filter((r) => r.got);
const missed = positives.filter((r) => !r.correct);
const p50 = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};
const group = (rows, keyOf) => {
  const out = {};
  for (const name of [...new Set(rows.map(keyOf))].sort()) {
    const subset = rows.filter((r) => keyOf(r) === name);
    out[name] = { total: subset.length, matched: subset.filter((r) => r.correct).length };
  }
  return out;
};

const report = {
  corpus: results.length,
  positives: positives.length,
  negatives: negatives.length,
  coverage: positives.length ? +(matched.length / positives.length).toFixed(4) : 0,
  wrongRoutes: wrongRoutes.map((r) => ({ text: r.text, got: r.got })),
  missed: missed.map((r) => ({ text: r.text, expected: r.intent, got: r.got })),
  decisionMicrosP50: +p50(results.map((r) => r.micros)).toFixed(1),
  byIntent: group(positives, (r) => r.intent),
  byLocale: group(positives, (r) => r.locale ?? "unknown"),
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`# Indic fast path — ${report.corpus} labelled Tamil/Hindi utterances\n`);
  console.log(`coverage of deterministic turns: ${(report.coverage * 100).toFixed(1)}% (${matched.length}/${positives.length})`);
  console.log(`wrong routes: ${report.wrongRoutes.length} of ${report.negatives} negatives`);
  console.log(`decision time: p50 ${report.decisionMicrosP50} µs, matcher only, in-process\n`);
  console.log("| intent | matched | total |");
  console.log("|---|---|---|");
  for (const [name, row] of Object.entries(report.byIntent)) console.log(`| \`${name}\` | ${row.matched} | ${row.total} |`);
  console.log("\n| locale | matched | total |");
  console.log("|---|---|---|");
  for (const [name, row] of Object.entries(report.byLocale)) console.log(`| ${name} | ${row.matched} | ${row.total} |`);
  if (missed.length) {
    console.log("\nmissed (safe — these take the model path):");
    for (const row of missed) console.log(`  · ${row.text} (expected ${row.expected}, got ${row.got})`);
  }
  if (wrongRoutes.length) {
    console.log("\nrouted but should not have been:");
    for (const row of wrongRoutes) console.log(`  ✖ ${row.text} → ${row.got}`);
  }
}

process.exitCode = wrongRoutes.length ? 1 : 0;
