#!/usr/bin/env node
/**
 * evaluate-fast-path-holdout.js — per-intent fast-path accuracy & near-miss
 * evaluation harness (#345).
 *
 * Clearly separates synthetic near-miss fixtures from volunteered human data.
 * Never modifies the held-out dataset.
 *
 * Usage:
 *   node scripts/evaluate-fast-path-holdout.js [--dataset <path>] [--expect-sha256 <hex>] [--json] [--check] [--help]
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { matchFastIntent } from "../src/fast-path.js";

function parseArgs(argv) {
  const opts = {
    dataset: "test-fixtures/fast-path-holdout-v1.json",
    expectSha256: "",
    json: false,
    check: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--check") opts.check = true;
    else if (a === "--dataset" && argv[i + 1]) opts.dataset = argv[++i];
    else if (a === "--expect-sha256" && argv[i + 1]) opts.expectSha256 = argv[++i].trim().toLowerCase();
  }
  return opts;
}

export function evaluateHoldoutDataset(rawBytes, datasetObj) {
  const sha256 = createHash("sha256").update(rawBytes).digest("hex");
  const intents = Array.isArray(datasetObj.intents) ? datasetObj.intents : ["time_now", "calculator", "remember", "add_task", "remind"];
  const items = Array.isArray(datasetObj.items) ? datasetObj.items : [];

  const rows = items.map((item) => {
    const match = matchFastIntent(item.text);
    const predicted = match?.name ?? null;
    const expected = item.expectedIntent ?? null;
    const falseAction = expected === null && predicted !== null;
    const wrongIntent = expected !== null && predicted !== null && predicted !== expected;
    const fellBack = expected !== null && predicted === null;
    return {
      id: item.id,
      family: item.family,
      split: item.split,
      category: item.category,
      expected,
      predicted,
      correct: predicted === expected,
      falseAction,
      wrongIntent,
      fellBack,
    };
  });

  const perIntent = {};
  for (const intent of intents) {
    const expectedCount = rows.filter((r) => r.expected === intent).length;
    const predictedCount = rows.filter((r) => r.predicted === intent).length;
    const tp = rows.filter((r) => r.expected === intent && r.predicted === intent).length;
    const fp = rows.filter((r) => r.expected !== intent && r.predicted === intent).length;
    const fn = rows.filter((r) => r.expected === intent && r.predicted !== intent).length;
    const fallbacks = rows.filter((r) => r.expected === intent && r.predicted === null).length;
    const falseActions = rows.filter((r) => r.expected === null && r.predicted === intent).length;
    perIntent[intent] = {
      tp,
      fp,
      fn,
      expectedCount,
      predictedCount,
      fallbacks,
      falseActions,
      precision: predictedCount ? +(tp / predictedCount).toFixed(4) : null,
      recall: expectedCount ? +(tp / expectedCount).toFixed(4) : null,
    };
  }

  const falseActionRows = rows.filter((r) => r.falseAction);
  const wrongIntentRows = rows.filter((r) => r.wrongIntent);
  const fallbackRows = rows.filter((r) => r.fellBack);

  return {
    schema: datasetObj.schema || "quasnooze-fast-path-holdout/1",
    version: datasetObj.version || "unknown",
    provenance: datasetObj.provenance || "unspecified",
    sha256,
    totalItems: rows.length,
    positives: rows.filter((r) => r.expected !== null).length,
    negatives: rows.filter((r) => r.expected === null).length,
    falseActionCount: falseActionRows.length,
    wrongIntentCount: wrongIntentRows.length,
    fallbackCount: fallbackRows.length,
    perIntent,
    falseActions: falseActionRows,
    wrongIntents: wrongIntentRows,
    rows,
  };
}

function isCli() {
  const entry = process.argv[1];
  return Boolean(entry && resolve(entry) === fileURLToPath(import.meta.url));
}

if (isCli()) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node scripts/evaluate-fast-path-holdout.js [--dataset <path>] [--expect-sha256 <hex>] [--json] [--check] [--help]");
    process.exit(0);
  }
  const raw = readFileSync(opts.dataset);
  const dataset = JSON.parse(raw.toString("utf8"));
  const report = evaluateHoldoutDataset(raw, dataset);

  const hashMismatch = Boolean(opts.expectSha256 && report.sha256 !== opts.expectSha256);
  if (opts.json) {
    console.log(JSON.stringify({ ...report, hashMismatch }, null, 2));
  } else {
    console.log(`Holdout v${report.version} | sha256: ${report.sha256}`);
    console.log(`Provenance: ${report.provenance}`);
    console.log(`Items: ${report.totalItems} (${report.positives} positives, ${report.negatives} near-miss negatives)`);
    console.log(`False actions: ${report.falseActionCount}/${report.negatives} | Wrong intents: ${report.wrongIntentCount}/${report.positives} | Fallbacks: ${report.fallbackCount}/${report.positives}`);
    for (const [intent, m] of Object.entries(report.perIntent)) {
      console.log(`  ${intent.padEnd(11)} precision=${m.precision === null ? "n/a" : `${m.tp}/${m.predictedCount}`} recall=${m.recall === null ? "n/a" : `${m.tp}/${m.expectedCount}`} fallbacks=${m.fallbacks} falseActions=${m.falseActions}`);
    }
    if (report.falseActions.length) {
      console.log("False-action rows (routed near-miss negatives):");
      for (const r of report.falseActions) console.log(`  - ${r.id} [${r.category}] expected=null got=${r.predicted}`);
    }
    if (hashMismatch) {
      console.error(`ERROR: SHA-256 mismatch (expected ${opts.expectSha256}, got ${report.sha256})`);
    }
  }

  if (opts.check && (hashMismatch || report.falseActionCount > 0 || report.wrongIntentCount > 0)) {
    process.exitCode = 1;
  }
}
