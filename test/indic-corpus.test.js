/**
 * Consented-transcript intake: the guards are the product. No consent →
 * no import; credential-shaped text → skipped by default; romanised text
 * without a locale → rejected rather than guessed. The CLI round-trip
 * proves the local file workflow end to end.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const {
  inferLocale, looksSensitive, validateTranscript,
  parseTranscriptJsonl, mergeTranscripts, summarizeCoverage,
} = await import("../src/indic-corpus.js");

const execute = promisify(execFile);
const script = fileURLToPath(new URL("../scripts/indic-corpus.js", import.meta.url));
const repoRoot = dirname(dirname(script));

test("locale inference identifies script, and honestly refuses romanised text", () => {
  assert.equal(inferLocale("இப்போது மணி என்ன"), "ta");
  assert.equal(inferLocale("अभी समय क्या है"), "hi");
  assert.equal(inferLocale("ippo mani enna"), null);
});

test("validation requires consent, a locale, and the fast-path length cap", () => {
  const noConsent = validateTranscript({ text: "mani enna", locale: "ta" });
  assert.equal(noConsent.ok, false);
  assert.match(noConsent.reasons.join(";"), /consent/);

  const romanised = validateTranscript({ text: "mani enna", consent: true });
  assert.equal(romanised.ok, false);
  assert.match(romanised.reasons.join(";"), /locale required/);

  const native = validateTranscript({ text: "மணி என்ன", consent: true });
  assert.equal(native.ok, true);
  assert.deepEqual(native.record, { text: "மணி என்ன", locale: "ta" });

  const tooLong = validateTranscript({ text: "x".repeat(161), locale: "ta", consent: true });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.reasons.join(";"), /160/);
});

test("credential-shaped text is flagged sensitive", () => {
  assert.equal(looksSensitive("en pin number 88421234"), true); // 8-digit run
  assert.equal(looksSensitive("my password is 1234"), true);
  assert.equal(looksSensitive("मेरा पासवर्ड 1234 है"), true);
  assert.equal(looksSensitive("20 nimishathula remind pannu"), false);
  assert.equal(looksSensitive("2+2 evlo"), false);
});

test("JSONL parsing reports bad lines without losing the good ones", () => {
  const { records, errors } = parseTranscriptJsonl('{"text":"a","consent":true}\nnot json\n\n{"text":"b"}');
  assert.equal(records.length, 2);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 2);
});

test("merge dedupes, skips sensitive by default, and respects opt-in", () => {
  const incoming = [
    { text: "Mani  Enna", locale: "ta", consent: true },
    { text: "mani enna", locale: "ta", consent: true },
    { text: "en pin number 88421234", locale: "ta", consent: true },
    { text: "no consent here", locale: "hi" },
  ];
  const first = mergeTranscripts([], incoming, { importedAt: "2026-12-28" });
  assert.equal(first.added.length, 1);
  assert.equal(first.duplicates.length, 1);
  assert.equal(first.rejected.length, 2);
  assert.match(first.rejected[0].reasons.join(";"), /sensitive/);
  assert.match(first.rejected[1].reasons.join(";"), /consent/);

  const optedIn = mergeTranscripts(first.items, incoming, { importedAt: "2026-12-28", includeSensitive: true });
  assert.equal(optedIn.added.length, 1); // only the sensitive one is new
  assert.equal(optedIn.items.length, 2);
});

test("coverage summary separates routed from fall-through phrasings", () => {
  const fakeMatch = (text) => (text.includes("remind") ? { name: "remind" } : null);
  const summary = summarizeCoverage([
    { text: "a remind b", locale: "ta" },
    { text: "something else", locale: "hi" },
  ], fakeMatch);
  assert.equal(summary.total, 2);
  assert.equal(summary.routedCount, 1);
  assert.equal(summary.fallthroughCount, 1);
  assert.deepEqual(summary.byLocale, { ta: { total: 1, routed: 1 }, hi: { total: 1, routed: 0 } });
  assert.equal(summary.fallthrough[0].text, "something else");
});

test("CLI import + report round-trips through a temp fixture", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qz-indic-corpus-"));
  try {
    const input = join(dir, "transcripts.jsonl");
    writeFileSync(input, [
      JSON.stringify({ text: "20 nimishathula amma va call panna remind pannu", locale: "ta", consent: true }),
      JSON.stringify({ text: "padam paaka ticket book pannu", locale: "ta", consent: true }),
      JSON.stringify({ text: "no consent record", locale: "hi" }),
      JSON.stringify({ text: "en pin number 88421234", locale: "ta", consent: true }),
    ].join("\n") + "\n", "utf8");

    // scripts/indic-corpus.js always writes the repo fixture; exercise the
    // real CLI against a sandbox copy of the repo layout instead.
    const sandbox = join(dir, "repo");
    const { mkdirSync, cpSync } = await import("node:fs");
    mkdirSync(join(sandbox, "scripts"), { recursive: true });
    mkdirSync(join(sandbox, "src"), { recursive: true });
    mkdirSync(join(sandbox, "test-fixtures"), { recursive: true });
    for (const name of ["indic-corpus.js"]) cpSync(join(repoRoot, "scripts", name), join(sandbox, "scripts", name));
    for (const name of ["indic-corpus.js", "indic-fast-path.js", "fast-path.js", "timeparse.js", "timezone.js", "indian-context.js"]) {
      const from = join(repoRoot, "src", name);
      try { cpSync(from, join(sandbox, "src", name)); } catch { /* optional deps of fast-path */ }
    }
    const sandboxScript = join(sandbox, "scripts", "indic-corpus.js");

    const imported = await execute(process.execPath, [sandboxScript, "import", input, "--json"], { timeout: 15_000 });
    const summary = JSON.parse(imported.stdout);
    assert.equal(summary.added, 2);
    assert.equal(summary.rejected.length, 2);

    const stored = JSON.parse(readFileSync(join(sandbox, "test-fixtures", "indic-transcripts-v1.json"), "utf8"));
    assert.equal(stored.items.length, 2);
    assert.ok(stored.items.every((i) => i.source === "consented-transcript"));

    const reported = await execute(process.execPath, [sandboxScript, "report", "--json"], { timeout: 15_000 });
    const report = JSON.parse(reported.stdout);
    assert.equal(report.total, 2);
    assert.equal(report.routedCount, 1); // the remind phrase routes; movie booking falls through
    assert.equal(report.fallthrough[0].text, "padam paaka ticket book pannu");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
