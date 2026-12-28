<p align="center">
  <img src="assets/mark.svg" width="76" alt="Quasnooze logo" />
</p>

<h1 align="center">Quasnooze</h1>

<p align="center">
  <strong>AI that checks its work. You stay in control.</strong><br />
  A local-first personal AI assistant that asks permission before risky actions<br />
  and independently verifies what actually happened before saying “done”.
</p>

<p align="center">
  <a href="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-54e5ff?style=flat-square&labelColor=060810" /></a>
  <img alt="Node.js 22 or newer" src="https://img.shields.io/badge/Node.js-22%2B-9b87ff?style=flat-square&labelColor=060810" />
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-52e5a4?style=flat-square&labelColor=060810" />
</p>

<p align="center">
  <strong><a href="#quick-start">Quick start</a></strong> ·
  <a href="https://quasynvo.github.io/Quasnooze/">Website &amp; live demo</a> ·
  <a href="https://quasynvo.github.io/Quasnooze/demo/">UI preview</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="https://quasynvo.github.io/Quasnooze/docs/">Docs</a> ·
  <a href="#contributing">Contribute</a>
</p>

---

## Why Quasnooze?

Most AI tools report **“Done!”** whenever a tool returns without throwing — even if a file was truncated, a reminder wasn’t saved, or `2 + 2` came back as `5`.

Quasnooze separates **what a tool claimed** from **what actually happened**:

<p align="center">
  <img src="assets/verify-demo.gif" width="760" alt="Terminal recording of quasnooze verify: twenty injected tool faults each receive their correct read-back verdict — verified in green, contradicted in red, unverified in amber — ending with 20/20 correct and 0 silent wrong-successes." />
</p>

*`quasnooze verify` — 20 injected lies caught, 0 silent wrong-successes. No model, no network, 10 seconds.*

| Verdict | Meaning |
|---|---|
| **Verified** | Fresh read-back matches what the action promised. |
| **Contradicted** | Read-back disagrees with the tool’s claim. You get a warning, never a fake “done”. |
| **Unverified** | Quasnooze could not confirm the result safely. Inspect it before relying on it. |

→ Try it in your browser right now: **[Interactive verification demo](https://quasynvo.github.io/Quasnooze/#verify-playground)** · **[24-case verifier lab](https://quasynvo.github.io/Quasnooze/demo/verify.html)**

---

## Quick start

**No install?** Open the **[scripted browser preview](https://quasynvo.github.io/Quasnooze/demo/)** — no model, no tools, no microphone.

**Run locally in 30 seconds** (needs Git and [Node.js 22+](https://nodejs.org/), zero build step):

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
npm run demo                  # scripted preview on localhost
node scripts/verify-demo.js   # 10-second proof: 20/20 faults caught
```

> [!IMPORTANT]
> Demo mode disables the panel key. Keep it on `localhost` and review tool requests carefully — tools can affect real files.

<details>
<summary><strong>Connect a real local AI model (Ollama)</strong></summary>

Start [Ollama](https://ollama.com/) and run:

```bash
npm run setup     # pick model, workspace folder & access key
npm run doctor    # verify local setup & model availability
npm run brain     # test reasoning + tool calling
npm start         # launch web UI (http://localhost:7777) & channels
```

| Your RAM | Recommended model | Approx. download |
|---|---|---:|
| Under 6 GB | `qwen3:1.7b` | ~1.4 GB |
| 6–11 GB (default) | `qwen3:4b` | ~2.6 GB |
| 12+ GB | `qwen3:8b` | ~5.2 GB |

- **Ollama unreachable?** Start the Ollama app or run `ollama serve` in another terminal. Run `ollama list` to check installed models, then repeat `npm run doctor`.
- **Prefer another model?** See [local servers and optional cloud providers](docs/PROVIDERS.md).
- **Windows voice** starts muted with `npm run desktop`. See [microphone setup](#voice-and-microphone-setup).
- **Distribution** — `@quasynvo/quasnooze` is published on npm (v1.0.0+): `npm i -g @quasynvo/quasnooze`, then `quasnooze verify` runs the fault-injection proof with no model needed — or use the source checkout above. The [Windows alpha](installer/windows/ALPHA-NOTICE.txt) is unsigned; see [releasing](docs/RELEASING.md) for how releases are published.
- **Upgrading?** See [saved data and migration](docs/USER-STATE.md) and [compatibility with earlier names](docs/REBRANDING.md).

</details>

---

## How it works

1. **Route.** Fast deterministic intents handle time, math, memory, tasks, and reminders — in English, Tamil, and Hindi (native script and Tanglish/Hinglish) — in **4.3 ms median**. Everything else goes to your model.
2. **Approve.** Read-only commands such as `ls`, `cat`, `grep`, `git status` and friends run straight through. Sensitive writes, edits, and system commands pause for [explicit approval](docs/ACTION-PREVIEWS.md) or stay blocked. A spoken “yes” cannot approve them.
3. **Verify.** Supported actions run an independent read-back check before Quasnooze reports success.

**Drop the verifier into any MCP agent:**

```json
{
  "mcpServers": {
    "quasnooze-verifier": { "command": "quasnooze", "args": ["verify-mcp"] }
  }
}
```

Details: [docs/VERIFIED-EXECUTION.md](docs/VERIFIED-EXECUTION.md) · [test/verify.test.js](test/verify.test.js)

---

## Everyday examples

| Try asking | What happens |
|---|---|
| “Save `packing.txt` with Passport, charger, tickets.” | Shows proposed write → asks approval → reads bytes back → reports **Verified** / **Contradicted**. |
| “Find the travel policy in my documents.” | [Local search](docs/RETRIEVAL-EVALUATION.md) cites passages on-device; returns empty instead of guessing. |
| “Remind me to call Priya in 15 minutes.” | Confirms saved reminder via read-back (requires the assistant running at due time). |
| “ippo mani enna” · “20 nimishathula amma va call panna remind pannu” | Tamil/Hindi deterministic commands skip the model cleanly. |
| “Tidy my downloads.” | Previews every move first; `list_recent_changes` & `undo_last` reverse batches via SHA-256 journal. |

Also works over [Telegram, Discord, Slack, Matrix, or WhatsApp](docs/CHANNELS.md) and custom [MCP tools](docs/TOOL-INVENTORY.md).

---

## Privacy at a glance

| Feature | Where data goes |
|---|---|
| Local Ollama & storage | Stays on your machine ([storage guide](docs/USER-STATE.md)). |
| Cloud models, web search, messaging | **Off by default.** Enable separately if wanted ([providers](docs/PROVIDERS.md) · [channels](docs/CHANNELS.md)). |
| Microphone | **Starts muted.** Native Windows speech runs locally. Browser speech may involve the browser vendor. |
| Telemetry preview | Allowlist-only, disabled (`willSend: false`). Support bundles preview before saving. |

[Retention controls](docs/RETENTION.md) · [Security audit & limits](docs/AUDIT.md) · [Report a vulnerability](SECURITY.md)

---

## Benchmarks

**Headline:** **31/31** deterministic routing · **0/28** negative misroutes · **20/20** injected faults caught · **4.3 ms** median fast turn.

<p align="center">
  <img src="assets/results.svg" width="100%" alt="Bar chart of measured results: fast-path routing 31 of 31, conversation bench 60 of 60, verified execution 20 of 20, retrieval Recall@5 100%, speech command accuracy 100% clean, 75% accented, 66.7% noisy, 70.0% numbers-and-names (synthetic text, no microphone)" />
</p>

<details open>
<summary><strong>Full recorded results, sample sizes &amp; reproduce commands</strong></summary>

| Result | Value | n | Reproduce |
|---|---|---:|---|
| Fast-path routing — deterministic intents matched | **31/31 (100%)** | 59 labelled utterances | `node scripts/fast-path-eval.js` |
| Look-alike phrasings wrongly acted on | **0/28** | 28 negatives | `node scripts/fast-path-eval.js` |
| Fast turn end-to-end (replaces a ≥700 ms model round-trip) | **p50 4.3 ms · p95 7.9 ms** | 50 turns | [docs/FAST-PATH-EVAL.md](docs/FAST-PATH-EVAL.md) |
| Conversation bench — deterministically gated turns | **60/60 (100%)** | 60 turns (16 live-loop, 44 recorded) | `node scripts/evaluate-conversation.js` |
| Verified execution — fault-injection verdicts | **20/20 · 0 silent wrong-successes** | 20 injected faults | `quasnooze verify` · `node --test test/verify.test.js` |
| Retrieval — Recall@1 / Recall@5 · MRR@5 | **0.93 / 1.00 · 1.00** | 7 answerable + 3 no-answer queries | `node scripts/evaluate-retrieval.js` |
| Speech command accuracy — clean / accented / noisy / numbers-&-names | **100% / 75.0% / 66.7% / 70.0%** | 48 synthetic text utterances | `npm run speech` |
| Physical-microphone acceptance — Windows host | **withheld — not yet run on hardware** | 0 spoken trials | `npm run speech:hardware` |
| Full regression suite | **1667/1667 passed** | 170 test files, ~40 s | `node --test --test-concurrency=4` |

</details>

**Where Quasnooze loses today:**
- **Numbers & names in speech:** 70% on synthetic transcripts — confirm times/amounts carefully.
- **Physical Windows microphone:** still **not run** on hardware (every real-mic percentage is withheld).
- **Open-ended reasoning:** conversation bench tests the pipeline with a mock model — test `npm run brain` with your own model.

Full methodology: **[docs/RESULTS.md](docs/RESULTS.md)** · Fair comparisons: **[Compare vs ChatGPT, Copilot, Open WebUI, AnythingLLM & more](https://quasynvo.github.io/Quasnooze/compare/)**

---

## The Fluid Motion Voice Engine

<p align="center">
  <a href="https://quasynvo.github.io/Quasnooze/demo/"><img src="assets/quasnooze-showcase.gif" width="100%" alt="Quasnooze Fluid Motion Voice Engine: luminous interference ribbons transition through idle, listening, processing, speaking and interrupted states. Silent scripted preview." /></a>
</p>

*Silent scripted preview of the five states.* [Static banner](assets/banner.svg) · [Motion & accessibility](docs/VISUALIZER.md)

Windows hardware acceptance is currently **not run**, every number withheld until a real machine records a session.

## Voice and microphone setup

<details>
<summary><strong>Native Windows speech</strong> (<code>npm run desktop</code>)</summary>

Requires Windows PowerShell 5.1, .NET Framework 4.8, WinForms/System.Speech, and a compatible **English desktop speech recognizer**.

- Starts **muted**. Click **Talk locally** or explicitly enable **Hey Quasnooze** and wait for **LISTENING**.
- **Mute** releases recognition. **Stop voice** stops speech — it does not cancel a running tool.
- Recognition and synthesis run locally with no silent cloud fallback.

[Windows setup →](docs/DESKTOP.md) · [Voice privacy →](docs/VOICE.md)

</details>

<details>
<summary><strong>Hardware acceptance</strong> (physical microphone, not yet run)</summary>

Synthetic numbers above stay unchanged; physical-microphone acceptance (quiet room, kitchen noise, 1-hour ambient wake watch, mute/release, screen-reader + reduced-motion pass) is tracked separately in **[docs/VOICE-HARDWARE-V1.md](docs/VOICE-HARDWARE-V1.md)**.

Any condition spoken fewer than 8 times reports `withheld`, never a percentage. Hardware numbers are always quoted next to synthetic ones, never instead of them.

```powershell
npm run desktop:voice-hardware -- --room quiet
npm run desktop:voice-hardware -- --room kitchen-noise --wake 60
npm run speech:hardware
```

</details>

<details>
<summary><strong>Browser microphone analysis</strong> (<code>/visualizer.html</code>)</summary>

Uses `getUserMedia()` + `AnalyserNode` locally in the page — no recording, no upload, no transcription.

</details>

---

## CLI quick reference

Use `node bin/quasnooze.js <cmd>` from a checkout (or `quasnooze <cmd>` after install):

| Command | What it does |
|---|---|
| `npm run demo` / `npm start` | Canned preview / full web panel & channels |
| `quasnooze desktop` | Native Windows voice host & tray widget |
| `quasnooze verify` / `verify-mcp` | 20-fault read-back proof / stdio MCP verifier server |
| `quasnooze chat` / `ask "…"` | Terminal chat / one-shot question |
| `quasnooze capabilities` | Live module & maturity inventory |
| `quasnooze providers` / `tools` | Configured models / read-only tool inventory |
| `quasnooze export` / `cost` | Personal data export / recorded token-cost estimate |
| `quasnooze audit` / `support-bundle` | Local security self-check / previewable diagnostic bundle |

See [docs/USER-STATE.md](docs/USER-STATE.md) and [docs/RETENTION.md](docs/RETENTION.md) for where local data lives.

---

## Documentation

| Goal | Links |
|---|---|
| Get started | [Start here](docs/START-HERE.md) · [User guide](docs/GUIDE.md) · [Providers](docs/PROVIDERS.md) · [Channels](docs/CHANNELS.md) |
| Verify & trust | [Verified execution](docs/VERIFIED-EXECUTION.md) · [Security audit](docs/AUDIT.md) · [Results](docs/RESULTS.md) |
| Build & extend | [Tool inventory](docs/TOOL-INVENTORY.md) · [Skills](docs/SKILLS.md) · [Coding worktrees](docs/CODING-WORKTREES.md) |
| Search everything | **[Documentation Hub](https://quasynvo.github.io/Quasnooze/docs/)** · [Competitive analysis](docs/COMPETITIVE-FRONTIER.md) · [Releasing](docs/RELEASING.md) |

---

## Contributing

Browse **[good first issues](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)** or **[help wanted](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22)**, comment before starting, keep changes small with tests, and run `node --test --test-concurrency=4 && node scripts/audit.js && npm run bench:check`.

[Contributing guide](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Discussions](https://github.com/Quasynvo/Quasnooze/discussions) · [Security policy](SECURITY.md)

## License

Copyright (c) 2026 Quasynvo. Open source under the **[MIT License](LICENSE)**. No CLA, no copyleft, no mandatory telemetry.

*Third-party product names (Ollama, Windows, OpenAI, Anthropic, Telegram, Discord, Slack, WhatsApp, Matrix, etc.) are trademarks of their respective owners and used referentially only.*

---

<p align="center">
  Maintained by <a href="https://github.com/RANJITHROSAN17">Ranjith Rosan</a> and <a href="https://github.com/Quasynvo/Quasnooze/graphs/contributors">contributors</a> under <a href="https://github.com/Quasynvo">Quasynvo</a> · <code>ENGINEERING_PREVIEW</code>
</p>
