<p align="center"><img src="assets/mark.svg" width="76" alt="" /></p>
<h1 align="center">Quasnooze</h1>
<p align="center">
  <strong>A local AI assistant that checks its work.</strong><br>
  Search your files, set reminders and review sensitive changes before they happen.<br>
  Run on Windows, macOS or Linux with a local model and no cloud account.
</p>

<p align="center">
  <a href="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/Quasynvo/Quasnooze/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-6ee7f9?style=flat-square&labelColor=080d19" /></a>
  <img alt="Node.js 22 or newer" src="https://img.shields.io/badge/Node.js-22%2B-a78bfa?style=flat-square&labelColor=080d19" />
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime%20deps-0-34d399?style=flat-square&labelColor=080d19" />
</p>

<p align="center">
  <strong><a href="#quick-start">Run locally</a></strong> ·
  <a href="https://quasynvo.github.io/Quasnooze/demo/">Preview the interface</a> ·
  <a href="#performance">Test results</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="#contributing">Contribute</a>
</p>

> **“Save a file called `packing.txt` containing ‘Passport, charger, tickets’.”**

Quasnooze shows the proposed write. Choose **Allow once** or **Deny**. If you approve, it reads the file back and compares the bytes with what it tried to write. The reply tells you what the check found.

| Verdict | What it means for your file |
|---|---|
| **Verified** | The saved contents match the proposed write. |
| **Contradicted** | The evidence conflicts with the tool’s claim. You see a warning. |
| **Unverified** | Quasnooze couldn’t reliably check the result. Inspect the file before relying on it. |

[See which actions support verification](docs/VERIFIED-EXECUTION.md) · [Inspect the fault tests](test/verify.test.js)

<p align="center"><img src="assets/verify-demo.gif" width="760" alt="Terminal recording of quasnooze verify: twenty injected tool faults each receive their correct read-back verdict — verified in green, contradicted in red, unverified in amber — ending with 20/20 correct and 0 silent wrong-successes." /></p>

*`quasnooze verify`, at real speed but for the typing: no model, no network, ten seconds.*

## Quick start

**Just looking?** [Open the scripted preview](https://quasynvo.github.io/Quasnooze/demo/) in your browser. It uses no model, tools or microphone.

**Try the panel on your computer** with Git and [Node.js 22+](https://nodejs.org/). The core uses the Node standard library. No build step or `npm install` is required.

```bash
git clone https://github.com/Quasynvo/Quasnooze.git
cd Quasnooze
npm run demo
```

Open the URL printed in the terminal. Try **“What time is it?”** to exercise a built-in command. Free-form replies are scripted in this mode. Stop with Ctrl+C.

**Want proof it checks its work — in ten seconds, no model needed?**

```bash
node scripts/verify-demo.js   # after install, the same proof is: quasnooze verify
```

It injects 20 tool claims that lie — a file that “was written” but wasn’t, `2+2` reported as `5`, a task that never landed — and prints the read-back verdict for each: **20/20 correct, 0 silent wrong-successes**. That table is the product in miniature.

> [!IMPORTANT]
> Demo mode disables the panel key. Keep it on localhost and review tool requests carefully. Tools can affect real files.

## Install

### Use a local model

From the same checkout, start [Ollama](https://ollama.com/) and run the following commands. Setup recommends a model for your machine and can download it with your approval. Choose a small workspace folder for your first session.

```bash
npm run setup     # Choose Ollama, a model, workspace and access key
npm run doctor    # Check local configuration and model availability
npm run brain     # Test the configured model and tool calling
npm start         # Start the web panel and configured channels
```

Open the printed panel URL, normally http://localhost:7777. Try the packing list example above in a fresh folder. Check the proposed path before approving, then open the file yourself to compare.

<details>
<summary><strong>Setup help and other ways to run</strong></summary>

- **Ollama unreachable?** Start the Ollama app or run `ollama serve` in another terminal. Run `ollama list` to check installed models, then repeat `npm run doctor`.
- **Prefer another model?** See [local servers and optional cloud providers](docs/PROVIDERS.md).
- **Windows voice** starts muted with `npm run desktop`. See [microphone setup](#voice-and-microphone-setup).
- **Distribution** — `@quasynvo/quasnooze` is published on npm (v1.0.0+): `npm i -g @quasynvo/quasnooze`, then `quasnooze verify` runs the fault-injection proof with no model needed — or use the source checkout above. The [Windows alpha](installer/windows/ALPHA-NOTICE.txt) is unsigned; see [releasing](docs/RELEASING.md) for how releases are published.
- **Upgrading?** See [saved data and migration](docs/USER-STATE.md) and [compatibility with earlier names](docs/REBRANDING.md).

</details>

## Features

| Try asking | What to look for |
|---|---|
| “Find the travel policy in my documents.” | [Local search](docs/RETRIEVAL-EVALUATION.md) returns passages you can check against the source. |
| “Remind me to call Priya in 15 minutes.” | Quasnooze checks the saved reminder. Delivery still depends on the assistant running. |
| “Add a task to renew the domain.” | It checks the new entry against your task list. |
| “Remember that my parking bay is 12.” | You can [recall or forget](docs/MEMORY.md) the saved fact. |
| “ippo mani enna” · “20 nimishathula amma va call panna remind pannu” | Tamil/Hindi deterministic turns (native script and Tanglish/Hinglish) skip the model too — ambiguous phrasings still fall through. |
| “Tidy my downloads.” | Review the proposed moves together. Use `list_recent_changes` to inspect the journal and `undo_last` to reverse a batch. |

Use the [web panel or CLI](#surfaces-and-cli), the Windows companion, or connect [Telegram, Discord, Slack, Matrix or WhatsApp](docs/CHANNELS.md). You can also [add tools through MCP](docs/TOOL-INVENTORY.md).

## How it works

1. **Route the request.** Five [built-in intents](docs/FAST-PATH-EVAL.md) cover time, arithmetic, memory, tasks and reminders — in English and in Tamil/Hindi (native script and Tanglish/Hinglish). Other requests go to your configured model.
2. **Check permissions.** Read-only commands such as `ls`, `cat`, `grep`, `git status` and friends run straight through. Low-risk personal actions like adding a task can also run immediately. By default, sensitive actions require an [explicit approval](docs/ACTION-PREVIEWS.md) or are blocked. A spoken “yes” cannot approve them.
3. **Check the outcome.** For supported actions, Quasnooze compares the tool’s claim with a fresh read of the result. This check covers the action itself. You still need to judge the quality of a generated answer.

**Use the checker in other agents, too.** `quasnooze verify-mcp` is a standalone MCP server (stdio, zero dependencies) that lets any MCP-compatible agent ask for an independent verdict — *verified*, *contradicted*, or *unverified* — on a claimed file write, calculation, task, reminder, or fact, without running Quasnooze itself:

```json
{
  "mcpServers": {
    "quasnooze-verifier": { "command": "quasnooze", "args": ["verify-mcp"] }
  }
}
```

See [verified execution](docs/VERIFIED-EXECUTION.md) for the semantics.

<details>
<summary><strong>Tools, permissions and recovery</strong></summary>

- [Tool inventory](docs/TOOL-INVENTORY.md) and [configuration preflight](docs/CONFIG-SCAN.md) let you inspect capabilities before running tools.
- File moves stay within a workspace root. Trash moves items to `.quasnooze-trash`. The journal supports undo even for a partially applied batch.
- Windows screen actions require a fresh approval for the selected target. Clipboard reads and writes ask each time. Set `QUASNOOZE_CLIPBOARD=off` to disable them.
- Explore [voice macros](docs/GUIDE.md#voice-macros--shortcuts-you-write-once), [coding worktrees](docs/CODING-WORKTREES.md) and the [control plane](docs/CONTROL-PLANE.md).

</details>

## Privacy and data boundaries

| Feature | Where the data goes |
|---|---|
| Local model and storage | With local Ollama, reasoning runs on your machine. Memory, tasks and reminders use [local storage](docs/USER-STATE.md). |
| Cloud models, web search and messaging | Enable these separately. Each sends relevant data to its provider. Check [provider settings](docs/PROVIDERS.md) and [channel boundaries](docs/CHANNELS.md) before sharing private content. |
| Microphone | Starts muted. Native Windows speech runs locally. Browser speech recognition may send audio to the browser vendor. The visualizer’s audio analysis stays in the page. |
| Support bundle | Preview the contents before saving. You decide whether to share the file. |

[Retention controls](docs/RETENTION.md) · [Voice privacy](docs/VOICE.md) · [Report a security concern privately](SECURITY.md)

## Performance

The project’s verifier caught **20 of 20 injected faults** in its test fixtures. Run `node --test test/verify.test.js` to inspect those cases without downloading a model. These results describe the included examples. They do not estimate success on unfamiliar tasks.

<details>
<summary><strong>Recorded benchmarks, sample sizes and reproduction commands</strong></summary>

<img src="assets/results.svg" width="100%" alt="Bar chart of measured results: fast-path routing 31 of 31, conversation bench 60 of 60, verified execution 20 of 20, retrieval Recall@5 100%, speech command accuracy 100% clean, 75% accented, 66.7% noisy, 70.0% numbers-and-names (synthetic text, no microphone)" />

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

[Methods and recorded results](docs/RESULTS.md) · [Conversation fixtures](docs/CONVERSATION-BENCH.md)

</details>

### Where Quasnooze loses

- **Names and numbers.** The router handled 70% of the synthetic names-and-numbers examples correctly. Confirm important details, especially times and quantities.
- **Voice in real rooms.** The synthetic speech suite starts with text. [Windows microphone testing](docs/VOICE-HARDWARE-V1.md) is still pending.
- **Open-ended reasoning.** The conversation suite uses recorded examples and a mock model. Try `npm run brain` with your own model before relying on it.

## The Fluid Motion Voice Engine

<p align="center">
  <a href="https://quasynvo.github.io/Quasnooze/demo/"><img src="assets/quasnooze-showcase.gif" width="100%" alt="Quasnooze Fluid Motion Voice Engine: luminous interference ribbons transition through idle, listening, processing, speaking and interrupted states. Silent scripted preview." /></a>
</p>

*Silent scripted preview of the five voice states.* [Static image](assets/banner.svg) · [Explore the preview](https://quasynvo.github.io/Quasnooze/demo/) · [Motion and accessibility](docs/VISUALIZER.md)

Open `/visualizer.html` on your local server to explore the states. Select **Enable microphone** for local frequency analysis. The visualizer releases the microphone when the page is hidden. It does not transcribe audio or measure model progress.

Windows hardware acceptance is currently **not run**, every number withheld until a real machine records a session.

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
npm run speech:hardware                                         # print the hardware report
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

From a checkout, use `node bin/quasnooze.js` in place of `quasnooze` below.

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

## Build and verify

```bash
node --test --test-concurrency=4   # Run the regression suite
node scripts/audit.js              # Check local safeguards
npm run health                     # Inspect this installation
npm run bench:check                # Compare with committed baselines
```

See the [validation record](docs/brand/VALIDATION.md) and [runtime support](docs/SUPPORT.md) for platform details.

## Documentation

| I want to… | Start here |
|---|---|
| Use Quasnooze | [First session](docs/START-HERE.md) · [User guide](docs/GUIDE.md) · [Providers](docs/PROVIDERS.md) · [Channels](docs/CHANNELS.md) |
| Understand a result | [Verified execution](docs/VERIFIED-EXECUTION.md) · [Search evaluation](docs/RETRIEVAL-EVALUATION.md) · [Benchmarks](docs/RESULTS.md) |
| Automate work | [Skills](docs/SKILLS.md) · [Scheduled briefings](docs/SCOUT.md) · [Repository tickets](docs/TRACKER.md) |
| Explore development | [Roadmap](docs/ROADMAP-PROPOSED.md) · [Competitive analysis](docs/COMPETITIVE-FRONTIER.md) · [Releases](docs/RELEASE.md) |

## Contributing

**First contribution?** Browse [good first issues](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or [all help wanted](https://github.com/Quasynvo/Quasnooze/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22). Comment on a task before starting so others know you’re working on it.

Read the [contribution guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). Include a focused test, run `npm run verify` and describe how you checked the change. For a bug report, share a minimal example with private data removed.

[Ask a question](https://github.com/Quasynvo/Quasnooze/discussions) · [Report a bug](https://github.com/Quasynvo/Quasnooze/issues/new/choose) · [How PR metrics work](docs/PR-AREA-METRICS.md)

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

**Can I use it offline?** Yes. Once your local model is installed, you can use it with local tools and memory offline. Cloud models, web search and messaging require a connection.

**Can I use text only?** Yes. The panel and terminal work without microphone access.

**Can I see what changed?** Review file moves with `list_recent_changes`. For individual tool results, see [the three verification states](docs/VERIFIED-EXECUTION.md).

---

Maintained by **[Ranjith Rosan](https://github.com/RANJITHROSAN17)** and the
[open-source contributors](https://github.com/Quasynvo/Quasnooze/graphs/contributors), under
**[Quasynvo](https://github.com/Quasynvo)**. Previous attribution is preserved.
[MIT license](LICENSE).
