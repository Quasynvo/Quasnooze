# Quasnooze Competitive Frontier & Evidence-Based Product Report (Phase 9)

**Research date:** `2026-12-26` · **Baseline commit:** `3354e66` (PR #275 merged)  
**Overall maturity:** `ENGINEERING_PREVIEW` (`productionReady: false`) — prepared for controlled internal testing, **not** general availability.

> **Evidence discipline:** Every competitor entry below distinguishes:
> - **Officially documented** (`DOC`) — stated in vendor/repo docs or release notes fetched/searched on `2026-12-26`
> - **Independently observed** (`OBS`) — reported by independent 2026 comparisons citing official releases
> - **Benchmarked** (`BENCH`) — executed hands-on on identical hardware (none of the external competitors have been hands-on benchmarked in this sandbox yet → marked `NOT_RUN`)
> - **Unknown** (`UNK`) — not established from retrieved sources

No arbitrary weighted scores, invented limitations, or unverified superiority claims are used.

---

## 1. Phase 9A — Current Competitive Product Research (14 Products)

| Product | Version / Date | Platforms | Pricing / License | Offline & Local Models | Key Strengths (`DOC`/`OBS`) | Known Limits / Gaps vs Quasnooze Focus | Sources |
|---|---|---|---|---|---|---|---|
| **Microsoft Copilot** | Ignite Nov 2026 preview | Windows 11 / Web / M365 | Free tier; paid Copilot plans | Local file actions & local models announced "coming soon" for Copilot+ PCs (`OBS`) | Deep OS/M365 integration | Cloud-first today; local-first action receipts & offline mode unshipped | [jarvis.institute](https://jarvis.institute/blog/best-ai-assistant-for-windows-desktop/) |
| **Microsoft Power Automate Desktop** | Jun 2026 public preview | Windows 10/11 | Included basic tier; paid M365/RPA plans | Connects to local OpenAI-compatible APIs (Ollama, vLLM, LM Studio) (`DOC`) | Mature enterprise desktop RPA & flow designer | Heavy enterprise UI; not a conversational local voice/doc/undo assistant | [MC1391881](https://mc.merill.net/message/MC1391881) |
| **ChatGPT Desktop** | Dec 2026 desktop app | Windows, macOS | Free tier; paid Plus/Pro/Team | Cloud-only model inference (`OBS`) | Best-in-class conversational voice & Codex dev tooling (`OBS`) | Cloud-only, no offline mode, no local-only memory guarantee | [jarvis.institute](https://jarvis.institute/blog/best-ai-assistant-for-windows-desktop/) |
| **Claude Desktop** | Dec 2026 (+ MCP 2.4.0) | Windows, macOS | Free tier; Pro $20/mo (`$17/mo` annual) | Cloud-only LLM; local tools via MCP filesystem extension (`DOC`/`OBS`) | Strong MCP extension ecosystem & Cowork computer use | Cloud-only inference; MCP filesystem server lacks built-in SHA-256 plan undo | [jarvis.institute](https://jarvis.institute/blog/best-ai-assistant-for-windows-desktop/), [better-design](https://better-design.com/blog/filesystem-mcp) |
| **Open Interpreter** | `rust-v0.0.71` (Dec 7, 2026) | Windows, macOS, Linux, CLI | Apache-2.0 free; API costs separate | Rewritten Rust Codex-CLI fork; local via OpenAI-compatible server; default archive omits `llama-server` (`DOC`) | Native OS sandboxing & approval policy; diff/session resume | Terminal coding agent — not a consumer desktop voice/organizer/workflow UI | [releases](https://github.com/openinterpreter/openinterpreter/releases), [hivebook](https://hivebook.wiki/wiki/open-interpreter-local-natural-language-code-execution) |
| **OpenClaw** | 2026 active ecosystem | Cross-platform gateway + HA bridges | Open-source | Connects to configurable model gateways (`DOC`) | Broad chat-channel & Home Assistant Assist bridge reach | Prose skills & gateway setup complexity; less focused on Windows file org/undo | [OpenClaw HA](https://github.com/techartdev/OpenClawHomeAssistantIntegration) |
| **Open WebUI** | Core `v0.13.5` / Desktop `v0.1.4` (Nov 2026) | Docker/Python + Win/macOS/Linux desktop | Open WebUI License (branding clause >50 users) | Connects to Ollama & OpenAI-compatible servers (`DOC`) | Rich RAG/chat web UI for households & teams; no message telemetry | Update checks sent by default; not focused on reversible file ops/workflows | [atomicagent](https://atomicagent.io/compare/lm-studio-alternatives/), [vdf.ai](https://vdf.ai/blog/best-local-llm-apps/) |
| **AnythingLLM Desktop** | `v1.20.0` (Nov 17, 2026) | Windows, macOS, Linux, Docker | MIT (free desktop; paid Pro/Cloud) | Ollama, LM Studio, or cloud models (`DOC`) | Strong document RAG, built-in agents, cron tasks, no-code agent builder | Anonymous telemetry on by default (opt-out) (`DOC`); no SHA-256 file org undo | [atomicagent](https://atomicagent.io/compare/lm-studio-alternatives/), [vdf.ai](https://vdf.ai/blog/best-local-llm-apps/) |
| **LM Studio** | `0.4.30` (Dec 2026) | Windows, macOS, Linux | Proprietary free for home & work | Built-in model browser, `llama.cpp`, local server `:1234`, MCP host (`DOC`) | Best local model discovery/runtime UX; no user tracking policy | Model runner + chat/MCP host — no native tasks, file org undo, or onboarding demo | [atomicagent](https://atomicagent.io/compare/lm-studio-alternatives/) |
| **Jan** | `v0.8.8` (Oct 28, 2026) | Windows, macOS, Linux | Apache-2.0 free | 100% offline bundled `llama.cpp`, local API `:1337`, MCP (`DOC`) | Clean open-source ChatGPT-like offline UI; opt-in analytics | General chat + doc index; limited verified desktop workflows & undo | [atomicagent](https://atomicagent.io/compare/lm-studio-alternatives/), [zplatform](https://zplatform.ai/best-ai-tools/best-local-llm-apps/) |
| **Home Assistant Assist** | `2026.6+` | Linux/Pi/Docker/Mini PC + Companion | Open source (hardware optional) | Built-in Wyoming Whisper STT + Piper TTS + openWakeWord + Ollama (`DOC`) | Best fully local smart-home voice pipeline with no YAML needed | Smart-home focus, not a Windows personal file/document/workflow assistant | [smarthomefieldguide](https://smarthomefieldguide.com/blog/local-voice-assistant-home-assistant-build-log/), [binarytechlabs](https://www.binarytechlabs.com/ditch-alexa-build-a-fully-local-voice-assistant/) |
| **Goose** *(newly tracked)* | 2026 (Linux Foundation AAIF) | Windows, macOS, Linux, CLI | Apache-2.0 free | Built-in `llama.cpp` offline (4K–8K ctx) + Ollama/LM Studio/85+ providers (`DOC`) | 70+ MCP extensions, neutral foundation governance, ACP backend | Autonomous mode by default unless Manual/Smart Approve toggled; not consumer voice/organizer UI | [block/goose](https://github.com/block/goose), [openalternative](https://openalternative.co/blog/best-open-source-ai-agents) |
| **Msty Studio** *(newly tracked)* | `3.0` (Nov 5, 2026) | Desktop (Win/macOS/Linux) | Free forever; Aurum `$149/yr` or `$349` lifetime | Local + online models, split chats, Knowledge Stacks (`OBS`) | Polished multi-model comparison & doc workspaces | Proprietary; focused on chat/research rather than reversible file org/workflows | [locul.ai](https://locul.ai/guides/local-ai-apps) |
| **GPT4All** *(newly tracked)* | `v3.10.0` (Feb 25, 2025) | Windows, macOS, Linux | MIT free | 100% local + LocalDocs (`OBS`) | Lightweight on modest hardware | No new releases since Feb 2025; lags on newer local models | [locul.ai](https://locul.ai/guides/local-ai-apps) |

---

## 2. Phase 9B — Evidence-Backed 25-Capability Comparison Matrix

Legend: `QUASNOOZE_AHEAD` (only when supported by repo code + automated verification + documented competitor gap) · `COMPETITIVE_PARITY` · `QUASNOOZE_BEHIND` · `UNKNOWN` · `NOT_APPLICABLE`.

| # | Capability | Classification vs Field | Evidence & Honest Note |
|---|---|---|---|
| 1 | Installation simplicity | `QUASNOOZE_BEHIND` | Quasnooze ships an **unsigned** Windows beta `.exe` requiring manual Ollama setup; LM Studio, Jan, and AnythingLLM ship signed cross-platform installers with built-in model downloaders (`DOC`/`OBS`). |
| 2 | First-use experience | `COMPETITIVE_PARITY` | Onboarding wizard + `/beta.html` readiness banner + disposable 8-step `[DEMO]` sandbox compete well on clarity, though physical Windows user tests are `NOT_RUN`. |
| 3 | Offline functionality | `QUASNOOZE_AHEAD` | Core deterministic tools (time, tasks, reminders, memory, doc search, file org preview/undo, manual workflows) work **with zero model or internet** (`AUTOMATED_VERIFIED`); most chat apps stall without a model. |
| 4 | Local model flexibility | `QUASNOOZE_BEHIND` | Relies on external Ollama; LM Studio, Jan, and Goose include built-in `llama.cpp` / model browsers (`DOC`). |
| 5 | Privacy transparency | `QUASNOOZE_AHEAD` | Zero telemetry, opt-in local-only metrics (`enabled: false`), no auto-upload, redacted export preview (`0o600`). AnythingLLM ships opt-out telemetry; Open WebUI sends update checks (`DOC`). |
| 6 | Response quality | `UNKNOWN` | Live `qwen3:4b` evaluation is `NOT_RUN` in this sandbox; cloud leaders (ChatGPT/Claude) are widely ahead on frontier reasoning (`OBS`). |
| 7 | Tool selection | `UNKNOWN` | Deterministic router tested (`31/31`, `0/28` traps), but live local-LLM tool selection benchmark vs Goose/Claude/Open Interpreter is `NOT_RUN`. |
| 8 | Desktop automation | `QUASNOOZE_BEHIND` | Power Automate Desktop and Claude Cowork / Goose cover broader GUI/OS automation (`DOC`/`OBS`). Quasnooze intentionally constrains actions to approved scopes. |
| 9 | Document retrieval | `COMPETITIVE_PARITY` | Local library indexing + search (`Recall@1: 0.929`, `Recall@5: 1.0`, `MRR@5: 1.0` on repo corpus); AnythingLLM and Msty offer broader connectors/format polish (`OBS`). |
| 10 | Citation correctness | `COMPETITIVE_PARITY` | Grounded passage citations verified on synthetic/repo fixtures; real-user multi-format head-to-head is `NOT_RUN`. |
| 11 | File organization | `QUASNOOZE_AHEAD` | Built-in preview-first organizer with exclusion rules, no-delete safety, and SHA-256 verification — not native to ChatGPT/Claude/LM Studio/Jan/AnythingLLM (`DOC`). |
| 12 | Workflow teaching | `COMPETITIVE_PARITY` | Reusable paused/manual workflows in Workflow Studio compete conceptually with AnythingLLM agents / Power Automate Desktop, though Power Automate Desktop has a far deeper enterprise designer (`DOC`). |
| 13 | Workflow replay | `UNKNOWN` | Automated verification passes on unit/API tests; sustained real-world Windows replay reliability is `NOT_RUN`. |
| 14 | Permission management | `QUASNOOZE_AHEAD` | Explicit risk tiers, action previews, approved-folder boundaries, and non-escalating lifecycle checks (`audit.js 26/26 PASS`). Note: Goose defaults to autonomous unless toggled; Claude MCP uses folder allowlists (`DOC`). |
| 15 | Execution verification | `QUASNOOZE_AHEAD` | Receipt-backed completion guards block unsupported `"N of M"` claims (`AUTOMATED_VERIFIED`); most chat/agent tools report prose completion only (`OBS`). |
| 16 | Undo capabilities | `QUASNOOZE_AHEAD` | SHA-256-verified rollback checks destination integrity before restoring original paths (`AUTOMATED_VERIFIED`); Claude's `@modelcontextprotocol/server-filesystem` exposes no delete/undo ledger (`DOC`). |
| 17 | Recovery after failure | `COMPETITIVE_PARITY` | Crash/restart pauses executing tasks without auto-replay; Phase 9F adds controlled failure-recovery tests. Real power-loss/sleep testing remains `NOT_RUN`. |
| 18 | Voice responsiveness | `QUASNOOZE_BEHIND` | Home Assistant Assist (Wyoming Whisper/Piper/openWakeWord) and ChatGPT Voice lead on end-to-end voice maturity (`DOC`/`OBS`). Physical microphone testing on Quasnooze is `NOT_RUN`. |
| 19 | Memory management | `COMPETITIVE_PARITY` | Scoped local memory CRUD + correction + deletion verified; comparable to cloud chat apps on transparency, ahead on local-only control. |
| 20 | Accessibility | `COMPETITIVE_PARITY` | Dark & light WCAG 2.2 AA contrast (`467/467` both themes, PR #274), skip links, `Ctrl+K` palette; manual screen-reader pass (`NVDA/Narrator`) still `NOT_RUN`. |
| 21 | Resource consumption | `UNKNOWN` | Idle/CI measurements exist, but standardized head-to-head Windows RAM/CPU vs Jan/LM Studio/AnythingLLM is `NOT_RUN`. |
| 22 | Reliability | `UNKNOWN` | Unit tests pass (`1418/1418`) and Phase 9E adds a real wall-clock endurance harness, but multi-day physical Windows stability is `NOT_RUN`. |
| 23 | Integration capabilities | `QUASNOOZE_BEHIND` | Goose (70+ MCP extensions), Open WebUI, OpenClaw, and Claude Desktop lead on MCP/channel ecosystem breadth (`DOC`). |
| 24 | User customization | `COMPETITIVE_PARITY` | Light/dark themes, onboarding permissions, opt-in metrics, and custom workflows cover core consumer needs. |
| 25 | Maintenance requirements | `QUASNOOZE_BEHIND` | Requires unsigned install + separate Ollama setup today; signed single-bundle apps (LM Studio, Jan) require less maintenance (`DOC`). |

---

## 3. Phase 9D — Top 10 Prioritized Remaining Product Gaps

| Rank | Gap / User Problem | Evidence | Priority Drivers | Status / Action |
|---|---|---|---|---|
| **1** | **Demo activity contaminated real user engagement metrics** | `/api/beta/demo` wrote `beta_demo`, `operation_verified`, `operation_failed`, and `recovery_success` directly into `betaMetrics` (`src/server.js`) | High impact, privacy/honesty risk, tiny fix | **FIXED in Phase 9** (`src/server.js` + `test/phase9-beta-isolation.test.js`) |
| **2** | **No real wall-clock app endurance test** | `scripts/soak-beta.js` ran 20 cycles in 129 ms on beta stores only | High reliability risk, independent PR #275 review finding | **FIXED in Phase 9** (`scripts/endurance-app.js` with `5m`/`30m`/`2h`/`8h` modes + real backend + time-series trends) |
| **3** | **No live `qwen3:4b` evaluation results committed** | Sandbox has no live Ollama GPU/model | Critical intelligence verification | **Pending user-local run** (`npm run evaluate:acceptance -- --model qwen3:4b`) |
| **4** | **Unsigned Windows installer triggers SmartScreen friction** | PR #275 SHA-256 `4f7bc9f6...808bc9` verified, `signed: false` | High first-install drop-off risk | Disclosed honestly; requires future code-signing certificate |
| **5** | **Separate Ollama installation step vs bundled runtime** | LM Studio, Jan, and Goose embed `llama.cpp` | Medium-high onboarding friction | Tracked as future enhancement; outside Phase 9 scope (no bloated runtime rewrite) |
| **6** | **Physical Windows microphone & speech latency unverified** | Synthetic text speech corpus only (`79.2%` / `9.7%` WER) | Medium-high voice trust risk | Requires physical Windows hardware check |
| **7** | **No single connected flagship demo proving the full value chain** | Users had to stitch Docs → Organizer → Workflow manually | High differentiation value | **FIXED in Phase 9** (`POST /api/beta/flagship-demo` + UI in `/beta.html`) |
| **8** | **Zero independent human beta tester sessions completed** | `docs/beta/READINESS-MATRIX.md` item 14 = `NOT_RUN` | Critical product-market validation | Package ready (`quasnooze-windows-beta-package`) for 5 independent testers |
| **9** | **No MCP extension host for third-party integrations** | Goose / Claude / LM Studio / Jan support MCP (`DOC`) | Medium ecosystem gap | Deferred until core reliability & human beta prove demand |
| **10** | **Manual screen-reader audit (`NVDA` / `Narrator`) pending** | Automated AA contrast & focus checks pass | Medium accessibility completeness | Checklist ready in CI summary & beta guide |

---

## 4. Phase 9H & 9I — Evidence-Based Product Report

### Independently verified PR #275 baseline
- **Windows Beta Package:** Artifact `17906158362`, installer `28.86 MB`, version `1.0.0`, **SHA-256 exact match:** `4f7bc9f60cf2a00ab64a9ef5c0990f552e601dfb6ed487da331f7def4b808bc9`, `9` beta docs, `5` sample files, unsigned dev build.
- **File Organizer cold Chromium FCP (5-run probe):** `56, 56, 52, 56, 56 ms` — **median `56 ms`, p95 `56 ms`**. Previous `252 ms` spike was not reproduced; no persistent regression found.

### What Quasnooze genuinely differentiates on today
1. **Private local-first operation with zero telemetry by default** (opt-in local metrics, redacted export previews).
2. **Transparent execution permissions + approved folder boundaries.**
3. **Receipt-backed action verification** (blocks unsupported completion claims).
4. **Preview-first, SHA-256-verified reversible file organization.**
5. **Useful deterministic functionality without requiring an AI model.**

### Where competitors are ahead today
- **Signed installers & built-in model runtimes:** LM Studio, Jan, AnythingLLM.
- **End-to-end local voice pipeline:** Home Assistant Assist (Wyoming Whisper/Piper/openWakeWord) and ChatGPT Voice.
- **Enterprise automation / MCP ecosystem:** Power Automate Desktop, Goose, Claude Desktop.
- **Frontier reasoning quality:** Cloud models (ChatGPT, Claude) — and Quasnooze's own live `qwen3:4b` numbers remain unverified until run locally.

### Honest release blockers before any public launch
1. Live Ollama `qwen3:4b` acceptance & comparative evaluation (`reports/acceptance-report.json`, `reports/ai-eval-report.json`).
2. Physical Windows 10/11 install, restart, uninstall, and microphone validation.
3. Extended wall-clock endurance test (`npm run endurance -- --duration=2h`) on Windows.
4. Feedback from at least 5 independent private beta testers.
5. Code signing certificate for the Windows installer.
