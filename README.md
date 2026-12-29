<a id="readme-top"></a>

<p align="center">
  <img src="https://raw.githubusercontent.com/Quasynvo/Quasnooze/main/assets/banner.png" width="100%" alt="Quasnooze — Fluid Motion Voice Engine. Your voice. Your tools. Your permission." />
</p>

<h1 align="center">Quasnooze 🌙</h1>

<p align="center"><strong>The local-first AI assistant that checks its work.</strong></p>

<p align="center">Quasnooze chats, remembers facts, manages tasks and reminders, and works with your files on your own machine.<br />It asks before making changes, and reads results back instead of trusting a tool's say-so.</p>

<p align="center">
  <a href="https://quasynvo.github.io/Quasnooze/">Website</a> ·
  <a href="https://quasynvo.github.io/Quasnooze/demo/">Live demo</a> ·
  <a href="https://quasynvo.github.io/Quasnooze/docs/">Guides</a> ·
  <a href="https://github.com/Quasynvo/Quasnooze/discussions">Discussions</a> ·
  <a href="LICENSE">MIT</a>
</p>

<p align="center">
  <a href="https://github.com/Quasynvo/Quasnooze"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Quasynvo/Quasnooze?style=flat-square&labelColor=060810&color=54e5ff" /></a> <a href="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml/badge.svg" /></a> <a href="https://www.npmjs.com/package/@quasynvo/quasnooze"><img alt="npm package version" src="https://img.shields.io/npm/v/@quasynvo/quasnooze?style=flat-square&labelColor=060810&color=54e5ff" /></a> <a href="https://www.npmjs.com/package/@quasynvo/quasnooze"><img alt="npm downloads" src="https://img.shields.io/npm/dm/@quasynvo/quasnooze?style=flat-square&labelColor=060810&color=54e5ff" /></a>
  <img alt="Node.js 22 or newer" src="https://img.shields.io/badge/Node.js-22%2B-9b87ff?style=flat-square&labelColor=060810" /> <img alt="No required runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-none%20required-52e5a4?style=flat-square&labelColor=060810" /> <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-54e5ff?style=flat-square&labelColor=060810" /></a>
</p>

<p align="center">⭐ <a href="https://github.com/Quasynvo/Quasnooze"><strong>Star Quasnooze</strong></a> if it's useful to you — a star helps others discover local-first AI that verifies its work.</p>

> **Engineering preview** · Node.js 22+ · MIT license

## Demo

<!-- DEMO RECORDING PLACEHOLDER: no screen recording of the live flow exists yet. Shot list: docs/DEMO-SHOTLIST.md — replace this block with the real GIF when recorded. -->

<p align="center">
  <img src="https://raw.githubusercontent.com/Quasynvo/Quasnooze/main/assets/quasnooze-showcase.gif" width="720" alt="Quasnooze voice-engine states: idle, listening, processing, speaking, interrupted" />
</p>

*Silent **scripted** preview of the five voice-engine states — not a recording of live speech or tool use. A recorded demo of the full flow (request → action preview → approval → Verified result) does not exist yet; see the [shot list](docs/DEMO-SHOTLIST.md). Meanwhile try the [scripted browser preview](https://quasynvo.github.io/Quasnooze/demo/) — no install, model, or microphone needed.*

<p align="center">
  <img src="https://raw.githubusercontent.com/Quasynvo/Quasnooze/main/assets/verify-demo.gif" width="720" alt="Scripted terminal: quasnooze verify injects 20 dishonest-tool faults and classifies each verdict — 20/20 correct, 0 silent wrong-successes" />
</p>

*Scripted* terminal proof of the catch: `quasnooze verify` injects 20 dishonest-tool faults (dropped writes, corrupted sums like `2+2=5`, truncated reads) and classifies every verdict — 20/20 correct, 0 silent wrong-successes. Scripted faults, real classifier; reproduce it yourself with `quasnooze verify`.

## Explore the site

The project site — [quasynvo.github.io/Quasnooze](https://quasynvo.github.io/Quasnooze/) — mirrors this repo as interactive pages, with the same numbers and the same stated limits:

| Page | What it covers |
|---|---|
| 🧭 [Use cases](https://quasynvo.github.io/Quasnooze/use-cases/) | Real local-first workflows, built from the shipped feature set |
| ⚖️ [Compare](https://quasynvo.github.io/Quasnooze/compare/) | Evidence-backed trade-offs against other AI assistants |
| 🛠️ [Developers](https://quasynvo.github.io/Quasnooze/developers/) | SDK, the verifier MCP server & CLI references |
| 🔒 [Trust](https://quasynvo.github.io/Quasnooze/trust/) | Privacy by architecture — what stays local, what is/isn't encrypted, every boundary |
| 🚀 [Releases](https://quasynvo.github.io/Quasnooze/releases/) | Milestones and shipping history, in the open |
| 🗺️ [Roadmap](https://quasynvo.github.io/Quasnooze/roadmap/) | Every capability, its status, and what is next |
| 🤝 [Community](https://quasynvo.github.io/Quasnooze/community/) | Contributors, open issues, and how to join in |
| 📚 [Guides](https://quasynvo.github.io/Quasnooze/docs/) | Searchable user & developer documentation |

Prefer hands-on? The [no-install browser demo](https://quasynvo.github.io/Quasnooze/demo/) and the landing page's local-model matcher need neither an account nor a microphone.

## Install (3 commands)

Requires [Node.js 22 or newer](https://nodejs.org/).

```bash
npm install -g @quasynvo/quasnooze
quasnooze verify
quasnooze
```

Step 2 needs no model — look for `20/20 correct · 0 silent wrong-successes`. Run `quasnooze setup` once to choose a model. Source checkout and real-model setup: [docs/OVERVIEW.md](docs/OVERVIEW.md).

**From source instead:** `git clone https://github.com/Quasynvo/Quasnooze.git && cd Quasnooze && node scripts/verify-demo.js` — zero runtime dependencies, so the checkout runs as-is; `node bin/quasnooze.js` then starts the panel.

> **Demo-mode warning:** `npm run demo` from a source checkout disables the panel key. Keep it on localhost; do not expose it to a network.

## Why Quasnooze

Most assistants report success because a tool said so. Quasnooze reads the result back and labels it:

- **Verified** — a fresh read-back agrees with what the action claimed.
- **Contradicted** — the read-back disagrees; you get a warning, not a fake "done".
- **Unverified** — no trustworthy read-back exists, so the result is labelled unverified instead of passed off as success.

In the fault-injection proof, 20/20 verification scenarios classified correctly (8 Verified, 11 Contradicted, 1 Unverified), with 0 silent wrong-successes. Example output from `quasnooze verify`:

```
write that never happened        contradicted  contradicted  ✓
sum reported wrong (2+2=5)       contradicted  contradicted  ✓
20/20 correct · 0 silent wrong-successes
```

## Features

| | |
|---|---|
| 🔒 **Approval before changes** | Anything that can change files or state shows a preview and waits for your yes. (“Save packing.txt with Passport, charger, tickets.”) |
| 🏠 **Local by default** | Ollama on your own machine and local state by default; cloud providers are opt-in only. (“Remind me to call Priya in 15 minutes.”) |
| 💾 **Memory, tasks, documents** | Remembers facts, tracks tasks and reminders, and searches your documents and past chats with citations. (“Find the travel policy in my documents.”) |
| ↩️ **Reversible file work** | Moves, renames, and trash operations are journalled, so an approved batch can be inspected and undone. |
| 🔌 **Any model, MCP too** | Local (Ollama, LM Studio, llama.cpp, vLLM) or cloud providers, switchable in config; consumes third-party MCP servers with untrusted tools approval-gated, and ships a standalone verifier MCP server (`quasnooze verify-mcp`) any agent host can call. |
| 🎙️ **Optional voice and channels** | Windows voice preview (starts muted), plus Telegram, Discord, Slack, Matrix, and WhatsApp only if you connect them. |

## How it works

```mermaid
flowchart LR
  A["You ask"] --> B{"Fast path or read-only?"}
  B -->|"yes"| C["Answer / run"]
  B -->|"no"| D["Show action preview"]
  D --> E{"You approve?"}
  E -->|"no"| F["Stop"]
  E -->|"yes"| G["Run tool"]
  G --> H["Read result back"]
  H --> I["Verified · Contradicted · Unverified"]
```

`ls`, `cat`, `grep`, `git status` and friends run straight through. Anything that can change state is classified, shows a preview, and waits for explicit approval — a spoken "yes" cannot approve a tool. Actions without a trustworthy read-back stay **Unverified**. Detail: [docs/OVERVIEW.md](docs/OVERVIEW.md).

## Privacy

- **Local by default.** The default model and storage stay on your machine. No cloud model or messaging channel is enabled unless you choose it.
- **Plaintext by default.** Personal state is plaintext by default. Optional AES-256-GCM encryption: `QUASNOOZE_ENCRYPT_AT_REST=on` (see [.env.example](.env.example)).
- **Microphone starts muted.** Native Windows speech uses local System.Speech and starts muted. Browser speech is separate and may involve your browser's provider.
- **No remote telemetry.** The telemetry preview is allowlist-only (`willSend: false`); nothing is uploaded.

## Evidence

Three strongest results. Full guarded table below; methods in [docs/RESULTS.md](docs/RESULTS.md):

- **Verification proof** — 20/20 scenarios classified correctly (8 Verified · 11 Contradicted · 1 Unverified), 0 silent wrong-successes (n=20). Reproduce: `quasnooze verify`
- **Fast-path routing** — 31/31 deterministic intents matched, 0/28 look-alikes wrongly acted on (n=59); p50 4.3 ms on the deterministic fast path only (n=50 turns). Reproduce: `node scripts/fast-path-eval.js`
- **Document retrieval** — Recall@5 1.00, MRR@5 1.00 (n=7 answerable + 3 no-answer queries). Reproduce: `node scripts/evaluate-retrieval.js`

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
| Full regression suite | **1781/1781 passed** | 179 test files, ~46 s | `node --test --test-concurrency=4` |

Repository harness results, not production benchmarks. The conversation bench uses a mock model; speech scores use synthetic text, not microphone recordings.

## Status and limitations

Quasnooze is an **engineering preview**, not a production claim. Physical-microphone acceptance is withheld — not yet run on hardware. Numbers-and-names is the weakest measured speech condition, so confirm times, amounts, and names. Tools run with your privileges, not inside an OS sandbox — approval is your control. See [open issues](https://github.com/Quasynvo/Quasnooze/issues).

## Voice and microphone setup

Windows voice is a preview that starts muted and uses local System.Speech. Physical-microphone acceptance is currently **not run**, every number withheld — a condition spoken fewer than 8 times reports `withheld`, never a percentage. Hardware numbers are quoted next to synthetic ones, never instead of them ([hardware report](docs/VOICE-HARDWARE-V1.md), `npm run desktop:voice-hardware -- --room quiet`). Full setup: [docs/OVERVIEW.md](docs/OVERVIEW.md).

**Documentation:** [Start here](docs/START-HERE.md) · [User guide](docs/GUIDE.md) · [Overview: setup, CLI, voice](docs/OVERVIEW.md) · [Results](docs/RESULTS.md) · [Windows voice](docs/DESKTOP.md) · [Providers](docs/PROVIDERS.md)

<!-- contributors:start — generated by scripts/contributors.js; do not edit by hand -->
<h2 align="center">Contributors <kbd>21</kbd></h2>

<p align="center"><sub><a href="https://github.com/Quasynvo/Quasnooze/graphs/contributors">21 PR authors · 270 pull requests opened</a></sub></p>

<table align="center" cellpadding="6" cellspacing="0">
<tr><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/RANJITHROSAN17" title="RANJITHROSAN17 — 224 PRs"><img src="https://github.com/RANJITHROSAN17.png?size=112" width="56" height="56" alt="RANJITHROSAN17" title="RANJITHROSAN17 — 224 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/apps/dependabot" title="Dependabot — 13 PRs"><img src="https://avatars.githubusercontent.com/in/29110?v=4&amp;size=112" width="56" height="56" alt="Dependabot" title="Dependabot — 13 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/kaitoayohama1" title="kaitoayohama1 — 6 PRs"><img src="https://github.com/kaitoayohama1.png?size=112" width="56" height="56" alt="kaitoayohama1" title="kaitoayohama1 — 6 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/AndreIsraelAO" title="AndreIsraelAO — 4 PRs"><img src="https://github.com/AndreIsraelAO.png?size=112" width="56" height="56" alt="AndreIsraelAO" title="AndreIsraelAO — 4 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/jay23606" title="jay23606 — 3 PRs"><img src="https://github.com/jay23606.png?size=112" width="56" height="56" alt="jay23606" title="jay23606 — 3 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/Faizan-Ahmed07" title="Faizan-Ahmed07 — 2 PRs"><img src="https://github.com/Faizan-Ahmed07.png?size=112" width="56" height="56" alt="Faizan-Ahmed07" title="Faizan-Ahmed07 — 2 PRs" hspace="4" style="border-radius:50%;" /></a></td></tr>
<tr><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/PayalChaurasia" title="PayalChaurasia — 2 PRs"><img src="https://github.com/PayalChaurasia.png?size=112" width="56" height="56" alt="PayalChaurasia" title="PayalChaurasia — 2 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/theworker02" title="theworker02 — 2 PRs"><img src="https://github.com/theworker02.png?size=112" width="56" height="56" alt="theworker02" title="theworker02 — 2 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/Vamsi-2581" title="Vamsi-2581 — 2 PRs"><img src="https://github.com/Vamsi-2581.png?size=112" width="56" height="56" alt="Vamsi-2581" title="Vamsi-2581 — 2 PRs" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/anaydev29" title="anaydev29 — 1 PR"><img src="https://github.com/anaydev29.png?size=112" width="56" height="56" alt="anaydev29" title="anaydev29 — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/Hongchen11" title="Hongchen11 — 1 PR"><img src="https://github.com/Hongchen11.png?size=112" width="56" height="56" alt="Hongchen11" title="Hongchen11 — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/maxlongartist" title="maxlongartist — 1 PR"><img src="https://github.com/maxlongartist.png?size=112" width="56" height="56" alt="maxlongartist" title="maxlongartist — 1 PR" hspace="4" style="border-radius:50%;" /></a></td></tr>
<tr><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/onlykushalll" title="onlykushalll — 1 PR"><img src="https://github.com/onlykushalll.png?size=112" width="56" height="56" alt="onlykushalll" title="onlykushalll — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/Rewaskc02-lang" title="Rewaskc02-lang — 1 PR"><img src="https://github.com/Rewaskc02-lang.png?size=112" width="56" height="56" alt="Rewaskc02-lang" title="Rewaskc02-lang — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/riyajath-ahamed" title="riyajath-ahamed — 1 PR"><img src="https://github.com/riyajath-ahamed.png?size=112" width="56" height="56" alt="riyajath-ahamed" title="riyajath-ahamed — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/sapeya-dev" title="sapeya-dev — 1 PR"><img src="https://github.com/sapeya-dev.png?size=112" width="56" height="56" alt="sapeya-dev" title="sapeya-dev — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/sarthakshetty94" title="sarthakshetty94 — 1 PR"><img src="https://github.com/sarthakshetty94.png?size=112" width="56" height="56" alt="sarthakshetty94" title="sarthakshetty94 — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/techkayacodes" title="techkayacodes — 1 PR"><img src="https://github.com/techkayacodes.png?size=112" width="56" height="56" alt="techkayacodes" title="techkayacodes — 1 PR" hspace="4" style="border-radius:50%;" /></a></td></tr>
<tr><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/ui-gaurav" title="ui-gaurav — 1 PR"><img src="https://github.com/ui-gaurav.png?size=112" width="56" height="56" alt="ui-gaurav" title="ui-gaurav — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/ui-manshi" title="ui-manshi — 1 PR"><img src="https://github.com/ui-manshi.png?size=112" width="56" height="56" alt="ui-manshi" title="ui-manshi — 1 PR" hspace="4" style="border-radius:50%;" /></a></td><td align="center" valign="middle" width="16.67%" cellpadding="6"><a href="https://github.com/zhll6502-glitch" title="zhll6502-glitch — 1 PR"><img src="https://github.com/zhll6502-glitch.png?size=112" width="56" height="56" alt="zhll6502-glitch" title="zhll6502-glitch — 1 PR" hspace="4" style="border-radius:50%;" /></a></td></tr>
</table>

<p align="center"><sub><a href="https://github.com/Quasynvo/Quasnooze/graphs/contributors">Full contributor graph →</a> · <a href="#contributing">Contribute →</a></sub></p>
<!-- contributors:end -->

## Community

Questions, setup help, ideas, and show-and-tell live in [GitHub Discussions](https://github.com/Quasynvo/Quasnooze/discussions). Reproducible bugs and concrete features go through the [issue templates](https://github.com/Quasynvo/Quasnooze/issues/new/choose); releases are announced to repo watchers and on the [site](https://quasynvo.github.io/Quasnooze/releases/).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md), pick a [good first issue](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22), and check recent comments before starting. Before opening a PR, run `node --test --test-concurrency=4`, `npm run audit`, and `npm run bench:check`.

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Ranjith Rosan.

<p align="right">(<a href="#readme-top">Back to top</a>)</p>
