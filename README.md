<p align="center">
  <a href="https://quasynvo.github.io/Quasnooze/demo/"><img src="assets/quasnooze-showcase.gif" width="100%" alt="Quasnooze Fluid Motion Voice Engine: luminous interference ribbons transition through idle, listening, processing, speaking and interrupted states. Silent scripted preview." /></a>
</p>

<h1 align="center">Quasnooze</h1>

<p align="center">
  <strong>Your voice. In fluid motion. On your machine.</strong><br>
  A local-first personal AI assistant by <a href="https://github.com/Quasynvo">Quasynvo</a> — Ollama + MCP tools,<br>
  permission-first actions, verified results, and a voice interface you can watch think.
</p>

<p align="center">
  <a href="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-6ee7f9?style=flat-square&labelColor=080d19" /></a>
  <img alt="Node.js 22 or newer" src="https://img.shields.io/badge/Node.js-22%2B-a78bfa?style=flat-square&labelColor=080d19" />
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-34d399?style=flat-square&labelColor=080d19" />
  <img alt="1572 tests passing" src="https://img.shields.io/badge/tests-1572%20passing-6ee7f9?style=flat-square&labelColor=080d19" />
  <a href="docs/VOICE.md"><img alt="Microphone access is opt in" src="https://img.shields.io/badge/microphone-opt--in-f0abfc?style=flat-square&labelColor=080d19" /></a>
  <a href="https://github.com/Quasynvo/Quasnooze/discussions"><img alt="Discussions" src="https://img.shields.io/badge/chat-discussions-a78bfa?style=flat-square&labelColor=080d19" /></a>
</p>

<p align="center">
  <a href="docs/START-HERE.md">Start here</a> ·
  <a href="https://quasynvo.github.io/Quasnooze/demo/">▶ Live demo</a> ·
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#performance">Performance</a> ·
  <a href="#features">Features</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#contributing">Contributing</a>
</p>

**Quasnooze** is a personal AI assistant that runs on **your own computer**. Ask a question, plan
your day, search your documents, set a reminder, or run tools — through the web panel, Windows
voice, terminal, Telegram, Discord, Slack, Matrix or WhatsApp. Reasoning comes from
[Ollama](https://ollama.com) locally; nothing needs a cloud account, and every network feature is
opt-in and separate.

It answers everyday intents on a deterministic fast path — *"what time is it"*, *"remind me to
call Priya in 15 minutes"* — in **4.3 ms p50 instead of a ≥700 ms model round-trip**, matches
**31/31 labelled intents** while wrongly acting on **0 of 28** look-alike phrasings, and when an
action claims success it reads the result back: **20/20 injected faults caught, 0 silent
wrong-successes** ([performance](#performance)). Everything above is re-measured by
`npm run bench:check`, so a stale number fails the build instead of sitting here looking measured.

```bash
git clone https://github.com/Quasynvo/Quasnooze.git && cd Quasnooze
npm run demo        # the real panel with a canned brain — no keys, no Ollama, ~2 seconds
```

- **Local by default** — Ollama reasoning on your machine; cloud providers, browser speech and messaging channels are each opt-in with separate, explicit data boundaries
- **Permission-first** — read-only work runs instantly; sensitive, state-changing actions show a bounded preview and wait for **Allow once / Deny**; low-risk personal actions are verified after they run, never silently
- **Verified, not just "done"** — file writes, tasks, reminders and calculations are read back and marked `verified`, `contradicted`, or honestly `unverified`
- **Control plane** — owner kill switch, identity/ACL retrieval, model gateway + spend cap, durable HITL queue, and A2A worker envelopes that **cannot** inherit shell ([docs/CONTROL-PLANE.md](docs/CONTROL-PLANE.md))
- **Surfaces** — web panel, Windows tray/voice host, CLI, Telegram, Discord, Slack, Matrix, WhatsApp
- **Zero runtime dependencies** — plain Node.js 22+, no mandatory packages, no CDN, no browser bundle for basic use

Full guide: [docs/GUIDE.md](docs/GUIDE.md) · Live preview:
[quasynvo.github.io/Quasnooze/demo](https://quasynvo.github.io/Quasnooze/demo/) · Project site:
[quasynvo.github.io/Quasnooze](https://quasynvo.github.io/Quasnooze/)

> **Preview provenance:** the header is a silent, scripted walkthrough — not live AI, recorded
> microphone input, or a performance benchmark. Prefer less motion? Use the
> [static SVG](assets/banner.svg), or open the interface with your OS reduced-motion preference
> enabled. Existing installations: the product name, saved data, configuration aliases and `pinch`
> CLI remain supported — this identity refresh does not move data or enable a microphone.
> [Compatibility details →](docs/REBRANDING.md)

## Install

Quasnooze is a Node.js application rather than a packaged binary: one clone, no build step, no
installer. **Node.js 22+** is the only requirement for the web panel, channels and CLI. The native
voice host additionally needs **Windows 10/11** with PowerShell 5.1 and .NET Framework 4.8; the
assistant itself also runs on Linux and macOS.

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
npm run setup      # guides model, workspace, access-key and optional-channel setup
npm run doctor     # verifies the configuration
npm run brain      # probes the configured model and tools
```

Install and start **Ollama** and pull a model for real local reasoning (`ollama pull qwen3:4b`).
Setup never downloads a model, installs a speech pack, or grants microphone permission for you.

Nothing to install at all? **[▶ Open the live demo](https://quasynvo.github.io/Quasnooze/demo/)** —
the conversation surface, scripted, in your browser. No model, no tools, no microphone.

**npm status:** metadata uses `@quasynvo/quasnooze`; publication and scope ownership are not
established by this repository. Use the Git checkout until maintainers publish and verify a
release.

## Quick start

```bash
npm start          # cross-platform web + configured-channel assistant (panel on port 7777)
# OR, on Windows:
npm run desktop    # native tray/widget + local voice host (starts muted)
```

Open the panel URL printed by the launcher. A keyless default server stays on loopback — **do not
expose an unauthenticated assistant or forward its port**.

<details>
<summary><strong>Just want to look around first? The canned demo</strong></summary>

```bash
npm run demo
```

This uses a **canned brain**, not real model reasoning. It disables the panel key and is **not a
security sandbox** — keep it local and treat tool permissions seriously. For a motion-only
conversation preview open `/cosmic.html?demo=1`; for the five-state motion playground and optional
microphone analysis open `/visualizer.html`.

Optional read-only [configuration preflight](docs/CONFIG-SCAN.md) checks explicitly selected agent,
MCP and hook manifests; it never replaces approvals. For opt-in coding worktrees and their limits,
see [Coding worktrees](docs/CODING-WORKTREES.md).

</details>

## Performance

<p align="center">
  <img src="assets/results.svg" width="100%" alt="Bar chart of measured results: fast-path routing 31 of 31, conversation bench 60 of 60, verified execution 20 of 20, retrieval Recall@5 100%, speech command accuracy 100% clean, 75% accented, 66.7% noisy, 70.0% numbers-and-names (synthetic text, no microphone)" />
</p>

Every number below ships with its sample size, its method, and a one-command reproduction. The full
audit trail — including the failures — lives in **[docs/RESULTS.md](docs/RESULTS.md)**.

| Result | Value | n | Reproduce |
|---|---|---:|---|
| Fast-path routing — deterministic intents matched | **31/31 (100%)** | 59 labelled utterances | `node scripts/fast-path-eval.js` |
| Look-alike phrasings wrongly acted on | **0/28** | 28 negatives | `node scripts/fast-path-eval.js` |
| Fast turn end-to-end (replaces a ≥700 ms model round-trip) | **p50 4.3 ms · p95 7.9 ms** | 50 turns | [docs/FAST-PATH-EVAL.md](docs/FAST-PATH-EVAL.md) |
| Conversation bench — deterministically gated turns | **60/60 (100%)** | 60 turns (16 live-loop, 44 recorded) | `node scripts/evaluate-conversation.js` |
| Verified execution — fault-injection verdicts | **20/20 · 0 silent wrong-successes** | 20 injected faults | `node --test test/verify.test.js` |
| Retrieval — Recall@1 / Recall@5 · MRR@5 | **0.93 / 1.00 · 1.00** | 7 answerable + 3 no-answer queries | `node scripts/evaluate-retrieval.js` |
| Speech command accuracy — clean / accented / noisy / numbers-&-names | **100% / 75.0% / 66.7% / 70.0%** | 48 synthetic text utterances | `npm run speech` |
| Physical-microphone acceptance — Windows host | **withheld — not yet run on hardware** | 0 spoken trials | `npm run speech:hardware` |
| Full regression suite | **1572/1572 passed** | 145 test files, ~30 s | `node --test --test-concurrency=4` |

Numbers come from the versioned corpora in `test-fixtures/` (speech corpus CC0-1.0), first measured
5 November 2026 and re-verified 27 December 2026. The committed baselines are the runners' own
output — a test compares them byte-for-byte, so a stale number fails the build instead of sitting
here looking measured.

### Where Quasnooze loses — kept in the README on purpose

- **Speech on numbers-and-names: 70.0%** (was 60.0% — spoken digit groups like "88 42" are now joined before routing). The rest are acoustically wrong digits in the transcript itself (*15* heard as *50*); no router can recover those, and this repo will not edit its own exam to pretend otherwise. Issue #158 adds confirmation read-back and a `wrong` correction path for numeric reminder/task/memory arguments; the runner measures 20/20 read-back coverage while leaving command accuracy unchanged.
- **Retrieval no-answer: fixed and measured.** A ≥50% query-term coverage gate now refuses vocabulary-overlap passages: **3/3 no-answer queries return empty, Recall@5 unchanged at 1.00**.
- **Voice latency:** ~1.5 s+ to first sound, silence-only turn-taking — far behind ~200 ms full-duplex research systems. Scored honestly in [docs/COMPETITIVE-FRONTIER.md](docs/COMPETITIVE-FRONTIER.md).
- **Not measured at all:** real-user phrasing, and any named model's intelligence (the conversation bench's live tier uses an in-process mock brain). The speech figures are hand-authored *text* hypotheses scored by the shipped router — no microphone, no acoustic model, no recordings. The physical-microphone acceptance harness exists ([docs/VOICE-HARDWARE-V1.md](docs/VOICE-HARDWARE-V1.md)); its report reads **not run** and publishes no number until a real Windows machine records one, and its numbers will sit *next to* the synthetic ones above, never instead of them.

## Features

- **Permission gate, not a promise**: read-only commands — `ls`, `cat`, `grep`, `git status` and friends run straight through. Anything that can change state is classified **act** (bounded preview, then **Allow once / Deny**) or **blocked**. An animation or a spoken "yes" can never approve an action ([details](docs/ACTION-PREVIEWS.md), [risk tiers](docs/GUIDE.md)).
- **Verified execution**: file writes, tasks, reminders and calculations are read back and marked `verified`, `contradicted` or `unverified` — contradictions are surfaced to you, not paraphrased away ([docs/VERIFIED-EXECUTION.md](docs/VERIFIED-EXECUTION.md)).
- **A fast path that never guesses**: five closed intents (`time_now`, `calculator`, `remember`, `add_task`, `remind`) answer in microseconds and skip the model entirely — but never skip the permission classification, honesty guard or telemetry. Anything unclear falls through to the model, 100% of the time. `QUASNOOZE_FAST_PATH=off` disables it exactly ([docs/FAST-PATH-EVAL.md](docs/FAST-PATH-EVAL.md)).
- **Local brains, or the keys you already have**: Ollama by default; LM Studio, llama.cpp and vLLM locally, or one of nine cloud presets (OpenAI, Anthropic, Gemini, Groq, OpenRouter, Mistral, DeepSeek, Together, xAI) only if you select and key one. An unknown provider name falls back to local Ollama, never to a cloud ([docs/PROVIDERS.md](docs/PROVIDERS.md)).
- **Documents you can cite**: bounded local BM25 search over your workspace, returning passages with citable sources, and an audit rule that flags a citation naming a source that was never retrieved ([docs/RETRIEVAL-EVALUATION.md](docs/RETRIEVAL-EVALUATION.md)).
- **Six chat surfaces**: web panel, Windows tray/voice host, terminal, Telegram, Discord, Slack, Matrix and WhatsApp — each opt-in, each with its own documented boundary ([docs/CHANNELS.md](docs/CHANNELS.md)).
- **Reversible file work**: one approval for a whole plan, every move journaled, nothing deleted — trash moves files into a local `.quasnooze-trash`, and `undo_last` reverses the batch, including a partially applied one.
- **Zero runtime dependencies**: plain ESM Node.js. The whole gateway is standard library, so it installs instantly and cannot be broken by a transitive release ([CONTRIBUTING.md](CONTRIBUTING.md)).

### Ask it to…

| Ask it to… | What happens |
|---|---|
| *"What time is it?"* / *"What's 18% of 250?"* | Answered deterministically in ~4 ms — no model call ([fast path](docs/FAST-PATH-EVAL.md)) |
| *"Remind me to call Priya in 15 minutes"* | Reminder stored, then read back and marked verified |
| *"Find the travel policy in my documents"* | Bounded local BM25 search over your workspace, with citable sources |
| *"Add a task to renew the domain"* | Task created, verified against the task list |
| *"Remember the parking bay is 12"* | Stored in local memory; recall/forget any time |
| *"Run the tests"* / edit a file | Risk-classified: read-only runs instantly, state-changing asks first |
| *"Tidy my downloads"* | One approval for the whole plan; every move journaled, nothing deleted, `undo_last` reverses the batch |
| Anything ambiguous | Falls through to the local model — the fast path never guesses |

<details>
<summary><strong>39 built-in tools</strong> — plus custom tools, MCP servers and owner-written voice macros</summary>

`shell`, `read_file`, `write_file`, `list_dir`, `grep`, `scan_project`, `calculator`, `time_now`,
`remember`, `recall`, `forget`, `search_history`, `search_documents`, `search_web`, `add_task`,
`list_tasks`, `complete_task`, `remind`, `list_reminders`, `cancel_reminder`, `schedule`,
`open_url`, `screenshot`, `system_control`, `list_windows`, `focus_window`, `minimise_window`,
`close_window`, `launch_app`, `type_text`, `find_on_screen`, `click_on_screen`, `read_clipboard`,
`write_clipboard`, `move_path`, `rename_path`, `trash_path`, `undo_last`, `list_recent_changes` —
plus custom tools, MCP servers and owner-written voice macros (`run_macro`). Macros expand literal
tool chains before or inside a normal approved turn; destructive steps still ask every time. See
[Voice macros](docs/GUIDE.md#voice-macros--shortcuts-you-write-once) and
[docs/TOOL-INVENTORY.md](docs/TOOL-INVENTORY.md). Inspect capabilities without executing anything:
`quasnooze tools`.

The window and app tools act through the Windows companion only: names match open windows or an
approved-executable list, ambiguous names return candidates instead of acting, and nothing
model-provided is ever typed into a shell. `find_on_screen` uses bounded Windows UI Automation
first and local in-memory OCR only as a fallback; it returns named candidates with their window and
rectangle, never a bare coordinate. `click_on_screen` always needs fresh approval for the exact
current element/window, refuses stale or unsupported targets, and cannot be replayed. No screen
capture is uploaded by this path. Clipboard reads and writes ask on every call (never per session),
show an exact write preview, refuse secret-shaped reads, and can be disabled with
`QUASNOOZE_CLIPBOARD=off`. File actions (`move_path`, `rename_path`, `trash_path`) are approved as
one plan and only ever rename: trash moves the file into a local `.quasnooze-trash` folder — never a
delete — every mutation is journaled with its batch id, cross-root moves are refused rather than
copied, `undo_last` reverses a batch (including a partially applied one, reporting exactly what it
restored), and `list_recent_changes` shows the record.

</details>

## How it works

```mermaid
flowchart LR
  U[You — web · Windows voice · Telegram · Discord · Slack · Matrix · WhatsApp · CLI] --> S[Local server · Node.js, 0 runtime deps]
  S --> F{Fast path?<br/>5 deterministic intents}
  F -- match --> T[Tools — same permission<br/>gate & honesty checks]
  F -- no match --> B[Ollama by default<br/>LM Studio / llama.cpp / vLLM local<br/>or an opt-in cloud preset]
  B --> T
  T --> V[Read-back verifier<br/>verified · contradicted · unverified]
  V --> U
```

1. **Fast path first.** Five closed intents match in microseconds and skip the model — but never the permission classification, honesty guard, or telemetry. Unsure? It falls through.
2. **Model second.** Ollama locally by default; a local server or one of nine opt-in cloud presets otherwise.
3. **Verification last.** Tool results are read back where a trustworthy read-back exists; contradictions are shown to you.

## The Fluid Motion Voice Engine

Three phase-offset interference ribbons around a dark glass core. Each state changes geometry,
rhythm and colour — not just a label:

| State | Signature motion | Colour | What the signal means |
|---|---|---|---|
| **Idle** | Slow-breathing core, drifting ribbons | Ion cyan / violet | Ready or inactive — no claim a microphone is on |
| **Listening** | Expanding plasma ring, frequency-shaped ripples (when an analyser is connected) | Cyan / magenta | Live mic analysis in the playground, or listening reported by the native host |
| **Processing** | Accelerating orbital trails, a fourth ribbon | Violet / amber | Model or tool work — not a percentage-complete indicator |
| **Speaking** | High-contrast radial spectrum, luminous trails | Bright cyan / magenta | Native speech state, or a clearly labelled silent preview |
| **Error / interrupted** | One brief damped shake, warm glow that settles | Crimson / amber | Failed request, denied permission, interrupted stream |

**Signal honesty is a feature:** the UI distinguishes live FFT bands, a native scalar level,
synthetic demo data, and state-only motion — and never presents one as another. Text deltas map to
*thinking*, never *speaking*. Reduced-motion preferences (OS or in-app) are respected. Full
contract: [docs/VISUALIZER.md](docs/VISUALIZER.md).

**Try it:** open `/visualizer.html` → explore the five states as silent synthetic previews →
optionally **Enable microphone** for real, local frequency analysis (permission is requested only
after that click; hiding the page releases it). The playground analyses audio — it does not
transcribe speech or call a model.

> **Status:** the Windows voice host and browser conversation experience are previews. Physical
> Windows microphone, wake-word, startup and accessibility acceptance still need hardware testing —
> the acceptance harness and its report exist ([docs/VOICE-HARDWARE-V1.md](docs/VOICE-HARDWARE-V1.md),
> currently **not run**, every number withheld until a real machine records one). The visualizer is a
> 2D canvas signal — not a 3D avatar, lip-sync system, or measurement of model progress.

## Voice and microphone setup

<details>
<summary><strong>Native Windows speech</strong> (<code>npm run desktop</code>)</summary>

Requires Windows PowerShell 5.1, .NET Framework 4.8, WinForms/System.Speech, and a compatible
**English desktop speech recognizer** (modern Windows Voice Access alone does not establish that the
classic recognizer is installed).

- Launch starts **muted**. Select **Talk locally**, or explicitly enable **Hey Quasnooze**, and wait for **LISTENING** before one instruction.
- **Mute** releases recognition. **Stop voice** stops speech/listening behaviour — it is not task cancellation.
- Recognition and synthesis are local. There is no silent cloud speech fallback.

[Windows setup and limitations →](docs/DESKTOP.md) · [Voice boundaries →](docs/VOICE.md)

</details>

<details>
<summary><strong>Hardware acceptance</strong> (physical microphone, not yet run)</summary>

The synthetic numbers above are text hypotheses and stay exactly as they are. The
physical-microphone acceptance run — the same 48 utterances spoken aloud in a **quiet room** and in
**kitchen noise**, wake-word false accepts over **1 hour of ambient audio**, mute/release behaviour,
and a **screen-reader + reduced-motion** pass on the widget — is recorded separately in
**[docs/VOICE-HARDWARE-V1.md](docs/VOICE-HARDWARE-V1.md)**, generated from
`test-fixtures/voice-hardware/v1/results.json` in the same baseline style as the synthetic report.

**Current hardware numbers: withheld — the acceptance run has not been performed.** The report
prints `not run` for every condition instead of estimating one, and any condition spoken fewer than
8 times reports `withheld`, never a percentage. Hardware numbers are quoted next to the synthetic
ones, never instead of them.

Record one on a Windows 10/11 machine with a microphone (default-No consent dialog first; no audio
is saved, no transcript is executed):

```powershell
npm run desktop:voice-hardware -- --room quiet                  # speak the corpus in a quiet room
npm run desktop:voice-hardware -- --room kitchen-noise --wake 60 # kitchen noise + 1 hour ambient wake watch
npm run speech:hardware                                         # regenerate docs/VOICE-HARDWARE-V1.md
```

</details>

<details>
<summary><strong>Browser microphone analysis</strong> (<code>/visualizer.html</code>)</summary>

Uses `getUserMedia()` + `AnalyserNode`; analysis stays in the page — no recording, no upload, no
transcription. Needs HTTPS or a trustworthy loopback origin (e.g. `http://localhost:7777`);
permission is never inferred from an `.env` setting. Denial, a missing device and a busy device
produce actionable messages; text controls remain usable.

</details>

## Surfaces and CLI

| Surface | Start |
|---|---|
| Web panel + channels | `npm start` |
| Windows native voice host | `npm run desktop` |
| Canned demo (no model) | `npm run demo` |
| Terminal | `quasnooze chat` / `quasnooze ask "…"` |

| Command | Purpose |
|---|---|
| `quasnooze desktop` | Windows native voice host |
| `quasnooze providers` | Every brain preset — local and cloud — what each needs, and whether it is configured (never prints a key) |
| `quasnooze chat` / `quasnooze ask "…"` | Terminal conversation / one-shot question |
| `quasnooze pair` / `quasnooze brain-test` | Phone pairing / model and tool probe |
| `quasnooze tools` | Read-only capability & trust inventory (no plugin execution) |
| `quasnooze export` / `quasnooze cost` | Personal-data export / recorded token-cost estimate |
| `quasnooze audit` / `quasnooze radar` | Local guardrails / runtime and repository drift |
| `quasnooze support-bundle` | Preview an allowlisted diagnostic artifact (saving needs `--out FILE --write` + confirmation; never uploaded) |
| `quasnooze retention-plan --json` | Bounded, metadata-only retention inventory — preview only, deletes nothing |

Configuration uses `.env` or the process environment — prefer `QUASNOOZE_*` names; corresponding
`PINCH_*` names remain accepted, and real environment variables override `.env`. Packaged installs
keep `.env` and personal data in a stable per-user location, never in the npm/npx cache
(`quasnooze migrate-state` previews any move). See [docs/USER-STATE.md](docs/USER-STATE.md) and
[docs/RETENTION.md](docs/RETENTION.md).

## Privacy and data boundaries

- **Local by default:** reasoning (Ollama), memory, tasks, reminders and documents stay on your machine.
- **Each network feature is separately opt-in:** cloud model provider, browser speech, web search and each messaging channel — each with its own documented boundary in [docs/VOICE.md](docs/VOICE.md) and [docs/CHANNELS.md](docs/CHANNELS.md).
- **Microphone is opt-in,** starts muted, and is released when you mute, stop, hide or leave the page.
- **No silent uploads:** the support bundle is allowlisted, previewed, and written only on explicit confirmation.
- **No silent lost updates:** the terminal, the panel and the Windows host share one data directory, so each write takes a short-lived lock and checks a content hash before it lands. A killed process cannot wedge the store, and a second writer waits or fails loudly — it never overwrites ([docs/USER-STATE.md](docs/USER-STATE.md#three-writers-one-store)).

## Build and verify

```bash
node --test --test-concurrency=4   # 1572 tests across 145 files
node scripts/audit.js               # local audit
npm run health                      # environment, baselines, speech-corpus freshness
npm run bench:check                 # re-measures every published number; fails on drift
npm run verify                      # tests + audit + bench together
```

Every claim in this README is either linked to its evidence or tested: documentation examples are
executed against the real risk classifier, CLI commands named here are asserted to exist, and
measured baselines fail the build when stale. To rebuild README/brand assets, install Python 3 +
Pillow as developer tools and run `python3 scripts/build-brand-assets.py`. The
[validation record](docs/brand/VALIDATION.md) separates checks actually run from pending platform
acceptance.

## Documentation

**New here? Start with [docs/START-HERE.md](docs/START-HERE.md)** — one page: what it is, why it is
different, and how to try each part in minutes.

[User guide](docs/GUIDE.md) · [Providers](docs/PROVIDERS.md) · [Results & reproduction](docs/RESULTS.md) ·
[Voice boundaries](docs/VOICE.md) · [Visualizer contract](docs/VISUALIZER.md) · [Channels](docs/CHANNELS.md) ·
[Fast-path evaluation](docs/FAST-PATH-EVAL.md) · [Verified execution](docs/VERIFIED-EXECUTION.md) ·
[Skills (compiled turns)](docs/SKILLS.md) · [Conversation bench](docs/CONVERSATION-BENCH.md) ·
[Retrieval evaluation](docs/RETRIEVAL-EVALUATION.md) · [Control plane](docs/CONTROL-PLANE.md) ·
[Competitive frontier](docs/COMPETITIVE-FRONTIER.md) · [Unbeatable roadmap](docs/UNBEATABLE-ROADMAP.md) ·
[Product roadmap](docs/ROADMAP-PROPOSED.md) · [Runtime support](docs/SUPPORT.md) ·
[Tool inventory](docs/TOOL-INVENTORY.md) · [Configuration preflight](docs/CONFIG-SCAN.md) ·
[Scoped memory](docs/MEMORY.md) · [Scheduled source briefing](docs/SCOUT.md) ·
[Per-repository tickets](docs/TRACKER.md) · [Releasing](docs/RELEASE.md)

## Contributing

Contributions are welcome, especially the kind that make Quasnooze **safer** or **work in more
places**. The queue of fully specified starter tasks lives in
[open `good first issue` tasks](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).

1. Choose an open contributor task and comment before starting, so two people do not build the same thing.
2. Read [CONTRIBUTING.md](CONTRIBUTING.md) — no new runtime dependencies, dangerous actions stay behind the approval gate, and docs stay honest.
3. Add focused regressions, run `npm run verify`, and open a small PR with `Closes #N`.

Motion changes must preserve signal honesty, keyboard access and reduced-motion behaviour. First-time
contributors: GitHub holds CI on your first PR until a maintainer approves the run — that is normal,
expect a first review within 24 hours.

Questions, ideas, or want to show what you built? Open a
[discussion](https://github.com/Quasynvo/Quasnooze/discussions) or an
[issue](https://github.com/Quasynvo/Quasnooze/issues/new/choose). Please follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Please **do not** report security vulnerabilities in public issues. See
[SECURITY.md](SECURITY.md) for how to report one privately.

## License

Copyright (c) 2026 Quasynvo. Quasnooze is open source under the **[MIT license](LICENSE)**.

MIT is deliberately permissive: you may use, modify, redistribute and sell this software, including
in closed products, as long as the copyright notice and licence text travel with it. No CLA, no
copyleft obligation on your application, no network-use clause. The `Quasnooze` and `Quasynvo` names
and the Fluid Motion mark identify this project — a fork is welcome, but should not present itself as
the original.

## Trademarks

Ollama, Telegram, Discord, Slack, WhatsApp, Matrix, Windows, OpenAI, Anthropic, Google Gemini, Groq,
OpenRouter, Mistral, DeepSeek and Together are trademarks of their respective owners. Use here is
referential only and does not indicate sponsorship, endorsement or affiliation. Quasnooze is not
affiliated with any of them.

## FAQ

- **Does it work without internet?** Yes — local model, tools, memory and the deterministic fast path are fully offline. Channels, web search and cloud providers obviously need their networks.
- **Do I need a cloud API key?** No. Ollama locally is the default; a cloud provider is optional and configured by you.
- **Is my microphone always listening?** No. It starts muted, is enabled only by an explicit action, and is released on mute/stop/page-hide.
- **Can it act without asking me?** Read-only work (listing, reading, searching, checking the time) runs straight through. Low-risk personal actions (remember a fact, add a task, set a reminder) also run — and are read back and verified. Anything sensitive (shell commands, file writes, system control) needs **Allow once** first — an animation or a spoken "yes" can never approve it.
- **What does "verified" mean in a reply?** An independent read-back agreed with the claim. `Contradicted` means the world disagrees — you'll see a warning. `Unverified` means no trustworthy read-back exists, and it is labelled as such instead of being dressed up as success.

---

Maintained by **[Ranjith Rosan](https://github.com/RANJITHROSAN17)** and the
[open-source contributors](https://github.com/Quasynvo/Quasnooze/graphs/contributors), under
**[Quasynvo](https://github.com/Quasynvo)**. Previous attribution is preserved.
[MIT license](LICENSE).

PRs receive a [per-area change table](docs/PR-AREA-METRICS.md). Its percentages describe tracked
text size, not proven improvements or user growth.
