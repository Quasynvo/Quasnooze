# Lowest-token mode — implementation map

Quasnooze's efficiency blueprint: spend model tokens only when a cheaper,
proven route cannot answer. Each phase below names the module that owns it and
the safety rule that keeps the shortcut honest. Coverage lives in
`test/lowest-token-mode.test.js`.

## 1. Zero-token front door + compiled skill replay

- `src/fast-path.js` matches a closed set of one-clause shapes (time, tasks,
  reminders, arithmetic, memory) and runs the existing tool through the normal
  permission path — a miss falls through to the model untouched.
- `src/skills/replay.js` replays owner-approved compiled skills byte-for-byte
  with zero model calls, re-checking current policy, drift and verification on
  every replay.
- `src/cascade.js` gates both: deterministic/specialised routes are only spent
  when speech confidence is high enough to act on without a model.

## 2. Confidence-gated speculative cascade

`planTurnCascade` (pure) routes a turn to fast-path → skill replay → semantic
cache → clarify → local model → escalate, using speech confidence, attachment
presence, unattended mode and danger signals. `runCascade` executes stage
callbacks in order and stops at the first accepted result; a throwing stage is
recorded as a refusal and fails closed into the next stage. The agent loop
uses the plan to gate the fast path: low-confidence speech never executes a
deterministic action.

## 3. Dynamic top-K tool-schema pruning

`selectToolsForTurn` (`src/tool-router.js`) still decides which groups are
reachable at all (fail-closed, read-only enforcement unchanged).
`rankToolNamesForTurn` then ranks reachable tools — executed-this-turn tools
pinned first, then touched groups, core tools and extensions — and
`pruneToolSchemas` drops lowest-ranked schemas when the rendered set exceeds
the turn's token budget. Must-keep tools survive even on overflow, and the
overflow is reported rather than hidden. The agent loop applies a 1450-token
cap after the existing description compaction in `toolSchemas`.

## 4. Exact KV-cache prefix stability

- Tool schemas are emitted in canonical name order (`sortToolsForStablePrefix`
  in `src/prompt-cache.js`, applied in both brain providers and in the prune
  output), so a given selected set is byte-identical turn after turn.
- The agent system prompt puts stable policy (identity, honesty rules, work
  contract, receipt contract) before volatile material (saved facts, profile,
  wall-clock context). `promptPrefixFingerprint` hashes only the stable prefix
  plus the ordered tool schemas, so time passing or a new memory does not churn
  the cache key.

## 5. Structured state compression / typed receipts

`compressReceipts` (`src/agent/receipts.js`) folds a turn's receipts into a
typed summary: exact totals, per-tool status counts, bounded failure items.
`summarizeTurn` carries it as `compressed`, and the agent result exposes it as
`receiptSummaryCompressed`. It reads receipts only — it cannot approve, run or
invent a number.

## 6. Extractive-first RAG + delta comparisons

- `extractExtractiveEvidence` (`src/retrieval-delta.js`) selects whole cited
  sentences for the question from already-retrieved passages; the document
  library's `ask` answers from those units and still validates citations.
- `diffLinesDelta` computes an order-preserving LCS line diff with line
  numbers and bounded context hunks. `compare` keeps its `added`/`removed`
  string API and adds a `delta` summary (counts + hunks).

## 7. Semantic cache + grammar-guided short voice replies

`src/voice-semantic-cache.js` provides a bounded, TTL-expiring reply cache for
short voice queries. It is fail-closed: volatile questions (time, weather,
news, prices…) and mutating/action language are never cacheable, and only
conversational/read-only safety tags can store an entry. The same module
validates/constrains spoken replies to the grammar shape also embedded in
`src/prompt.js` (`SHORT_VOICE_REPLY_RULE`): at most two short sentences, plain
speakable words, no tables/code fences/bullets/long spoken URLs. Constraining
truncates or strips markup deterministically; it never invents words.

## What this does not claim

Physical Windows microphone/Bluetooth/sleep-resume trials and signed release
assets remain external validation steps. Nothing here changes tool approval,
risk tiers, or the rule that a plan/receipt/cache entry authorises nothing.
