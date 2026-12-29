<a id="readme-top"></a>

<p align="center">
  <img src="https://raw.githubusercontent.com/Quasynvo/Quasnooze/main/assets/banner.png" width="100%" alt="Quasnooze — a local-first personal AI assistant. Fluid Motion Voice Engine banner: three luminous ribbons circling a central signal mark on a dark field." />
</p>

# Quasnooze

**A local-first personal AI assistant for conversation, memory, files, and reminders—with tools that check its work.**

Quasnooze uses a local [Ollama](https://ollama.com/) model by default, asks for approval before changes, and reads supported actions back instead of treating a tool's success response as proof. Cloud providers and messaging channels are separate, opt-in choices.

The Node.js app runs on Windows, macOS, and Linux; the native voice companion is Windows-only.

> **Engineering preview** · Node.js 22+ · MIT license

<p align="center">
  <a href="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://www.npmjs.com/package/@quasynvo/quasnooze"><img alt="npm package version" src="https://img.shields.io/npm/v/@quasynvo/quasnooze?style=flat-square&labelColor=060810&color=54e5ff" /></a>
  <img alt="Node.js 22 or newer" src="https://img.shields.io/badge/Node.js-22%2B-9b87ff?style=flat-square&labelColor=060810" />
  <img alt="No required runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-none%20required-52e5a4?style=flat-square&labelColor=060810" />
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-54e5ff?style=flat-square&labelColor=060810" /></a>
</p>

<p align="center">
  <strong><a href="https://quasynvo.github.io/Quasnooze/demo/">Try the scripted demo</a></strong> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#benchmarks">Evidence</a> ·
  <a href="#documentation">Documentation</a>
  <br />
  <sub><a href="https://quasynvo.github.io/Quasnooze/">Project website</a> · <a href="https://github.com/Quasynvo/Quasnooze/issues/new?labels=bug">Report a bug</a> · <a href="https://github.com/Quasynvo/Quasnooze/issues/new?labels=enhancement">Request a feature</a></sub>
</p>

<p align="center">
  <a href="https://quasynvo.github.io/Quasnooze/demo/"><img src="https://raw.githubusercontent.com/Quasynvo/Quasnooze/main/assets/quasnooze-showcase.gif" width="100%" alt="Quasnooze Fluid Motion Voice Engine: luminous interference ribbons transition through idle, listening, processing, speaking and interrupted states. Silent scripted preview." /></a>
</p>

*Silent scripted preview of the five voice-engine states. No microphone, model, or tool execution is involved.* [Open the live demo](https://quasynvo.github.io/Quasnooze/demo/)

## Quick start

**Just looking?** Open the [scripted browser preview](https://quasynvo.github.io/Quasnooze/demo/) — no installation, model, microphone, or tool execution.

### Install and verify with npm

Requires [Node.js 22 or newer](https://nodejs.org/). The package has **no required runtime dependencies**; `@whiskeysockets/baileys` and `qrcode-terminal` are optional integrations for WhatsApp and terminal QR codes.

```bash
npm install -g @quasynvo/quasnooze
quasnooze verify
quasnooze setup
quasnooze
```

`quasnooze verify` needs no model. Look for `20/20 correct · 0 silent wrong-successes` in its output; latency is printed afterward. `quasnooze setup` is the guided configuration, and the final command starts the local web panel.

### Run from a source checkout

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
npm install
npm run demo
```

Open [http://localhost:7777](http://localhost:7777). The demo uses a mock brain, so no model or API key is required. **Demo mode disables the panel key: keep it on localhost and do not expose it to a network.**

To run the verification proof without starting the panel:

```bash
node scripts/verify-demo.js
```

### Connect a real local model

With [Ollama](https://ollama.com/) installed and running, choose a model and configure the assistant:

```bash
ollama pull qwen3:4b
npm run setup
npm run doctor
npm start
```

Open [http://localhost:7777](http://localhost:7777). The default provider is Ollama; another local server or an explicitly selected cloud preset can be configured in [Setup and providers](docs/PROVIDERS.md). A cloud preset sends conversation history to that provider.

For npm users, run `quasnooze setup`, `quasnooze doctor`, and `quasnooze` instead of the npm scripts. Native Windows voice is available through `quasnooze desktop` (or `npm run desktop` from a checkout); see [Voice and microphone setup](#voice-and-microphone-setup).

## Features

Try “Remind me to call Priya in 15 minutes,” “Find the travel policy in my documents,” or “Save `packing.txt` with Passport, charger, tickets.”

| Capability | What Quasnooze does |
|---|---|
| **Local-by-default reasoning** | Uses Ollama locally by default, with other local servers and optional cloud presets available through the provider configuration. |
| **Permission-gated tools** | Classifies commands and shows a bounded preview before approval for actions that can change state; blocked commands do not run. |
| **Read-back verification** | Labels supported actions **Verified**, **Contradicted**, or **Unverified** using an independent read-back where one is defined. |
| **Personal routines** | Remembers facts, manages tasks and reminders, searches saved conversations and documents, and keeps local state on your machine. |
| **Reversible file work** | Journals supported file moves, renames, and trash operations so approved batches can be inspected and undone. |
| **Voice and channels** | Provides a native Windows speech preview that starts muted, plus opt-in Telegram, Discord, Slack, Matrix, and WhatsApp channels. |
| **Extensibility** | Supports MCP tools, owner-approved skills, macros, and scheduled workflows without requiring a build step. |

See the [user guide](docs/GUIDE.md) for examples and the [tool inventory](docs/TOOL-INVENTORY.md) for the capabilities and their trust boundaries.

## How it works

1. **Route.** Deterministic fast paths handle selected time, arithmetic, memory, task, and reminder intents without a model call. Other requests go to the configured model.
2. **Approve.** `ls`, `cat`, `grep`, `git status` and friends run straight through. Actions that can change state are classified; those allowed to proceed show a bounded preview and wait for explicit approval. Blocked commands never run, and a spoken “yes” cannot approve a tool. See [action previews](docs/ACTION-PREVIEWS.md).
3. **Verify.** For supported actions, Quasnooze reads state back and labels the result before reporting success. Actions without a trustworthy read-back remain **Unverified**.

| Verdict | Meaning |
|---|---|
| **Verified** | A fresh read-back agrees with what the action claimed. |
| **Contradicted** | The read-back disagrees with the claim; Quasnooze surfaces a warning instead of a fake “done”. |
| **Unverified** | No trustworthy read-back is available, so inspect the result before relying on it. |

The [verifier lab](https://quasynvo.github.io/Quasnooze/demo/verify.html) demonstrates the three states. The standalone [MCP verifier](docs/VERIFIED-EXECUTION.md) can also be used by another MCP-compatible client:

```json
{
  "mcpServers": {
    "quasnooze-verifier": {
      "command": "quasnooze",
      "args": ["verify-mcp"]
    }
  }
}
```

Verification is not a sandbox: tools run with your privileges, and approval remains your control.

## Privacy and data

| Area | Boundary |
|---|---|
| **Default model and storage** | Local Ollama and local state are the default path. No cloud model or messaging channel is enabled implicitly. |
| **Cloud and external integrations** | Cloud providers, web tools, browser speech, and messaging channels have separate opt-in boundaries; their providers' terms apply. |
| **Microphone** | Native Windows speech starts muted and uses local System.Speech. Browser speech is separate and may involve the browser vendor. |
| **Telemetry** | Quasnooze writes local operational metadata. Its telemetry preview is allowlist-only with `willSend: false`; there is no remote telemetry upload. |
| **Encryption at rest** | Personal state is plaintext by default. Optional AES-256-GCM encryption is available with `QUASNOOZE_ENCRYPT_AT_REST=on`; follow [.env.example](.env.example) for key handling and migration. |

State locations, backups, retention, and export behavior are documented in [User state](docs/USER-STATE.md) and [Retention](docs/RETENTION.md). Tools are not an OS sandbox. For vulnerability reports, use the [private security policy](SECURITY.md).

## Benchmarks

These are repository harness results with sample sizes and reproduction commands, not universal model, hardware, or production benchmarks. Full methods and limitations are in [docs/RESULTS.md](docs/RESULTS.md).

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
| Full regression suite | **1770/1770 passed** | 178 test files, ~46 s | `node --test --test-concurrency=4` |

The conversation bench uses a mock model for its pipeline tests; it does not measure model intelligence. Speech scores use synthetic text hypotheses, not physical microphone recordings. Numbers and names are the weakest measured speech condition, so confirm times, amounts, and names carefully.

## Voice and microphone setup

The animation above is a silent scripted preview, not a recording of live speech. The [motion and accessibility contract](docs/VISUALIZER.md) explains what the visualizer does and does not represent.

### Native Windows speech (preview)

The native companion requires Windows with PowerShell 5.1, .NET Framework 4.8, WinForms/System.Speech, and a compatible English desktop speech recognizer.

- It starts **muted**. Choose **Talk locally** or explicitly enable **Hey Quasnooze**, then wait for **LISTENING**.
- **Mute** releases recognition. **Stop voice** stops speech; it does not cancel a running tool.
- Recognition and synthesis use local Windows speech services, with no silent cloud fallback. Browser microphone features are separate.

Read [Windows setup](docs/DESKTOP.md) and [voice privacy](docs/VOICE.md) before enabling it.

### Hardware acceptance

Physical-microphone acceptance is currently **not run**, every number withheld until a real machine records a session.

The separate [hardware report](docs/VOICE-HARDWARE-V1.md) covers quiet and noisy rooms, wake-word ambient audio, mute/release, and accessibility checks. Any condition spoken fewer than 8 times reports `withheld`, never a percentage. Hardware numbers are quoted next to synthetic ones, never instead of them.

```powershell
npm run desktop:voice-hardware -- --room quiet
npm run desktop:voice-hardware -- --room kitchen-noise --wake 60
npm run speech:hardware
```

The last command scores an existing capture; it does not open a microphone by itself.

## CLI quick reference

From a checkout, use `node bin/quasnooze.js <command>`; after installation, use `quasnooze <command>`. Run `quasnooze --help` for the complete list.

| Command | Purpose |
|---|---|
| `quasnooze` / `quasnooze start` | Start the local web panel and configured channels. |
| `quasnooze demo` | Start the panel with a mock brain. |
| `quasnooze verify` / `quasnooze verify-mcp` | Run the fault-injection proof / start the stdio MCP verifier. |
| `quasnooze chat` / `quasnooze ask "…"` | Terminal chat / one-shot question. |
| `quasnooze setup` / `quasnooze doctor` / `quasnooze health` | Guided setup / configuration checks / readiness report. |
| `quasnooze providers` / `quasnooze tools` | Inspect model presets / inspect the read-only tool inventory. |
| `quasnooze export` / `quasnooze cost` | Export personal data / estimate recorded token cost locally. |
| `quasnooze storage` / `quasnooze retention-plan` | Inspect local state / preview retention metadata without deleting data. |
| `quasnooze audit` / `quasnooze support-bundle` | Run adversarial checks / preview a diagnostic bundle without uploading it. |
| `quasnooze desktop` | Start the native Windows voice host and tray widget. |

Advanced commands including `sync-bundle`, `migrate-state`, `service`, `supervise`, `skills`, `scout`, and `capabilities` are also available; see `--help` and the [command-line guide](docs/GUIDE.md#command-line).

## Documentation

| I want to… | Read |
|---|---|
| Get oriented | [Start here](docs/START-HERE.md) · [User guide](docs/GUIDE.md) |
| Configure models and channels | [Providers](docs/PROVIDERS.md) · [Channels](docs/CHANNELS.md) |
| Understand verification and trust | [Verified execution](docs/VERIFIED-EXECUTION.md) · [Security audit](docs/AUDIT.md) · [Security policy](SECURITY.md) |
| Inspect or move my data | [User state](docs/USER-STATE.md) · [Retention](docs/RETENTION.md) |
| Extend the assistant | [Tool inventory](docs/TOOL-INVENTORY.md) · [Skills](docs/SKILLS.md) |
| Reproduce the evidence | [Results](docs/RESULTS.md) · [Fast-path evaluation](docs/FAST-PATH-EVAL.md) |

## Status and limitations

Quasnooze is an **engineering preview**, not a claim of production readiness. The published evidence does not include live Ollama inference or physical Windows microphone acceptance. Tools run with your privileges rather than inside an OS sandbox, and optional encryption is off by default. See the [open issues](https://github.com/Quasynvo/Quasnooze/issues) for current work and known gaps.

<!-- contributors:start — generated by scripts/contributors.js; do not edit by hand -->
<p align="center"><sub>Thanks to <a href="https://github.com/Quasynvo/Quasnooze/graphs/contributors">20 PR authors across 264 pull requests</a>. <a href="#contributing">Contribute →</a></sub></p>
<!-- contributors:end -->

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

Contributions are welcome, especially documentation, tests, accessibility, and fixes that make the approval and verification boundaries stronger.

1. Read [CONTRIBUTING.md](CONTRIBUTING.md) and browse [good first issues](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Check recent comments before starting.
2. Fork the repository, create a focused branch, and make the change with tests where behavior changes.
3. Run `node --test --test-concurrency=4`, `npm run audit`, and `npm run bench:check`.
4. Push your branch and open a pull request. First-time contributor workflows may wait for maintainer approval; this is expected.

See the [contributor guide](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md), [discussions](https://github.com/Quasynvo/Quasnooze/discussions), and [security policy](SECURITY.md).

## License

Copyright (c) 2026 Ranjith Rosan. Released under the [MIT License](LICENSE).

Maintained by [Ranjith Rosan](https://github.com/RANJITHROSAN17) and the [contributors](https://github.com/Quasynvo/Quasnooze/graphs/contributors) under [Quasynvo](https://github.com/Quasynvo).

<p align="right">(<a href="#readme-top">Back to top</a>)</p>
