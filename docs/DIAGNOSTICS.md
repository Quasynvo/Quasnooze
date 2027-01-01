# Diagnostics: readiness states, the latency waterfall, and the baseline

Three questions a first-run user actually has — *"can this machine do a local turn right
now?"*, *"how slow is it, measured how?"* and *"where in the pipeline is the time going?"* —
now have structured answers. All are built on the diagnostics that already existed
(`src/doctor.js` probes, `src/telemetry.js` timing conventions); nothing here is a second,
competing diagnostics system.

```bash
npm run health                                    # checks + readiness + stage waterfall, human-readable
npm run health -- --json                          # one object: checks, readiness, model_info, latency
npm run health -- --no-network                    # configuration only → not-verified
npm run health -- --baseline                      # + synthetic content-free latency baseline
npm run health -- --baseline --samples 5 --warmup 1 --out baseline.json
npm run health -- --stages-out FILE               # write the rolling stage baseline (durations only)
npm run health -- --stages-check [FILE]           # exit 1 when any stage is >20% slower than it
```

Exit code stays the doctor's: **1 when any check fails** (when a baseline phase
records errors, and when `--stages-check` finds a regression or has no baseline
to compare against), so both forms can gate CI.

## Readiness

`runDoctor()` reports now carry a `readiness` object derived from the same checks by
`src/readiness.js` — derivation only, no new probes. There are two surfaces:
`surfaces.text` (can a local turn complete?) and `surfaces.voice` (can a spoken turn
complete?). The top-level `state` is the text surface's; voice is reported alongside it,
never averaged into it.

| State | Meaning | Typical next action |
|---|---|---|
| `ready` | The selected provider answered a real probe and the selected model is installed | Run a first turn |
| `ready-mock` | The mock brain is selected — plumbing only, **not** a verified local turn | Configure Ollama and re-run |
| `missing-model` | Backend answered, but the selected model is not installed | `ollama pull <model>` — diagnostics never downloads it for you |
| `unreachable-backend` | The selected provider did not answer (or is unconfigured) | `ollama serve`, or fix the endpoint/key in `.env` |
| `companion-unavailable` | *(voice)* No Windows resident companion in the observed process | `npm run desktop` on Windows 10/11 |
| `mic-muted` | *(voice)* Companion is running; the microphone is muted | Explicitly choose Talk locally / enable Hey Quasnooze — diagnostics never unmutes it |
| `not-verified` | Nothing was actually probed (`--no-network`, or no in-process companion observable) | Re-run with probes, or read `GET /api/desktop` inside the desktop process |
| `blocked` | The provider answered, but a runtime/data check failed | The failing check's hint (e.g. upgrade Node) |

Every surface always carries a non-empty `next_action` — including `ready`.

Two rules keep this honest:

- **A configured model name is not evidence.** With `--no-network` the state is
  `not-verified`, never `ready`.
- **A mock is not a measurement.** `ready-mock` is a distinct state and `ready: false`.

Companion state is only observable inside the desktop process, so the standalone CLI
reports voice as `not-verified` with that explanation. An in-process caller passes its
snapshot explicitly: `runDoctor({ companion: desktop.snapshot() })`. Readiness reads
only `available`, `mic` and a whitelisted `phase` from that snapshot — speech text and
recent commands in the snapshot are never copied into diagnostics output (there is a
canary test for exactly this).

## The latency waterfall

Every `npm run health` run prints the per-stage waterfall of the **last 50 turns**
(`STAGE_WINDOW` in `src/telemetry.js`), read from `data/telemetry.ndjson`. Durations and
stage names only — the recorder never carries a transcript, audio or a file path, and a
write failure degrades to a missing stage, never a failed turn:

```
  latency waterfall  last 50 turns (48 with marks)
      captureEndMs   n=48  p50 1400  p95 1650  no target
      endpointMs     n=48  p50 180   p95 240   target 300 ms — 3/48 over
      transcriptMs   n=48  p50 240   p95 310   target 300 ms
      firstTokenMs   n=48  p50 712   p95 980   target 700 ms — 12/48 over
      firstAudioMs   n=37  p50 980   p95 1210  target 1200 ms
      slowest: firstTokenMs — p50 712 ms over 48 turns
```

How to read it:

- **Rows run in pipeline order** — speech ends, the endpoint decides, the transcript
  settles, the first token arrives, audio starts. The slowest row by p50 is named at the
  bottom, with its sample count, so the waterfall says where to look.
- **The sample count travels with every number.** A p95 over four turns is four turns;
  a stage with `n=` far below the window's turn count is measured on fewer turns than
  the others, and its row says so.
- **A missing stage is different from a fast stage.** `null` (the row absent or `n=0`)
  means the mark never happened — the surface did not report it, so nothing was
  measured. `0` means it was measured and was instant. A missing mark is never
  converted to a zero, and never averaged in as one; only turns that carry the mark
  enter its percentiles.
- **The window rolls.** Only the last 50 turns count, so a fix yesterday is visible
  today instead of being averaged with last week.

### Gating on the waterfall

```bash
npm run health -- --stages-out data/stages-baseline.json   # write this machine's baseline
npm run health -- --stages-check                            # compare against it; exit 1 on regression
npm run health -- --stages-check path/to/stages-baseline.json
```

The check is deliberately boring: a stage fails when its **p50 is more than 20% above
the baseline's** — exactly 20% passes, because the issue is regressions, not
boundary-ness. Both sides need **50 samples** for that stage; fewer is printed as
`skipped` and never guessed, because a p50 over four turns is four turns. No baseline
file exits 1 with the command that writes one; a thin sample exits 0. The artifact
(`kind: "quasnooze-stage-baseline"`) holds p50, p95 and the sample count per stage and
nothing else — no targets (those live in code), no raw turn values, no text.

### Turning the waterfall off

`QUASNOOZE_TELEMETRY_STAGES=off` (also `0`/`false`; the legacy `PINCH_` spelling
still works) stops recording stages. Records then
match the pre-stage format **exactly** — no `stages` key at all, not a null object —
because a disabled feature that leaves its shadow in the log is a feature nobody can
turn off. Everything else about telemetry is unchanged.

### Speculative prefill (issue #179)

When a partial transcript has been stable for 400 ms above confidence 0.88, the
browser starts a **provisional, text-only** provider call (`tools: []`, no history
write, no streamed deltas, no cloud fallback) and keeps only an opaque id. If the
final transcript lands within normalised edit distance 0.15 of the partial, the
provisional answer is adopted; otherwise it is discarded unseen and the turn runs
normally. Action turns are never speculated on — the agent refuses them before the
model is called, because a side effect is not a speculation. A per-minute cap
(60 starts) stops a talkative user from spinning the local model continuously, and
`PINCH_SPECULATIVE_PREFETCH=off` disables the feature outright, returning exactly
the timings above.

What it did is in the same health report, under `latency.speculative` (and as one
line under the waterfall when it has run): `speculativeStarted`, `speculativeAdopted`,
`speculativeDiscarded`, `speculativeCapped`, with adoption and discard rates over
them. Rates are `null` until something has started — unmeasured, never a fake 0%.
The discard rate is the honest cost: wasted provisional calls per started call.

The performance contract (issue #179) is checked by a fixed-corpus evaluator:

```bash
npm run speculative:eval            # markdown report; exit 1 on a contract miss
npm run speculative:eval -- --self-check   # prove the checker catches leaked guesses
```

Against a synthetic provider it must hold: TTFT p50 at least 30% faster with
speculation on, adoption at least 60% of started calls, wrong-answer rate up by no
more than 1 percentage point, zero discarded guesses leaked. The evaluator drives
the production stability/confidence/edit-distance policy with a modelled provider
latency, so it measures how much of that latency the stable-partial lead hides;
it is not a model measurement. The recorded real-machine baseline it aims at is
the waterfall's `firstTokenMs` row above: **p50 712 ms, n=48, target 700 ms**
(12 of 48 over target). Re-measuring that row with a real local model on real
hardware remains the owner's step; the corpus contract is what CI can hold.

## The latency baseline

`--baseline` times **fixed synthetic scenarios** and produces a versioned artifact
(`kind: "quasnooze-latency-baseline"`, `schema_version: 1`) designed to be diffed
against a later run on purpose, not read once and believed.

| Phase | What is timed | What it isolates |
|---|---|---|
| `deterministic_handler` | Risk classification of a fixed read-only command (`classifyCommand`). Nothing is executed | Orchestration floor — no model involved |
| `first_text` | Fixed synthetic prompt → first streamed delta | Inference start (incl. cold load) |
| `full_answer` | Fixed synthetic prompt → complete reply | Total synthetic turn time |
| `audio` | A caller-supplied probe, only with explicit consent | Speech path — **not measured by the CLI**, which opens no microphone |

Each measured phase records: individual `samples_ms`, `n`, `errors`, `error_codes`
(stable codes from `src/failure.js`, never error text), nearest-rank `p50_ms`/`p95_ms`,
`min_ms`/`max_ms`, `cold_ms` (first successful sample) and a `warm` summary of the rest.
`--warmup N` runs unrecorded warm-ups first and labels the run warm instead.

The artifact also records the comparison context, picked field-by-field:

- OS platform/release/arch, CPU model + core count, total memory, Node version,
  process peak RSS (`peak_rss_mb`, this process only);
- provider and model, plus — for Ollama, when `/api/tags` reports them — model
  **digest**, quantization, parameter size and family (also on the doctor report as
  `model_info`). Two runs on one model *name* with different digests are different runs;
- settings this run actually used (`num_ctx`, `num_predict`, synthetic max tokens).
  Anything not set or not measurable dependency-free (temperature, GPU, driver) is an
  explicit `null` — never an invented value;
- `evidence_kind`: `local-model`, `cloud-model` or `mock`, and `providers_observed`
  (which provider actually answered — visible if an opt-in fallback engaged).

Model phases run **only when readiness verified the configured provider**
(`ready`/`ready-mock`). Otherwise they are recorded as not measured with the readiness
state as the reason code. The baseline downloads nothing, starts no backend, tries no
other provider on its own, and weakens no approval: it makes the same `brain.chat` call
a turn would make, with a fixed harmless prompt.

### Content-free is enforced, not promised

- The synthetic prompt is a code constant; it is sent, never written to the artifact.
- Model output is timed via deltas and discarded — no text, no preview.
- Failures are stable codes; provider error messages (which can echo keys/URLs) are dropped.
- The environment is assembled field-by-field; the config object (which holds every
  channel token) is never spread or serialized.
- Before returning, `assertContentFree()` scans the serialized artifact for the
  configured secret values and rejects content-shaped keys (`prompt`, `response`,
  `clipboard`, `token`, …) at any depth. On violation it throws and nothing is emitted.
- `--out FILE` writes with mode `0600`.

Tests: `test/readiness.test.js` (every state, next actions, companion canary, doctor
integration) and `test/baseline.test.js` (deterministic percentiles with a manual clock,
cold/warm, consent gates, secret canaries in replies, errors and config).

## The consented Windows first successful local turn

A first successful **real** local turn on Windows hardware is a manual acceptance check.
It is documented separately from everything above because none of the automated results
— mock baselines included — are evidence for it.

> **Status for the change that introduced this document: NOT RUN.**
> It was developed and tested on Linux (Node 22) with injected provider/companion
> fixtures. No Windows machine, physical microphone or local model was used, and no
> hardware numbers are claimed anywhere in it. The procedure below is the record a
> consenting hardware tester fills in; until then it stays blank.

### Procedure (tester, on their own Windows 10/11 machine)

1. Consent first: the tester agrees to run the desktop host and to unmute the
   microphone manually for step 6 only. Nothing in the tooling unmutes it.
2. `git clone … && npm run setup && npm run doctor` — configure Ollama and an installed
   model. Pull a model only as an explicit tester action (`ollama pull …`).
3. `npm run health -- --json` — require `readiness.surfaces.text.state == "ready"`
   (not `ready-mock`), and note `model_info.digest`.
4. `npm run health -- --baseline --out baseline-<date>.json` — require
   `evidence_kind == "local-model"` and zero phase errors.
5. `npm run desktop` — in that process, `GET /api/desktop` shows the companion;
   readiness voice should read `mic-muted` (the designed start state).
6. Tester explicitly unmutes (Talk locally), says one short command, confirms a local
   reply, then mutes again. Record success/failure and the companion phases observed —
   **not** the spoken or replied text.
7. Fill in the record below and attach the baseline artifact. Timings come only from
   the artifact; nothing is estimated by hand.

### Record (copy, fill in, attach the artifact)

```text
Date / tester (handle):
Commit under test:
Windows version / CPU / RAM / GPU (as reported by the tester):
Node version (`node --version`):
Ollama version / model name / model_info.digest from health JSON:
Speech pack present (docs/DESKTOP.md prerequisites): yes / no
Readiness before desktop  — text: ______   voice: ______
Readiness in desktop      — voice before unmute: ______  after: ______
Baseline artifact filename + evidence_kind (must be local-model):
  deterministic_handler p50/p95: ______ / ______
  first_text cold / warm p50:    ______ / ______
  full_answer p50/p95:           ______ / ______
  phase errors (codes only):     ______
First spoken turn completed locally: yes / no
Mic returned to muted afterwards:    yes / no
Anything surprising (no transcript, no prompt/response text):
```

### First-answer timings (from `npm run first-answer`, #356)

The guided local path prints three separate numbers — publish them separately,
never averaged together, always with the device line it prints:

```text
Device (printed by the tool):             <platform/arch · CPU · RAM · node>
Model / provider:                         ollama · <model>
Download duration (cold, consented pull): <ms or "already installed (cached)">
First response after download (cold):     <ms or n/a>
First response on a cached model:         <ms or n/a>
Attempts / verified-ready completions:    <n> / <n>
```

Cold means the model was downloaded in that run; cached means it was already
installed. A run ending `backend-missing`, `download-declined`, `pull-failed`,
`completion-failed` or `timeout` counts as an attempt without a completion —
that is what makes a completion rate honest. Fields with no observation stay
blank.

If any field cannot be filled from an actual observation, it stays blank and the run
does not count as the accepted first turn.

## Limits

- Percentiles over a handful of synthetic samples describe **this machine, this model
  digest, this run** — they are a regression baseline, not a performance claim and not
  a hardware tier.
- `audio` has no CLI measurement path by design. A future Windows harness that owns
  microphone consent can pass `runBaseline({ consentAudio: true, audioProbe })`.
- Readiness proves a probe answered at check time. It cannot prove the next real turn
  will succeed; typed turn failures (`docs/ROUTING.md`) remain the source of truth then.
