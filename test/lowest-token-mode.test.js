/**
 * lowest-token-mode.test.js — the efficiency blueprint, phase by phase.
 *
 * Covers dynamic top-K tool-schema pruning, KV-stable prompt prefixes,
 * typed receipt compression, extractive-first retrieval + LCS deltas,
 * the confidence-gated cascade, and the safe voice semantic cache with
 * grammar-shaped short replies.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  selectToolsForTurn,
  rankToolNamesForTurn,
  pruneToolSchemas,
  estimateToolSchemaTokens,
} from "../src/tool-router.js";
import {
  canonicalJson,
  orderedToolNames,
  promptPrefixFingerprint,
  sortToolsForStablePrefix,
  stableSystemPrefix,
} from "../src/prompt-cache.js";
import { buildSystemPrompt, SHORT_VOICE_REPLY_RULE } from "../src/prompt.js";
import { compressReceipts, receiptFor, summarizeTurn } from "../src/agent/receipts.js";
import { diffLinesDelta, extractExtractiveEvidence } from "../src/retrieval-delta.js";
import { createDocumentLibrary, defaultLibraryState } from "../src/document-library.js";
import { CASCADE_ROUTES, planTurnCascade, runCascade } from "../src/cascade.js";
import {
  constrainShortVoiceReply,
  createSemanticReplyCache,
  isCacheableVoiceQuery,
  validateShortVoiceReply,
} from "../src/voice-semantic-cache.js";
import { toolSchemas, TOOL_MAP } from "../src/tools.js";

const schemaFor = (name, description = name) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
  },
});

test("top-K ranking pins executed tools first, then turn groups and core", () => {
  const ranked = rankToolNamesForTurn({
    text: "compare the two documents",
    names: new Set(["docs_compare", "time_now", "shell", "search_web"]),
    groups: new Set(["docs", "core"]),
    executedTools: ["shell"],
    toolMeta: TOOL_MAP,
  });
  assert.equal(ranked[0].name, "shell", "a tool already executed this turn must never be pruned mid-flight");
  assert.ok(ranked.findIndex((r) => r.name === "docs_compare") < ranked.findIndex((r) => r.name === "search_web"));
  assert.ok(ranked.find(r => r.name === "shell").reasons.includes("executed-this-turn"));
});

test("pruneToolSchemas drops low-rank schemas to fit tokens, keeps must-keep, orders survivors canonically", () => {
  const schemas = [schemaFor("zeta"), schemaFor("alpha"), schemaFor("mid")];
  const pruned = pruneToolSchemas(schemas, {
    maxTokens: estimateToolSchemaTokens(schemas[1]) + 5,
    mustKeepNames: new Set(["zeta"]),
    rankedNames: ["alpha", "mid", "zeta"],
  });
  assert.deepEqual(pruned.keptNames, ["alpha", "zeta"], "must-keep survives even over budget; order is canonical name order");
  assert.deepEqual(pruned.droppedNames, ["mid"]);
  assert.equal(pruned.overflow, true);
  assert.deepEqual(orderedToolNames(pruned.schemas), pruned.keptNames);
});

test("real tool schemas prune under a tight budget without losing an executed tool", () => {
  const route = selectToolsForTurn({
    text: "Compare the two documents, check the files, and remind me tomorrow",
    allRegisteredNames: [...TOOL_MAP.keys()],
    toolMeta: TOOL_MAP,
  });
  const schemas = toolSchemas({ includeTool: (name) => route.names.has(name), compact: true, maxTokens: 1450 });
  const pruned = pruneToolSchemas(schemas, {
    maxTokens: 220,
    mustKeepNames: new Set(["read_file"]),
    rankedNames: route.rankedNames,
  });
  assert.ok(pruned.droppedNames.length > 0, "a 220-token budget cannot carry the whole reachable set");
  assert.ok(pruned.keptNames.includes("read_file"));
  assert.deepEqual(pruned.keptNames, [...pruned.keptNames].sort());
  assert.deepEqual(sortToolsForStablePrefix(schemas).map((s) => s.function.name), orderedToolNames(schemas));
});

test("KV prefix fingerprint ignores volatile suffix, tool order, and wall-clock lines", () => {
  const stable = "You are Quasnooze. Be accurate and brief.";
  const messagesA = [{ role: "system", content: `${stable}\n\n## Memory\nfact one\n## Current context\n- Date and time: Monday` }];
  const messagesB = [{ role: "system", content: `${stable}\n\n## Memory\nfact two changed\n## Current context\n- Date and time: Tuesday` }];
  const toolsA = [schemaFor("b_tool"), schemaFor("a_tool")];
  const toolsB = [schemaFor("a_tool"), schemaFor("b_tool")];
  assert.equal(stableSystemPrefix(messagesA[0].content), stable);
  assert.equal(promptPrefixFingerprint(messagesA, toolsA), promptPrefixFingerprint(messagesB, toolsB));
  const changed = [{ role: "system", content: `${stable} Extra stable rule.\n\n## Memory\nfact one` }];
  assert.notEqual(promptPrefixFingerprint(changed, toolsA), promptPrefixFingerprint(messagesA, toolsA));
  assert.equal(canonicalJson({ b: 1, a: { d: 4, c: 3 } }), canonicalJson({ a: { c: 3, d: 4 }, b: 1 }));
});

test("agent system prompt keeps policy before volatile memory and carries the spoken-reply shape", () => {
  const prompt = buildSystemPrompt({ channel: "desktop", multiStep: true });
  const receiptIdx = prompt.indexOf("## Reporting work you did with tools");
  const memoryIdx = prompt.indexOf("## Memory");
  assert.ok(receiptIdx > -1 && memoryIdx > -1 && receiptIdx < memoryIdx, "stable policy must precede per-turn memory for KV reuse");
  assert.ok(prompt.includes(SHORT_VOICE_REPLY_RULE));
  assert.ok(prompt.includes("at most two short sentences"));
});

test("receipt compression preserves exact totals and bounds failure detail", () => {
  const receipts = [
    receiptFor({
      tool: "move_path",
      args: { operations: [{}, {}, {}] },
      result: {
        ok: true,
        receipt: {
          requested: 3, applied: 1, failed: 1, notRun: 1, undoable: true,
          failedItems: [
            { from: "a.txt", to: "b/a.txt", reason: "EEXIST" },
            { from: "c.txt", to: "b/c.txt", reason: "missing" },
          ],
        },
      },
    }),
    receiptFor({ tool: "time_now", args: {}, result: { ok: true } }),
  ];
  const compressed = compressReceipts(receipts, { maxFailures: 1 });
  assert.equal(compressed.kind, "quasnooze-receipt-summary");
  assert.equal(compressed.totals.requested, 4);
  assert.equal(compressed.totals.applied, 2);
  assert.equal(compressed.totals.failed, 1);
  assert.equal(compressed.totals.notRun, 1);
  assert.equal(compressed.totals.undoable, true);
  assert.equal(Object.values(compressed.byTool.move_path.statuses).reduce((a, b) => a + b, 0), 1);
  assert.equal(compressed.byTool.move_path.statuses.PARTIALLY_COMPLETED, 1);
  assert.equal(compressed.failures.length, 1);
  assert.equal(compressed.failuresTruncated, 1);
  const summary = summarizeTurn({ receipts });
  assert.equal(summary.compressed.totals.applied, 2);
});

test("extractive evidence selects the answering sentence, not the chunk opener", () => {
  const { units } = extractExtractiveEvidence({
    question: "What is the GST total on the invoice?",
    passages: [
      {
        id: 1, fileName: "invoice.md", start: 1, end: 4,
        snippet: "This file was exported on Monday.\nThe invoice GST total is 1450 INR.\nPayment is due in thirty days.",
      },
      { id: 2, fileName: "notes.md", start: 1, end: 2, snippet: "Meeting notes mention GST policy generally." },
    ],
  });
  assert.ok(units.length >= 1);
  assert.ok(units.some((u) => /GST total is 1450/.test(u.text)));
  assert.equal(units[0].sourceId, 1);
  assert.deepEqual(units[0].matchedTerms.includes("gst"), true);
});

test("LCS delta preserves order, duplicates and line numbers", () => {
  const delta = diffLinesDelta("alpha\nbeta\ngamma\ndelta\ngamma", "alpha\nBETA\ngamma\nepsilon\ngamma", { context: 1 });
  assert.equal(delta.identical, false);
  assert.deepEqual(delta.counts, { added: 2, removed: 2, unchanged: 3 });
  assert.ok(delta.removed.some((r) => r.line === 2 && r.text === "beta"));
  assert.ok(delta.added.some((a) => a.line === 4 && a.text === "epsilon"));
  assert.ok(delta.hunks.length >= 1 && delta.hunks[0].context.length >= 1);
  assert.equal(diffLinesDelta("same\nlines", "same\nlines").identical, true);
});

test("document library compare exposes an LCS delta and ask answers from extracted evidence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-delta-"));
  try {
    writeFileSync(join(dir, "invoice-v1.md"), "Invoice total is 1000 INR.\nPayment terms are net 30 days.\n");
    writeFileSync(join(dir, "invoice-v2.md"), "Invoice total is 1500 INR.\nPayment terms are net 45 days.\n");
    let state = defaultLibraryState();
    const lib = createDocumentLibrary({ loadState: () => state, saveState: (next) => { state = next; } });
    lib.addFolder({ path: dir, label: "test" });
    await lib.reindex();
    const cmp = await lib.compare({ leftPath: join(dir, "invoice-v1.md"), rightPath: join(dir, "invoice-v2.md") });
    assert.ok(cmp.added.some((l) => /1500/.test(l)));
    assert.ok(cmp.delta.counts.added >= 2 && cmp.delta.counts.removed >= 2);
    const ask = await lib.ask({ question: "invoice total INR" });
    assert.equal(ask.grounded, true);
    assert.ok(ask.evidence.some((u) => /Invoice total is/.test(u.text)));
    assert.match(ask.answer, /\[\d+\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cascade gates fast path, skill replay and cache by confidence and danger", () => {
  const fast = planTurnCascade({ text: "what time is it", fastMatch: { name: "time_now", args: {} } });
  assert.equal(fast.route, CASCADE_ROUTES.FAST_PATH);

  const lowSpeech = planTurnCascade({ text: "delete that", confidence: 0.4, fastMatch: { name: "time_now", args: {} } });
  assert.equal(lowSpeech.route, CASCADE_ROUTES.CLARIFY, "low-confidence speech must not spend a deterministic action");

  const skill = planTurnCascade({ text: "review the code", skillMatch: { name: "review", confidence: 0.95 } });
  assert.equal(skill.route, CASCADE_ROUTES.SKILL_REPLAY);

  const cache = planTurnCascade({ text: "who are you", cacheMatch: { score: 0.97 } });
  assert.equal(cache.route, CASCADE_ROUTES.SEMANTIC_CACHE);

  const dangerousCache = planTurnCascade({ text: "delete the file", cacheMatch: { score: 0.99 }, dangerousIntent: true });
  assert.equal(dangerousCache.route, CASCADE_ROUTES.LOCAL_MODEL);
});

test("runCascade falls through refused and throwing stages to the first accepted result", async () => {
  const plan = planTurnCascade({ text: "hello", fastMatch: { name: "time_now", args: {} } });
  const result = await runCascade({
    [CASCADE_ROUTES.FAST_PATH]: async () => { throw new Error("boom"); },
    [CASCADE_ROUTES.LOCAL_MODEL]: async () => ({ accepted: true, value: "model answer" }),
  }, plan, { text: "hello" });
  assert.equal(result.accepted, true);
  assert.equal(result.stage, CASCADE_ROUTES.LOCAL_MODEL);
  assert.equal(result.value, "model answer");
  assert.equal(result.tried.length, 2);
  assert.match(result.tried[0].reason, /boom/);
});

test("voice semantic cache serves safe fuzzy hits and refuses volatile or mutating queries", () => {
  let now = 1_000_000;
  const cache = createSemanticReplyCache({ ttlMs: 1000, now: () => now });
  assert.equal(cache.set("Who are you?", "I am Quasnooze, your local assistant.", { safety: "conversational" }), true);
  assert.equal(cache.get("who are you").score, 1);
  const fuzzy = cache.get("who are you please");
  assert.ok(fuzzy && fuzzy.score >= 0.9 && fuzzy.exact === false);
  assert.equal(cache.set("What time is it?", "It is noon.", { safety: "conversational" }), false, "volatile answers must never be cached");
  assert.equal(cache.set("Delete the old file", "Done.", { safety: "conversational" }), false);
  assert.equal(isCacheableVoiceQuery("what is the weather today"), false);
  now += 1001;
  assert.equal(cache.get("who are you"), null, "expired entries must miss");
});

test("short voice grammar validator and constrainer keep replies speakable", () => {
  const messy = [
    "| Name | Total |",
    "| --- | --- |",
    "| Invoice | 1500 INR |",
    "- first extra point that keeps going",
    "- second extra point that keeps going",
    "Third sentence here. Fourth sentence here.",
  ].join("\n");
  const validation = validateShortVoiceReply(messy);
  assert.equal(validation.ok, false);
  assert.ok(validation.issues.includes("markdown-table"));
  assert.ok(validation.issues.includes("bullet-list"));

  const shaped = constrainShortVoiceReply(messy);
  assert.equal(shaped.valid, true, `shaped reply should validate, got ${shaped.issues.join(",")}`);
  assert.equal(shaped.truncated, true);
  assert.ok(!shaped.text.includes("|"));
  assert.ok(validateShortVoiceReply(shaped.text).sentences <= 2);

  const detailed = validateShortVoiceReply("One. Two. Three.", { askedForDetail: true });
  assert.equal(detailed.ok, true);
  assert.equal(validateShortVoiceReply("short answer").ok, true);
});
