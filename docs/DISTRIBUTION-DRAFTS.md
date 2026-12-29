# Distribution drafts — Quasnooze Developer Series (Phase 12, prepared)

Drafts for review. Nothing here is published automatically; adapt per
platform rules before posting. Each leads with the engineering problem,
not the product.

**Publication status: NOT published yet.** Publishing needs a GitHub
token with the `gist` scope — the token used in the automation sandbox
returns `403 Resource not accessible by integration` on `POST /gists`
(verified 2026-12-25), exactly as it does for third-party forks. The
10 runnable bundles (`01-agent-verification` … `10-agent-evaluation`)
live with the maintainer's backup of the pre-reset tree; restore them
with `git checkout <commit-with-gist-bundles> -- gist-bundles` (or copy
from the backup), then run [`scripts/publish-gists.sh`](../scripts/publish-gists.sh)
with a gist-scoped `gh` login. It prints every created URL and appends
them to `docs/gist-urls.md` (created on first run) — paste each URL
back into the matching section below before announcing anywhere.
Until a URL exists here, do not link a gist anywhere.

---

## 01 — Stop AI agents from claiming success when a task failed

**LinkedIn-style post:**
Your agent's tool said "success." The file doesn't exist.
I built a tiny, dependency-free example of independent read-back verification: run the operation, then check the resulting state through a different path, and label it Verified / Contradicted / Unverified. Includes the dishonest-tool simulations (dropped write, corrupted content, truncation) and tests for all of them. The fix for confident agent failures isn't a bigger model — it's a check the tool can't fake.

**Community intro:** New teardown: why "the function returned OK" proves nothing about agent actions, with a runnable Node.js verification engine (receipts included).

**DEV outline:** 1) The fake-success failure mode 2) Claim vs evidence 3) The three verdicts 4) Receipt anatomy 5) Where read-back can't exist (honest Unverified) 6) Try the faults yourself.

**Discussion question:** Where does your agent stack verify tool effects independently — and where does it still trust return values?

**Social one-liner:** "A tool's return value is a claim, not proof." Runnable read-back verification for AI agents, with the lying-tool scenarios included. #AI #NodeJS

---

## 02 — Local AI assistant with Node.js and Ollama

**LinkedIn-style post:**
No API key, no cloud bill, no data leaving your machine: a small Node.js client for a local Ollama model with model discovery, streaming, cancellation, and typed offline errors. Two design rules I stole from production: refuse non-local endpoints unless explicitly allowed, and never silently fall back to a mock or cloud when the local server is down. Tests run entirely on a mock transport; live mode is one flag away.

**Community intro:** A local-first chat client in plain Node.js — streaming NDJSON parser, AbortController plumbing, and loud failures instead of silent fallbacks.

**DEV outline:** 1) Why local-first changes the client design 2) /api/tags discovery 3) Streaming with split-chunk buffering 4) Cancellation + timeouts 5) The no-silent-fallback rule 6) Mock vs live, honestly labelled.

**Discussion question:** Should local AI clients refuse non-loopback endpoints by default, or is that paternalistic?

**Social one-liner:** Chat with a local LLM from Node.js — discovery, streaming, cancellation, and errors that actually tell you what's wrong. No cloud key required.

---

## 03 — Reduce token usage with dynamic tool selection

**LinkedIn-style post:**
Every tool schema you hand an LLM costs tokens on every turn. This example selects tools deterministically: permission-filter first, rank by keyword evidence, always keep the required set, fit an estimated-token budget — then benchmarks all-tools vs static groups vs dynamic on identical fixtures (with required-tool recall, so the savings can't hide breakage). Token figures are labelled estimates; latency is measured live. Reproduce it yourself before believing it.

**Community intro:** Deterministic tool selection with budgets and a reproducible benchmark — ~6× fewer estimated tokens than all-tools on the fixtures, at equal required-tool recall.

**DEV outline:** 1) The per-turn schema tax 2) Permission before relevance 3) Ranking + required-set guarantees 4) Stable serialization for caching 5) Benchmarking honestly (estimates vs measurements) 6) When keywords aren't enough.

**Discussion question:** How are you measuring tool-selection savings — estimated tokens, real tokenizer counts, or vibes?

**Social one-liner:** Stop paying for 16 tool schemas when the request needs 2. Deterministic selection + budgets + a benchmark you can rerun. #LLM #AIagents

---

## 04 — Real-time AI voice waveform with JavaScript

**LinkedIn-style post:**
A waveform should tell the truth about what your assistant is doing. This example separates the visual into a pure, unit-tested core (an 8-state machine with legal transitions only, perceptually-shaped audio levels, a deterministic demo signal) and a thin Canvas page on top. The microphone starts only on an explicit click, demo mode is labelled DEMO everywhere, and rendering pauses for hidden tabs and reduced-motion users. Honest caveat printed in the README: the authoring sandbox had no browser, so pixel rendering needs your first look — the logic is what's tested here.

**Community intro:** Canvas + Web Audio voice visualizer with a tested state-machine core, consent-first mic, and a synthetic demo mode that never pretends to be live.

**DEV outline:** 1) Waveforms that lie (random bars, stuck states) 2) State machine first 3) RMS → display level shaping 4) Deterministic demo signals 5) Consent, reduced motion, hidden tabs 6) Rendering as a thin shell.

**Discussion question:** What does your assistant's UI communicate when it can't decide between "listening" and "thinking"?

**Social one-liner:** A voice waveform built on an explicit state machine — tested core, Canvas shell, mic only on click. #JavaScript #WebAudio

---

## 05 — Wake-word desktop assistant for Windows (C#)

**LinkedIn-style post:**
A wake phrase is not authentication — anyone in earshot can say "hey assistant." So what should recognition be allowed to cause? This .NET 8 sample builds the boundary first: a bounded exact-match command registry (unregistered requests refused), negation blocked before dispatch ("do not open calculator" never matches), a confirmation gate for destructive-adjacent actions, and file effects confined to one folder with traversal rejected loudly. No shell, no generic runner. Honest status in the README: authored without a Windows/.NET sandbox, so the first `dotnet run -- --selftest` on a real machine is part of the exercise.

**Community intro:** Wake-word assistant skeleton in plain C#: spotter interface, bounded registry, negation + confirmation gates, confined file ops, and a dependency-free self-test.

**DEV outline:** 1) Wake ≠ auth 2) The spotter boundary 3) Exact-match registry design 4) Negation-first dispatch 5) Confirmation + path confinement 6) Plugging in a real keyword spotter later.

**Discussion question:** What actions would you refuse to put behind a wake word, no matter how good the spotter is?

**Social one-liner:** "Hey assistant" shouldn't be a security boundary. A bounded command registry for wake-word apps, in C#. #CSharp #Windows #AI

---

## 06 — Private local document search with evidence-based answers

**LinkedIn-style post:**
What if document search could only answer with quotes? This local engine indexes your .md/.txt files, answers with line-cited passages, hashes every file so stale citations get flagged, and abstains when nothing matches. My favourite test: two bundled documents disagree on the refund window (14 vs 30 days) — the engine shows both instead of letting a model silently pick one.

**Community intro:** Local TF-IDF search that quotes its sources (file:line), detects stale evidence by hash, and says "not in the documents" when it should.

**DEV outline:** 1) Privacy + fabrication = the two failure modes 2) Extractive answers only 3) Citations + hash freshness 4) Conflicts as a feature 5) Honest abstention 6) Extending with local embeddings later.

**Discussion question:** When two of your documents conflict, should an assistant surface both, or resolve silently?

**Social one-liner:** Search your documents locally; get quoted, cited passages — or an honest "not in there." No cloud, no invented answers.

---

## 07 — Safe undo, retry and recovery for AI agent workflows

**LinkedIn-style post:**
Step 1 wrote the file. Step 2 hit a network blip. Step 3 never ran. Now what? This little journal-backed engine records before-state + after-hash for every operation, so workflows can retry only the failed step, undo safely (refusing if the user edited the file since), and recover after a restart from the journal alone. Idempotency keys included — because retries without dedupe are how you get charged twice.

**Community intro:** A miniature recovery engine for agent workflows: operation journal, hash-guarded undo, targeted retry, restart recovery. 7 tests, temp dirs only.

**DEV outline:** 1) Half-finished workflows 2) Journal anatomy 3) Hash-guarded undo (and why refusal is safety) 4) Surgical retry 5) Idempotency 6) Restart recovery.

**Discussion question:** Does your workflow engine journal enough to answer "what exactly happened?" after a crash?

**Social one-liner:** Agent workflows fail halfway. Journal every step, retry only the failure, undo only what's safe. Runnable example inside.

---

## 08 — Low-RAM adaptive model budgets for local AI

**LinkedIn-style post:**
Your shiny local-model demo was tuned on a 32 GB workstation. Your user's laptop has 8. This example detects available RAM/cores and adapts honestly: smaller context windows, capped output tokens, history fitting that preserves instructions and the newest turns, and graceful degradation under memory pressure — with every tier labelled SIMULATED heuristic vs measured on the author's machine. No speedup is claimed anywhere, because none was measured. The demo literally ran the detector on a constrained 4 GB sandbox VM to show the lowest-tier path.

**Community intro:** Hardware-aware budgets for local LLMs: memory tiers, num_ctx management, history fitting, and pressure degradation — with simulated and measured numbers kept strictly separate.

**DEV outline:** 1) The workstation fallacy 2) Tier detection (injectable OS for tests) 3) Context budgets 4) fitHistory rules 5) Pressure adjusts, never silent failures 6) Labelling heuristics honestly.

**Discussion question:** When a local model must degrade, which knob should turn first: context, output length, or concurrency?

**Social one-liner:** Local AI that respects an 8 GB laptop: adaptive context/output budgets from hardware detection — simulated tiers labelled, no fake speedups.

---

## 09 — Multilingual voice commands with corrections and negation

**LinkedIn-style post:**
"Set a timer for fifteen minutes." — "No, I meant fifty." — "Fifty, not fifteen." People correct themselves constantly; parsers that execute the first number get it wrong. This example is a tiny clarification state machine: cancellation always wins, negated commands are blocked, corrections preserve the unit unless restated, and bare fragments ask instead of guessing. English is fully tested; Hindi/Tamil packs are structural examples flagged as needing native-speaker review — because pretending otherwise would be dishonest.

**Community intro:** Corrections, negations, and cancellations in voice commands — a deterministic parser with a clarification state machine, plus honest limits on unreviewed locale packs.

**DEV outline:** 1) People think out loud 2) The six decisions (execute/replace/cancel/new/blocked/clarify) 3) Cancellation precedence 4) Unit preservation 5) Locale packs as data 6) Transcript tests ≠ microphone benchmarks.

**Discussion question:** When a user corrects a value mid-command, should the unit carry over or reset? Show your reasoning.

**Social one-liner:** "No, I meant fifty" — parsers, take notes. Corrections, negation, and cancellation precedence for voice commands, tested.

---

## 10 — Reproducible evaluation framework for AI agents

**LinkedIn-style post:**
"Is your agent actually good?" is usually answered with three cherry-picked prompts and a vibe. This mini-harness does it properly: versioned fixtures with expectations stated before execution, per-metric rates that always carry their n, synthetic results structurally separated from live ones (live cases report PENDING, never blended), and — the metric most evals miss — false-completion detection: the agent claims "verified" over work the fixture knows was contradicted. Deliberately no composite score; a single blended number hides exactly the failures that matter.

**Community intro:** A ~150-line agent evaluation harness: fixtures, false-completion flags, JSON + Markdown reports, and regression comparison between runs. The demo agent is intentionally flawed so you can watch the harness catch it.

**DEV outline:** 1) Anecdotes vs measurement 2) Fixtures with upfront expectations 3) The false-completion metric 4) Synthetic/live separation 5) No composite scores 6) CI regression gates with compareRuns.

**Discussion question:** What's the most dangerous number in your eval report — and does your harness even measure it? (For agents: false completions.)

**Social one-liner:** Stop grading agents by vibe. Reproducible fixtures, false-completion detection, and reports with n attached — no composite score to hide behind.
