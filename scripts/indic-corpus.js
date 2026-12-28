#!/usr/bin/env node
/**
 * indic-corpus.js — import consented Tamil/Hindi transcripts and report
 * how often the deterministic Indic fast path already routes them.
 *
 *   node scripts/indic-corpus.js import <transcripts.jsonl> [--include-sensitive]
 *   node scripts/indic-corpus.js report [--json]
 *   npm run indic:corpus -- report
 *
 * Input JSONL, one record per line:
 *   { "text": "20 nimishathula amma va call panna remind pannu", "locale": "ta", "consent": true }
 *
 * Imports land in test-fixtures/indic-transcripts-v1.json (local file;
 * review it before committing). Records without consent, over-length
 * records, and sensitive-looking records are refused and reported.
 * Nothing is uploaded anywhere.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CORPUS_ABOUT, mergeTranscripts, parseTranscriptJsonl, summarizeCoverage,
} from "../src/indic-corpus.js";
import { matchFastIntent } from "../src/fast-path.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = join(root, "test-fixtures", "indic-transcripts-v1.json");
const args = process.argv.slice(2);
const command = args[0] ?? "report";
const asJson = args.includes("--json");
const includeSensitive = args.includes("--include-sensitive");

function loadFixture() {
  if (!existsSync(FIXTURE)) return { about: CORPUS_ABOUT, items: [] };
  return JSON.parse(readFileSync(FIXTURE, "utf8"));
}

function saveFixture(data) {
  writeFileSync(FIXTURE, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function doImport() {
  const file = args.find((a) => !a.startsWith("--") && a !== "import");
  if (!file) {
    console.error("usage: indic-corpus import <transcripts.jsonl> [--include-sensitive]");
    process.exitCode = 2;
    return;
  }
  if (!existsSync(file)) {
    console.error(`no such file: ${file}`);
    process.exitCode = 2;
    return;
  }
  const { records, errors } = parseTranscriptJsonl(readFileSync(file, "utf8"));
  const fixture = loadFixture();
  const importedAt = new Date().toISOString().slice(0, 10);
  const result = mergeTranscripts(fixture.items ?? [], records, { importedAt, includeSensitive });
  fixture.about = CORPUS_ABOUT;
  fixture.items = result.items;
  saveFixture(fixture);

  const summary = {
    parsed: records.length,
    parseErrors: errors,
    added: result.added.length,
    duplicates: result.duplicates.length,
    rejected: result.rejected,
    totalStored: result.items.length,
  };
  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`imported ${summary.added} transcript(s); ${summary.duplicates} duplicate(s) skipped; ${summary.rejected.length} rejected; ${errors.length} unparseable line(s).`);
    console.log(`stored total: ${summary.totalStored} → ${FIXTURE}`);
    for (const err of errors) console.log(`  line ${err.line}: ${err.message}`);
    for (const r of summary.rejected) console.log(`  rejected ${JSON.stringify(r.text)}: ${r.reasons.join("; ")}`);
    console.log("review the fixture file before committing it.");
  }
  if (errors.length) process.exitCode = 1;
}

function doReport() {
  const fixture = loadFixture();
  const summary = summarizeCoverage(fixture.items ?? [], (text) => matchFastIntent(text));
  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(`# Consented Indic transcripts — ${summary.total} stored\n`);
  console.log(`routed by the deterministic fast path: ${summary.routedCount}`);
  console.log(`fall through to the model (expansion candidates): ${summary.fallthroughCount}\n`);
  console.log("| locale | routed | total |");
  console.log("|---|---|---|");
  for (const [locale, row] of Object.entries(summary.byLocale)) {
    console.log(`| ${locale} | ${row.routed} | ${row.total} |`);
  }
  if (summary.fallthrough.length) {
    console.log("\nfall-through phrasings (label deliberately before adding patterns):");
    for (const item of summary.fallthrough) console.log(`  · [${item.locale}] ${item.text}`);
  }
  if (summary.routed.length) {
    console.log("\nrouted phrasings:");
    for (const item of summary.routed) console.log(`  · [${item.locale}] ${item.text} → ${item.intent}`);
  }
}

if (command === "import") doImport();
else if (command === "report") doReport();
else {
  console.error(`unknown command: ${command} (expected import | report)`);
  process.exitCode = 2;
}
