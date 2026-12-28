# Fast path — the measurement behind `mind-01`

`mind-01-intent-fast-path` said: matched intents answer in under 400 ms at p50,
routing accuracy is at least 95% on a labelled set, and ambiguity falls through
100% of the time. This is the run that decided whether it shipped.

Reproduce it:

```bash
node scripts/fast-path-eval.js          # table
node scripts/fast-path-eval.js --json   # machine-readable
```

The corpus is [`test-fixtures/fast-path-corpus.json`](../test-fixtures/fast-path-corpus.json).

---

## 1. What it replaces

Every turn used to start with a prefill. On fixed local hardware that is the
dominant cost of a short request — the model has to read the system prompt, the
last ~24 messages and the tool schemas before it can emit the word "yes". The
project's own budget in [VOICE-CONTROL-ROADMAP.md](VOICE-CONTROL-ROADMAP.md) puts
time-to-first-token at ≤ 700 ms p50 for a local 7B; a hosted model is not faster
in wall clock once the network is honest.

A deterministic turn does not read anything. It matches one of a closed set of
sentence shapes, calls the same tool the model would have called, and returns the
tool's own output.

---

## 2. Measured on this machine (2026-11-05)

| Measurement | Value | Notes |
|---|---|---|
| Matcher decision (in-process) | **p50 5 µs**, p95 10 µs | 59 utterances × 200 repeats, `test/fast-path.test.js` |
| Whole fast turn, end to end | **p50 4.3 ms, p95 7.9 ms** (n = 50) | includes the tool run, the honesty guard, the session write and telemetry |
| Model turn it replaces | ≥ 700 ms p50 budget | `voice-01`'s time-to-first-token ceiling, not a measurement of this machine |

The interesting number is the second row: the matcher is 0.1% of the turn. What
remains is the work every turn does anyway — persist the message, audit the
reply, record the telemetry. That is the point: skipping the model should not
require skipping the safety.

These are single-machine numbers from the test harness with no model installed.
They bound the fast path, not the model path; the README may quote them only
alongside the sentence above.

---

## 3. Routing, on 59 labelled utterances

| | count | result |
|---|---|---|
| deterministic phrasings | 31 | **31 matched** (100%) |
| neighbouring phrasings that must not match | 28 | **0 wrong routes** |

By intent: `time_now` 8/8, `calculator` 7/7, `remember` 5/5, `add_task` 5/5,
`remind` 6/6.

The 28 negatives are the interesting half. They are the sentences that *look*
like a match and would be wrong to act on:

- **A request that is really a different kind of thing.** "remember to buy milk" is
  a to-do or a reminder; filing it as a durable fact is a guess about the user.
- **An incomplete request.** "add a task" and "remind me to call mom" have no
  title and no time. The model can ask; a regex cannot.
- **A compound request.** "add a task to buy milk and then remind me at 5pm" is a
  plan in one sentence, and half-executing it is the worst available outcome.
- **A neighbouring capability.** "what time is it in Tokyo", "convert 5 km to
  miles", "calculate the odds of rain" — arithmetic-shaped, not arithmetic.
- **A reference to something else.** "make a note of this" points at the previous
  turn.

---

## 4. Safety rules the corpus cannot encode

The corpus is evidence about routing; these are the rules that make a wrong
route survivable, and they are enforced in code and tests rather than measured:

1. **A closed allowlist.** `FAST_TOOLS` has five entries. A built-in fast turn
   cannot reach a tool that writes files, runs a shell or touches the OS, and it
   cannot reach anything marked dangerous, so its approval gate is never
   bypassed. Owner-configured voice macros are a separate deterministic route:
   they may name dangerous actions, but expansion re-enters the ordinary agent
   gate for every step. Only non-dangerous and explicitly reversible steps may
   inherit `preapproved:true`; destructive and fresh-consent steps still ask.
   Macro routing is exact-phrase-only and does not use this matcher's corpus or
   fuzzy matching.
2. **A failed fast call is not an answer.** If the tool returns `ok:false` — an
   unparseable time, a missing argument — the turn falls through to the model
   unchanged, because "I could not understand" written by a regex is worse than a
   question asked by a model.
3. **Unattended runs never take it.** A scheduled run has nobody to correct a
   wrong guess.
4. **Attachments disable it.** A message carrying a document is a request about
   the document.
5. **The reply is the tool's output.** Nothing is paraphrased, so nothing can be
   invented. The one exception is the clock, whose raw output carries an ISO line
   that is diagnostics rather than an answer.
6. **It is switchable.** `QUASNOOZE_FAST_PATH=off` restores the previous
   behaviour exactly, and a test asserts the model path is otherwise untouched.

---

## 5. Bugs this exercise found

- `parseClock("13pm")` and `parseClock("99pm")` used to succeed, because
  `setHours()` rolls 99 into four days later. A request for "99pm" quietly became
  a reminder at 03:00 on an unrelated day. Both are now refused, with
  `test/timeparse.test.js` pinning the boundary cases (`12am`, `12pm`, `1pm`).

That one was worth the corpus on its own. The failure mode — a reminder the user
never asked for, at a time they never said — is exactly the class of error a
deterministic path is supposed to eliminate, and it was sitting in the tool the
fast path calls.

---

## 6. Synthetic near-miss holdout (`#345`) & latency/interruption traces (`#344`)

> **Provenance notice:** [`test-fixtures/fast-path-holdout-v1.json`](../test-fixtures/fast-path-holdout-v1.json)
> (SHA-256 `98932bd2d67405d5957f40866a1d04bddde5ea35374a5975d309aa1599ad6727`) is a
> **synthetic engineering near-miss set** — it is **not** volunteered human phrasing
> and must not be reported as an independent user benchmark. Physical microphone
> and speaker latency remain tracked separately in `#340`.

Reproduce:

```bash
node scripts/evaluate-fast-path-holdout.js --check --expect-sha256 98932bd2d67405d5957f40866a1d04bddde5ea35374a5975d309aa1599ad6727
node scripts/evaluate-fast-path-latency.js --check
```

**Findings on 2026-12-28 (Linux x64, Node `v22.22.3`, 2 CPUs):**

- **Before adding self-correction & hedge disqualifiers to `src/fast-path.js`:**
  `2/15` false actions (`h-m5` self-retraction routed to `remember`; `h-k5` hedged task routed to `add_task`), `0/10` wrong intents, `1/10` fallback (`"tell me the current time"`).
- **After adding general self-correction & hedge guards in `disqualify()` (`src/fast-path.js`):**
  `0/15` false actions, `0/10` wrong intents, `1/10` fallback (kept honestly as fallback rather than tuning regexes to chase synthetic recall).
  Per-intent: `time_now` `1/1` precision / `1/2` recall (`1` fallback, `0` false actions); `calculator` `2/2` / `2/2`; `remember` `2/2` / `2/2`; `add_task` `2/2` / `2/2`; `remind` `2/2` / `2/2`.
- **Deterministic in-process latency trace (`hardwareEvidence: false`, NO mic/speaker/LLM):**
  - Cold (`n = 5`): `p50 = 0.011 ms`, `p95 = 0.6971 ms`
  - Warm (`n = 50`): `p50 = 0.0044 ms`, `p95 = 0.0251 ms` (`< 400 ms` target: **PASS** for deterministic in-process path only)
  - Interruption safety traces: **4/4 passed** (partial transcripts trigger zero side effects & corrections supersede; stop playback ≠ cancel action; pre-write interrupt = 0 writes; post-write interrupt = 1 write / idempotent).


## 6. What would make this report wrong

- **The corpus is mine.** 59 utterances I wrote, labelled by me, evaluating a
  matcher I read while writing them. It proves the rules fire as specified; it
  does not estimate how often a stranger phrases "what time is it" differently.
  The next step is real transcripts, collected after the local STT path (`ear-01`)
  starts producing them, and re-labelled by someone who did not write the matcher.
- **Coverage is not usefulness.** 100% of a set chosen because it matches is
  circular. The useful number is how many real turns this captures; `voice-01`'s
   telemetry will answer it with `mode: "fast"` counts once there are real users.
   Voice macros report separately as `mode: "macro"` with an `inferenceSkipped`
   boolean, so the two kinds of model avoidance are not conflated.
- **Latency is not the same as felt latency.** A 4 ms answer still waits for the
  microphone to stop listening and for the browser to paint. The end-to-end voice
  budget is `voice-01`'s, not this document's.

## 7. Indic fast path (Tamil/Hindi, 2026-12-28)

`src/indic-fast-path.js` routes the same closed allowlist for Tamil/Hindi
turns — native script and Tanglish/Hinglish — wired into the same matcher.
This expansion added weekday reminders ("velli kaalai 9 mani ku … remind
pannu", "அடுத்த திங்கள் … நினைவூட்டு", "agle somvaar … remind karo"),
spoken-word arithmetic ("rendu plus rendu evlo", "do guna teen kitna hota
hai"; whole-expression parses only), and broader clock/list/task shapes.
Reminder times canonicalise to English phrases the verified `remind` tool
already parses, so no new time semantics exist. Hedged (`shayad`,
`oru vela`) and negated (`… remind pannu venam`) phrasings are disqualified
and fall through, like their English neighbours.

Reproduce it:

```bash
node scripts/evaluate-indic-fast-path.js   # or: npm run evaluate:indic
```

Measured on this machine (2026-12-28), corpus
[`test-fixtures/indic-fast-path-corpus.json`](../test-fixtures/indic-fast-path-corpus.json)
— 64 labelled utterances (50 positives, 14 negatives):

| | count | result |
|---|---|---|
| deterministic phrasings | 50 | **50 matched** (100%, exact args) |
| neighbouring phrasings that must not match | 14 | **0 wrong routes** |
| matcher decision (in-process) | **p50 ≈ 0.13 ms** | single run, this machine |

By intent: `time_now` 15/15, `calculator` 9/9, `add_task` 5/5, `remind`
11/11, `list_tasks` 7/7, `list_reminders` 3/3. By intended locale:
Tamil 30/30, Hindi 20/20.

The §6 caveats apply unchanged, and the fixture's `about` field says so:
this corpus is author-written, not collected transcripts. It proves the
rules fire as specified on the phrasings included; it does not estimate
how often a stranger phrases "what time is it" differently in Tanglish.
Real, consented transcripts re-labelled by someone who did not write the
matcher remain the next step.

The intake tooling for that next step now exists (`src/indic-corpus.js`,
`scripts/indic-corpus.js`, `npm run indic:corpus`): a user exports their own
utterances as JSONL with explicit `"consent": true` per record, imports them
locally into `test-fixtures/indic-transcripts-v1.json`, and runs `report` to
see which real phrasings route and which fall through (the expansion
candidates). Records without consent are refused, romanised text without a
locale is refused rather than guessed, over-length records are refused, and
credential-shaped text (long digit runs, password/PIN wording) is skipped
unless the importer explicitly opts in. Nothing is uploaded by the tool;
reviewing the fixture before committing it is part of the workflow. The
fixture ships empty — it fills only from genuine, consented usage.
