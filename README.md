<a id="readme-top"></a>

<p align="center">
  <img src="assets/banner.png" width="100%" alt="Quasnooze — your computer, one conversation away. Fluid Motion Voice Engine banner: three luminous ribbons circling a central signal mark on a dark field." />
</p>

<h1 align="center">Quasnooze</h1>

<p align="center">
  <strong>Your computer, one conversation away.</strong><br />
  A local-first personal AI assistant that responds to your voice, works with your files,<br />
  and independently verifies supported actions before reporting success.<br />
  <sub><strong>Voice-first · Local-first · Permission-controlled · Verified execution</strong></sub><br />
  <sub>AI that checks its work. You stay in control. · Engineering preview · Node.js 22+ · MIT</sub>
</p>

<p align="center">
  <a href="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://www.npmjs.com/package/@quasynvo/quasnooze"><img alt="npm version" src="https://img.shields.io/npm/v/@quasynvo/quasnooze?style=flat-square&labelColor=060810&color=54e5ff" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-54e5ff?style=flat-square&labelColor=060810" /></a>
  <a href="https://github.com/Quasynvo/Quasnooze/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Quasynvo/Quasnooze?style=flat-square&labelColor=060810&color=ffd75e" /></a>
</p>

<p align="center">
  <strong><a href="https://quasynvo.github.io/Quasnooze/demo/">Try the demo</a></strong> ·
  <a href="#quick-start">Get started</a> ·
  <a href="#features">Features</a> ·
  <a href="#the-fluid-motion-voice-engine">Voice engine</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#documentation">Docs</a>
  <br />
  <sub>
    <a href="https://quasynvo.github.io/Quasnooze/">Website</a> ·
    <a href="https://quasynvo.github.io/Quasnooze/demo/">Live demo</a> ·
    <a href="https://github.com/Quasynvo/Quasnooze/issues/new?labels=bug">Report a bug</a> ·
    <a href="https://github.com/Quasynvo/Quasnooze/issues/new?labels=enhancement">Request a feature</a>
  </sub>
</p>

<table align="center">
<tr>
<td align="center" width="25%"><h2>1772</h2><sub><strong>tests passing</strong></sub></td>
<td align="center" width="25%"><h2>20/20</h2><sub><strong>verification scenarios correct</strong></sub></td>
<td align="center" width="25%"><h2>4.3 ms</h2><sub><strong>median deterministic turn</strong></sub></td>
<td align="center" width="25%"><h2>0</h2><sub><strong>telemetry by default</strong></sub></td>
</tr>
</table>

<p align="center">
  <sub>👥 Built in the open — <a href="#contributing">meet the contributors</a> · <a href="https://github.com/Quasynvo/Quasnooze/graphs/contributors">full contributor graph →</a></sub>
</p>

<details>
<summary><strong>Table of Contents</strong></summary>

<ol>
  <li><a href="#why-quasnooze">Why Quasnooze?</a></li>
  <li><a href="#quick-start">Quick start</a></li>
  <li><a href="#how-it-works">How it works</a></li>
  <li><a href="#everyday-examples">Everyday examples</a></li>
  <li><a href="#features">Features</a></li>
  <li><a href="#built-with">Built With</a></li>
  <li><a href="#benchmarks">Benchmarks</a></li>
  <li><a href="#the-fluid-motion-voice-engine">Voice engine</a></li>
  <li><a href="#voice-and-microphone-setup">Voice and microphone setup</a></li>
  <li><a href="#cli-quick-reference">CLI quick reference</a></li>
  <li><a href="#documentation">Documentation</a></li>
  <li><a href="#roadmap">Roadmap</a></li>
  <li><a href="#contributing">Contributing</a></li>
  <li><a href="#license">License</a></li>
</ol>

</details>

<p align="center">
  <a href="https://quasynvo.github.io/Quasnooze/demo/"><img src="assets/quasnooze-showcase.gif" width="100%" alt="Quasnooze Fluid Motion Voice Engine: luminous interference ribbons transition through idle, listening, processing, speaking and interrupted states. Silent scripted preview." /></a>
</p>

*Silent scripted preview of the Fluid Motion Voice Engine — idle, listening, processing, speaking, interrupted. No microphone involved.* [Watch it live](https://quasynvo.github.io/Quasnooze/demo/)

> “Hey Quasnooze, remind me in fifteen minutes” · “Find the travel policy in my documents” · “Save my packing list” — [more everyday examples](#everyday-examples)

---

## Why Quasnooze?

Most AI tools report **“Done!”** whenever a tool returns without throwing — even if a file was truncated, a reminder wasn’t saved, or `2 + 2` came back as `5`.

Quasnooze separates **what a tool claimed** from **what actually happened**:

<p align="center">
  <img src="assets/verify-demo.gif" width="760" alt="Terminal recording of quasnooze verify: twenty verification scenarios — honest controls and false success-claims — each receive their correct read-back verdict, verified in green, contradicted in red, unverified in amber, ending with 20/20 correct and 0 silent wrong-successes." />
</p>

*`quasnooze verify` — 20/20 scenarios classified correctly (8 honest controls verified, 11 false claims contradicted, 1 unverifiable), 0 silent wrong-successes. No model, no network, 10 seconds.*

| Verdict | Meaning |
|---|---|
| **Verified** | Fresh read-back matches what the action promised. |
| **Contradicted** | Read-back disagrees with the tool’s claim. You get a warning, never a fake “done”. |
| **Unverified** | Quasnooze could not confirm the result safely. Inspect it before relying on it. |

|  | Typical AI assistant | Quasnooze |
|---|---|---|
| **“Done” means** | The tool returned without error | A fresh read-back matched what was promised |
| **A write silently fails** | You find out later — or never | **Contradicted**: warned immediately, never a fake “done” |
| **Works without cloud** | Usually needs an API key and internet | Local model on your machine; cloud off by default |
| **Undoing file changes** | Manual, if possible at all | Every batch journaled; `undo_last` reverses it |

→ Try it in your browser right now: **[Interactive verification demo](https://quasynvo.github.io/Quasnooze/#verify-playground)** · **[24-case verifier lab](https://quasynvo.github.io/Quasnooze/demo/verify.html)**

<p align="right">(<a href="#readme-top">back to top</a>)</p>

---

## Quick start

**No install?** Open the **[scripted browser preview](https://quasynvo.github.io/Quasnooze/demo/)** — fully scripted; no model, no tools run, no microphone.

Pick your path — each one stands alone:

| I want to… | Path |
|---|---|
| See what Quasnooze looks like | [A. Hosted preview](#a-hosted-preview-nothing-to-install) — scripted, zero install |
| Test execution verification | [B. Verify first](#b-verify-first-no-model-needed) — 10 seconds, no model |
| Try the panel with a mock model | [C. Local source demo](#c-local-source-demo-mock-model-real-panel) |
| Use a real local model through the web panel | [D. Real local AI: Ollama web panel](#d-real-local-ai-ollama-web-panel) |
| Use the background Windows voice host | [E. Native Windows assistant](#e-native-windows-assistant) |
| Contribute code | [Contributing](#contributing) |

### Prerequisites

- [Git](https://git-scm.com/) (for the source paths below)
- [Node.js 22+](https://nodejs.org/) — zero build step and no required runtime dependencies. `package.json` lists two optional packages for the WhatsApp channel — `@whiskeysockets/baileys` (the WhatsApp client) and `qrcode-terminal` (terminal QR pairing) — which are only needed if you enable WhatsApp; the core assistant runs without them.
- Optional: [Ollama](https://ollama.com/) for a real local model
- Optional, for native voice: Windows with PowerShell 5.1, .NET Framework 4.8, and an English desktop speech recognizer ([details](#voice-and-microphone-setup))

### A. Hosted preview (nothing to install)

**[Open the scripted browser preview →](https://quasynvo.github.io/Quasnooze/demo/)** — the real panel and voice visualizer, driven by canned answers. Nothing is installed and no tools execute; it shows you the product, it doesn't run it.

### B. Verify first (no model needed)

The fastest credibility check in the repo — from the published npm package (Node 22+):

```bash
npm install -g @quasynvo/quasnooze
quasnooze verify        # look for: 20/20 correct · 0 silent wrong-successes (a latency line prints after the summary)
```

Or from a source checkout:

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
node scripts/verify-demo.js
```

```bash
$ node scripts/verify-demo.js
✦ Quasnooze verification — 20 injected faults

  A tool's return value is a claim, not proof. The read-back decides.

  Fault                                  Expected      Got           Verdict
  ────────────────────────────────────── ───────────── ───────────── ──────────
  write that never happened              contradicted  contradicted  ✓
  sum reported wrong (2+2=5)             contradicted  contradicted  ✓
  reminder that was never stored         contradicted  contradicted  ✓

  20/20 correct · 0 silent wrong-successes
  Verified execution p95: 0.69 ms (n=100) — verification runs on every action.
```

The 20 scenarios mix **8 honest controls** (the tool told the truth → **Verified**), **11 false success-claims** (→ **Contradicted**), and **1 case that cannot be recomputed** (→ **Unverified**) — every verdict correct, and not one silent wrong-success.

### C. Local source demo (mock model, real panel)

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
npm run demo            # mock model + web panel on localhost
```

Unlike the hosted preview, this runs the real panel with real tools behind a mock model:

> [!IMPORTANT]
> Demo mode disables the panel key. Keep it on `localhost` and review tool requests carefully — tools can affect real files.

### D. Real local AI: Ollama web panel

Start [Ollama](https://ollama.com/) locally, then:

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
npm run setup     # pick model, workspace folder & access key
npm run doctor    # verify local setup & model availability
npm run brain     # test reasoning + tool calling
npm start         # web panel on http://localhost:7777, plus channels
```

| Your RAM | Recommended model | Approx. download |
|---|---|---:|
| Under 6 GB | `qwen3:1.7b` | ~1.4 GB |
| 6–11 GB (default) | `qwen3:4b` | ~2.6 GB |
| 12+ GB | `qwen3:8b` | ~5.2 GB |

- **Ollama unreachable?** Start the Ollama app or run `ollama serve` in another terminal. Run `ollama list` to check installed models, then repeat `npm run doctor`.
- **Prefer another model?** See [local servers and optional cloud providers](docs/PROVIDERS.md).

### E. Native Windows assistant

The background voice host — tray/widget, wake word, spoken replies:

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
npm run desktop   # native Windows host; voice starts muted
```

- **Don't run `npm start` alongside it** — the desktop host serves its own panel on the same port ([desktop docs](docs/DESKTOP.md)).
- Wake listening is explicit opt-in: click **Talk locally** or enable **Hey Quasnooze** ([voice & microphone setup](#voice-and-microphone-setup)).

**Good to know**

- **Distribution** — `@quasynvo/quasnooze` is published on npm (v1.0.0+): `npm i -g @quasynvo/quasnooze`, then `quasnooze verify` runs the proof above with no model needed. The [Windows alpha](installer/windows/ALPHA-NOTICE.txt) is unsigned; see [releasing](docs/RELEASING.md) for how releases are published.
- **Upgrading?** See [saved data and migration](docs/USER-STATE.md) and [compatibility with earlier names](docs/REBRANDING.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

---

## How it works

1. **Route.** Fast deterministic intents handle time, math, memory, tasks, and reminders — in English, Tamil, and Hindi (native script and Tanglish/Hinglish) — in **4.3 ms median**. Everything else goes to your model.
2. **Approve.** Read-only commands such as `ls`, `cat`, `grep`, `git status` and friends run straight through. Sensitive writes, edits, and system commands pause for [explicit approval](docs/ACTION-PREVIEWS.md) or stay blocked. A spoken “yes” cannot approve them.
3. **Verify.** Supported actions run an independent read-back check before Quasnooze reports success.

```mermaid
flowchart TD
  A["You ask — web panel, voice, or a messaging channel"] --> B{"Sensitive action?"}
  B -->|"Read-only"| C["Run it through"]
  B -->|"Write, edit, or system command"| D["Pause for your explicit approval"]
  D -->|"Approved"| C
  D -->|"Denied"| X["Blocked — nothing runs"]
  C --> E["Tool returns its claim"]
  E --> F["Independent read-back"]
  F --> G{"Read-back matches the claim?"}
  G -->|"Yes"| H["Verified — safe to report done"]
  G -->|"No"| I["Contradicted — warn immediately, never fake done"]
  G -->|"Cannot confirm safely"| J["Unverified — inspect before relying on it"]
```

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

## Features

<table>
<tr>
<td width="50%" valign="top">✅ <strong>Verified, not claimed</strong><br />Every supported action gets an independent read-back verdict — <b>Verified</b>, <b>Contradicted</b>, or <b>Unverified</b> — before Quasnooze says “done”.</td>
<td width="50%" valign="top">🎙️ <strong>Voice that starts muted</strong><br />Local Windows speech with wake word, interruption, and negation-aware clarification — “Not fifteen” really means the other option.</td>
</tr>
<tr>
<td width="50%" valign="top">⚡ <strong>4.3 ms fast path</strong><br />Time, math, memory, tasks, and reminders are answered deterministically in English, Tamil, and Hindi — no model round-trip.</td>
<td width="50%" valign="top">📁 <strong>Files with an undo button</strong><br />Moves, renames, and trashes are journaled with SHA-256 digests; <code>undo_last</code> reverses whole batches safely.</td>
</tr>
<tr>
<td width="50%" valign="top">🧠 <strong>Bring your own model</strong><br />Ollama and local servers first, cloud off by default. MCP tools, skills, and workflows extend the resident agent.</td>
<td width="50%" valign="top">🛡️ <strong>Permission-first</strong><br />Sensitive writes pause for explicit approval with a full preview — and a spoken “yes” can never approve them.</td>
</tr>
</table>

<p align="right">(<a href="#readme-top">back to top</a>)</p>

---

## Built With

| Layer | Choice |
|---|---|
| Runtime | Node.js 22+ (ES modules, **no required runtime dependencies** — optional WhatsApp packages only (see Prerequisites) — no build step) |
| Local AI | [Ollama](https://ollama.com/) or any OpenAI-compatible local server; cloud providers off by default |
| Windows companion | C# on .NET Framework 4.8 — WinForms tray UI + System.Speech, fully local |
| Web UI | Vanilla HTML/CSS/JS served by the built-in server |
| Extensions | MCP servers & verifier, reusable skills, scheduled workflows |
| Channels | Telegram, Discord, Slack, Matrix, WhatsApp — opt-in per channel |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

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

**Headline:** **31/31** deterministic routing · **0/28** negative misroutes · **20/20** verification scenarios correct · **4.3 ms** median fast turn.

Read these as seeded, reproducible evaluations: 4.3 ms is the deterministic fast path (no model, no microphone), and the speech rows are synthetic text — physical-microphone acceptance remains withheld below.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/benchmarks-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/benchmarks-light.svg" />
    <img src="assets/benchmarks-dark.svg" width="100%" alt="Quasnooze measured benchmark results: fast-path routing 31/31 with 0/28 wrong routes, conversation bench 60/60, verified execution 20/20 with 0 silent failures, retrieval Recall@1 0.93 / Recall@5 1.00 (MRR@5 1.00), speech commands on synthetic text — clean 100%, accented 75.0%, noisy 66.7%, numbers and names 70.0%. Synthetic corpora only; no microphone measured." />
  </picture>
</p>

<details>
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
| Full regression suite | **1772/1772 passed** | 178 test files, ~44 s | `node --test --test-concurrency=4` |

</details>

**Where Quasnooze loses today:**
- **Numbers & names in speech:** 70% on synthetic transcripts — confirm times/amounts carefully.
- **Physical Windows microphone:** still **not run** on hardware (every real-mic percentage is withheld).
- **Open-ended reasoning:** conversation bench tests the pipeline with a mock model — test `npm run brain` with your own model.

Full methodology: **[docs/RESULTS.md](docs/RESULTS.md)** · Fair comparisons: **[Compare vs ChatGPT, Copilot, Open WebUI, AnythingLLM & more](https://quasynvo.github.io/Quasnooze/compare/)**

---

<p align="right">(<a href="#readme-top">back to top</a>)</p>

---

## The Fluid Motion Voice Engine

The preview near the top of this README shows the five states — **idle, listening, processing, speaking, interrupted** — as luminous ribbons driven by live voice activity. It is a silent scripted recording: no microphone is involved, and the loop you see is the visualizer, not a live capture.

[Watch it live](https://quasynvo.github.io/Quasnooze/demo/) · [Static banner](assets/banner.svg) · [Motion & accessibility](docs/VISUALIZER.md)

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

<p align="right">(<a href="#readme-top">back to top</a>)</p>

---

## CLI quick reference

<details>
<summary><strong>Command table</strong></summary>

Use `node bin/quasnooze.js <cmd>` from a checkout (or `quasnooze <cmd>` after install):

| Command | What it does |
|---|---|
| `npm run demo` / `npm start` | Canned preview / full web panel & channels |
| `quasnooze desktop` | Native Windows voice host & tray widget |
| `quasnooze verify` / `verify-mcp` | 20-scenario read-back proof / stdio MCP verifier server |
| `quasnooze chat` / `ask "…"` | Terminal chat / one-shot question |
| `quasnooze capabilities` | Live module & maturity inventory |
| `quasnooze providers` / `tools` | Configured models / read-only tool inventory |
| `quasnooze export` / `cost` | Personal data export / recorded token-cost estimate |
| `quasnooze audit` / `support-bundle` | Local security self-check / previewable diagnostic bundle |

</details>

See [docs/USER-STATE.md](docs/USER-STATE.md) and [docs/RETENTION.md](docs/RETENTION.md) for where local data lives.

---

## Documentation

| Goal | Links |
|---|---|
| Get started | [Start here](docs/START-HERE.md) · [User guide](docs/GUIDE.md) · [Providers](docs/PROVIDERS.md) · [Channels](docs/CHANNELS.md) |
| Verify & trust | [Verified execution](docs/VERIFIED-EXECUTION.md) · [Security audit](docs/AUDIT.md) · [Results](docs/RESULTS.md) |
| Build & extend | [Tool inventory](docs/TOOL-INVENTORY.md) · [Skills](docs/SKILLS.md) · [Coding worktrees](docs/CODING-WORKTREES.md) |
| Search everything | **[Documentation Hub](https://quasynvo.github.io/Quasnooze/docs/)** · [Competitive analysis](docs/COMPETITIVE-FRONTIER.md) · [Releasing](docs/RELEASING.md) |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

---

## Roadmap

- [x] Verified execution engine — read-back verdicts instead of claimed success (`quasnooze verify`, MCP verifier)
- [x] Recovery plans with server-side receipts and verified undo/retry execution
- [x] Negation-aware voice clarification (“Not fifteen” no longer resolves to fifteen)
- [x] Versioned JS↔companion voice-provider selection contract
- [x] npm 1.0.0 published (`@quasynvo/quasnooze`) with Windows alpha installer pipeline
- [ ] Full-duplex interruptible voice: streaming STT/TTS, VAD/echo cancellation ([#400](https://github.com/Quasynvo/Quasnooze/issues/400))
- [ ] Provider audio routed through the native pipeline, per-provider end-to-end audio tests ([#402](https://github.com/Quasynvo/Quasnooze/issues/402))
- [ ] Signed Windows installer with clean-machine install testing ([#403](https://github.com/Quasynvo/Quasnooze/issues/403))
- [ ] Verified multilingual & code-switching speech — English, Indian English, Tamil, Hindi, Tanglish, Hinglish ([#405](https://github.com/Quasynvo/Quasnooze/issues/405))
- [ ] Physical-microphone acceptance pass on Windows hardware ([#410](https://github.com/Quasynvo/Quasnooze/issues/410))

See the [open issues](https://github.com/Quasynvo/Quasnooze/issues) for the full list of proposed features and known issues. Status stays **ENGINEERING_PREVIEW** until the hardware items above are actually run and recorded.

<!-- contributors:start — generated by scripts/contributors.js; do not edit by hand -->
<h2 align="center">Contributors</h2>

<p align="center"><sub>Thank you to everyone who has opened a pull request — 19 authors · 261 PRs. Avatars link to profiles; counts link to PRs.</sub></p>

<table>
<tr><td align="center" valign="top" width="14.28%"><a href="https://github.com/RANJITHROSAN17"><img src="https://github.com/RANJITHROSAN17.png?size=112" width="56" height="56" alt="RANJITHROSAN17" /><br /><sub><b>RANJITHROSAN17</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3ARANJITHROSAN17">218 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/apps/dependabot"><img src="https://avatars.githubusercontent.com/in/29110?v=4&amp;size=112" width="56" height="56" alt="Dependabot" /><br /><sub><b>Dependabot</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Adependabot%5Bbot%5D">bot · 13 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/kaitoayohama1"><img src="https://github.com/kaitoayohama1.png?size=112" width="56" height="56" alt="kaitoayohama1" /><br /><sub><b>kaitoayohama1</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Akaitoayohama1">6 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/AndreIsraelAO"><img src="https://github.com/AndreIsraelAO.png?size=112" width="56" height="56" alt="AndreIsraelAO" /><br /><sub><b>AndreIsraelAO</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3AAndreIsraelAO">4 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/Faizan-Ahmed07"><img src="https://github.com/Faizan-Ahmed07.png?size=112" width="56" height="56" alt="Faizan-Ahmed07" /><br /><sub><b>Faizan-Ahmed07</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3AFaizan-Ahmed07">2 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/jay23606"><img src="https://github.com/jay23606.png?size=112" width="56" height="56" alt="jay23606" /><br /><sub><b>jay23606</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Ajay23606">2 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/PayalChaurasia"><img src="https://github.com/PayalChaurasia.png?size=112" width="56" height="56" alt="PayalChaurasia" /><br /><sub><b>PayalChaurasia</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3APayalChaurasia">2 PRs</a></sub></td></tr>
<tr><td align="center" valign="top" width="14.28%"><a href="https://github.com/theworker02"><img src="https://github.com/theworker02.png?size=112" width="56" height="56" alt="theworker02" /><br /><sub><b>theworker02</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Atheworker02">2 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/Vamsi-2581"><img src="https://github.com/Vamsi-2581.png?size=112" width="56" height="56" alt="Vamsi-2581" /><br /><sub><b>Vamsi-2581</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3AVamsi-2581">2 PRs</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/anaydev29"><img src="https://github.com/anaydev29.png?size=112" width="56" height="56" alt="anaydev29" /><br /><sub><b>anaydev29</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Aanaydev29">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/maxlongartist"><img src="https://github.com/maxlongartist.png?size=112" width="56" height="56" alt="maxlongartist" /><br /><sub><b>maxlongartist</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Amaxlongartist">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/onlykushalll"><img src="https://github.com/onlykushalll.png?size=112" width="56" height="56" alt="onlykushalll" /><br /><sub><b>onlykushalll</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Aonlykushalll">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/Rewaskc02-lang"><img src="https://github.com/Rewaskc02-lang.png?size=112" width="56" height="56" alt="Rewaskc02-lang" /><br /><sub><b>Rewaskc02-lang</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3ARewaskc02-lang">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/riyajath-ahamed"><img src="https://github.com/riyajath-ahamed.png?size=112" width="56" height="56" alt="riyajath-ahamed" /><br /><sub><b>riyajath-ahamed</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Ariyajath-ahamed">1 PR</a></sub></td></tr>
<tr><td align="center" valign="top" width="14.28%"><a href="https://github.com/sapeya-dev"><img src="https://github.com/sapeya-dev.png?size=112" width="56" height="56" alt="sapeya-dev" /><br /><sub><b>sapeya-dev</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Asapeya-dev">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/sarthakshetty94"><img src="https://github.com/sarthakshetty94.png?size=112" width="56" height="56" alt="sarthakshetty94" /><br /><sub><b>sarthakshetty94</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Asarthakshetty94">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/ui-gaurav"><img src="https://github.com/ui-gaurav.png?size=112" width="56" height="56" alt="ui-gaurav" /><br /><sub><b>ui-gaurav</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Aui-gaurav">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/ui-manshi"><img src="https://github.com/ui-manshi.png?size=112" width="56" height="56" alt="ui-manshi" /><br /><sub><b>ui-manshi</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Aui-manshi">1 PR</a></sub></td><td align="center" valign="top" width="14.28%"><a href="https://github.com/zhll6502-glitch"><img src="https://github.com/zhll6502-glitch.png?size=112" width="56" height="56" alt="zhll6502-glitch" /><br /><sub><b>zhll6502-glitch</b></sub></a><br /><sub><a href="https://github.com/Quasynvo/Quasnooze/pulls?q=is%3Apr+author%3Azhll6502-glitch">1 PR</a></sub></td></tr>
</table>

<p align="center"><sub><a href="https://github.com/Quasynvo/Quasnooze/graphs/contributors">See the full contributor graph →</a></sub></p>
<!-- contributors:end -->

---

## Contributing

Contributions are what make open source amazing — any contribution is **greatly appreciated**.

1. Browse **[good first issues](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)** or **[help wanted](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22)** and comment before starting
2. Fork the project, create a small focused branch (`git checkout -b feature/AmazingFeature`)
3. Make your change **with tests** — check nothing with prose
4. Verify locally: `node --test --test-concurrency=4 && node scripts/audit.js && npm run bench:check`
5. Push and open a pull request

[Contributing guide](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Discussions](https://github.com/Quasynvo/Quasnooze/discussions) · [Security policy](SECURITY.md)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

---

## License

Copyright (c) 2026 Quasynvo. Open source under the **[MIT License](LICENSE)**. No CLA, no copyleft, no mandatory telemetry.

*Third-party product names (Ollama, Windows, OpenAI, Anthropic, Telegram, Discord, Slack, WhatsApp, Matrix, etc.) are trademarks of their respective owners and used referentially only.*

---

---

<p align="center">
  ⭐ Found this useful? A <a href="https://github.com/Quasynvo/Quasnooze/stargazers">star</a> helps others discover it.
</p>

<p align="center">
  Maintained by <a href="https://github.com/RANJITHROSAN17">Ranjith Rosan</a> and <a href="https://github.com/Quasynvo/Quasnooze/graphs/contributors">contributors</a> under <a href="https://github.com/Quasynvo">Quasynvo</a> · <code>ENGINEERING_PREVIEW</code>
</p>

<p align="right">(<a href="#readme-top">back to top</a>)</p>
