# Quasnooze — Virtual Judges Evaluation: what to implement to win

**Evaluation date:** 29 December 2026
**Baseline:** commit `5662b00` (`cli: add --help and -h to the synthetic speech evaluator (#395)`)
**Purpose:** A structured, judge-panel comparison of Quasnooze against the strongest
competing experiences, ending in a ranked implementation list: the specific things that,
if implemented, make Quasnooze the best choice.

> **Evidence discipline.** Every competitor claim below is marked:
> **DOC** — stated in vendor documentation/help pages (fetched 29 Dec 2026);
> **OBS** — reported by independent 2026 coverage;
> **NOT_RUN** — not hands-on benchmarked by Quasnooze in this sandbox.
> No invented scores. Where a competitor is silent, the judges say so.

---

## 1. Method: the virtual judges panel

Five judges, each with a distinct lens, score every competitor **and** Quasnooze on the
same rubric. A judge's job is not to be nice — it is to ask "would a real user choose
the other product over Quasnooze today, and if so, for which specific reason?"

| Judge | Lens | Weight in the verdict |
|---|---|---:|
| **J1 — Correctness & Trust** | Does it do what it says? Verification, recovery, no silent wrong-successes, privacy proof. | 25% |
| **J2 — Voice Experience** | Wake, accuracy, full-duplex, interruptions, STT/TTS, multilingual. | 25% |
| **J3 — Distribution & Reach** | Installability, platforms, updates, clean-machine success. | 15% |
| **J4 — Capability Breadth** | Memory, context, integrations, workflows, model orchestration. | 20% |
| **J5 — Accessibility & Inclusivity** | Keyboard/screen-reader, adjustable verbosity, Indian-language reality (English, Indian English, Tamil, Hindi, Tanglish, Hinglish). | 15% |

Each judge produces: (a) **where Quasnooze wins**, (b) **where Quasnooze loses**, and
(c) **the one thing that must be implemented** to flip the verdict. The ranked
implementation list in §5 is the merge of all five judges' "must implement" items.

---

## 2. Competitor evidence (29 Dec 2026)

### 2.1 Microsoft Hey Copilot / Copilot Voice

- **Wake:** on-device wake-word spotter with a 10-second in-memory audio buffer that is never stored; wake word is **English-only**; must be enabled in settings; **off by default**; requires sign-in and an internet connection to answer; does not start new chats when the screen is locked or when another app is playing audio. [Microsoft Support](https://support.microsoft.com/en-us/microsoft-365-copilot/how-hey-copilot-wake-word-works-in-microsoft-365-copilot) **(DOC)**
- **Conversation:** interruptible, can be muted/ended by voice or controls; 30-second idle warning, 1-minute auto-end; sessions can have limits. **(DOC)**
- **Reach:** built into Windows 11 via the Copilot app; 40+ languages for chat after wake. **(DOC)**
- **Gap vs Quasnooze:** cloud-only answers, sign-in required, offline = dead, English-only wake, no verified execution or undo.

### 2.2 Home Assistant Assist

- **Pipeline:** fully local four-stage pipeline — wake word → STT → intent → TTS — over the **Wyoming protocol**, each stage a swappable component (microWakeWord / openWakeWord, Whisper / faster-whisper / Speech-to-Phrase, Piper TTS, Ollama). **(DOC)**
- **Hardware:** Voice Preview Edition — physical mute switch that cuts mic power (not a software toggle), on-device wake, echo cancellation. **(DOC)**
- **Dec 2026 release (2026.12):** **second-opinion wake verification** — a larger model double-checks the wake word after a satellite fires, reducing false accepts. **(DOC)**
- **Reach:** Android companion wake word, satellites across rooms, fully offline capable. **(DOC)**
- **Gap vs Quasnooze:** smart-home focused, not a Windows desktop file/document/workflow assistant; no verified execution receipts or undo ledger.

### 2.3 ChatGPT Voice (GPT-Live) & Gemini Live

- **ChatGPT:** Advanced and Standard Voice retired 11 Dec 2026; every voice conversation now runs on **GPT-Live**, a **full-duplex** model that listens while it talks and lets you interrupt; delegates hard reasoning to frontier text models; visual cards; memory; usage caps per plan (Free limited, Go 3 h, Plus 3 h, Pro 15 h / unlimited). Audio clips kept 30 days in chat history; training only if opted in. **(DOC/OBS)**
- **Gemini Live:** real-time multimodal, proactive, multilingual, "Interrupt Live responses" toggle, mute/end controls. **(DOC/OBS)**
- **Gap vs Quasnooze:** cloud-only, no offline, no local file/workflow execution, no verified receipts; but **full-duplex interruption is now the expected baseline** and both leaders can delegate to strong models.

### 2.4 Wispr Flow (dictation)

- **100+ languages**, works in any app via a shortcut, **self-correction cleanup** ("5 pm, no actually 6 pm" → "6 pm"), filler-word removal, personal dictionary, snippets, cross-platform. **(DOC)**
- **Cloud-only transcription** — no offline mode; audio goes to cloud providers. **(DOC)**
- **Gap vs Quasnooze:** not an assistant — it is dictation. But its **self-correction cleanup** and **100+ language** claim is the bar Quasnooze's dictation must clear, and its offline gap is a direct Quasnooze advantage.

### 2.5 Raycast (launcher + AI)

- **Launcher + AI + Ollama local models + MCP + automations + screen awareness**; Pro-gated ($10/mo); local-model conversations stay on-device; 3,000+ extensions. **(DOC/OBS)**
- **Gap vs Quasnooze:** no wake word, no voice-first, no verified execution; but its **"everything one hotkey away"** + **local models + MCP** pattern is the usability bar for command execution.

### 2.6 OpenClaw & Ollama

- **OpenClaw:** always-on agent on your machine, lives in WhatsApp/Telegram/Discord/Slack/iMessage, model-agnostic (Ollama local or cloud). Security researchers have found tens of thousands of internet-exposed instances. **(OBS)**
- **Ollama:** the standard local-model runtime; one command to pull/run; OpenAI-compatible API. **(DOC)**
- **Gap vs Quasnooze:** OpenClaw has reach and agentic workflows but lacks Quasnooze's verified, receipt-backed, recoverable execution; Ollama proves the local-model standard Quasnooze already builds on.

---

## 3. Judges' verdicts, competitor by competitor

### J1 — Correctness & Trust

| Verdict | Finding |
|---|---|
| **Quasnooze wins** | Verified execution (20/20 faults caught, 0 silent wrong-successes), SHA-256 undo, receipts, fail-closed permission model, zero telemetry. ChatGPT/Copilot/OpenClaw report prose completion, not verified completion. **(AUTOMATED_VERIFIED)** |
| **Quasnooze loses** | The clarification resolver executes the opposite of a negation ("not fifteen" → 15-minute timer) — a **correctness failure in the trust core**. Recovery cards validate decisions without executing them. **(OBS, audit P0.1/P0.4)** |
| **Must implement** | **1.** Negation/correction-aware clarification; **2.** Real recovery execution with per-operation receipts. |

### J2 — Voice Experience

| Verdict | Finding |
|---|---|
| **Quasnooze wins** | Local wake, offline-capable deterministic commands, provider catalog (openWakeWord, Sherpa-ONNX, whisper.cpp, faster-whisper, Piper, Kokoro, System.Speech). **(AUTOMATED_VERIFIED for router; NOT_RUN for physical mic)** |
| **Quasnooze loses** | No full-duplex/interruption (GPT-Live is now the baseline); provider selection is not traceable through the native Windows audio pipeline; the clarification prompt is sent as a `speaking` op with **no matching handler in the C# companion** — the user may never hear it. **(DOC for competitors; audit P0.2/P0.5)** |
| **Must implement** | **1.** Full-duplex / interruption handling; **2.** Wire provider selection through the real audio pipeline; **3.** A shared, tested JS↔C# command contract so clarification is actually spoken. |

### J3 — Distribution & Reach

| Verdict | Finding |
|---|---|
| **Quasnooze wins** | Open-source, MIT, zero-runtime-dependency, npm-installable. |
| **Quasnooze loses** | **No downloadable Windows assets** on the published release (0 assets); npm `1.0.0` points to an older commit. Raycast/LM Studio/Jan ship signed, one-click installers; Home Assistant has a purpose-built satellite. **(DOC/OBS; audit P0.3)** |
| **Must implement** | **1.** Publish a new version with real Windows installer + portable assets; **2.** Clean-machine install testing; **3.** Code signing. |

### J4 — Capability Breadth

| Verdict | Finding |
|---|---|
| **Quasnooze wins** | File organization with preview/undo, document retrieval (Recall@1 0.93), verified workflows, memory system, MCP. **(AUTOMATED_VERIFIED)** |
| **Quasnooze loses** | No inspectable personal memory categories; no multi-step autonomous workflows with recovery; model orchestration is manual (Ollama external) rather than automatic. Raycast/OpenClaw/AnythingLLM ship automations, agents, and multi-model management. **(DOC)** |
| **Must implement** | **1.** Inspectable, user-controllable memory (with "forget this" / "remember this for a week"); **2.** Multi-step workflow execution with recovery; **3.** Automatic model selection/hardware-aware routing. |

### J5 — Accessibility & Inclusivity

| Verdict | Finding |
|---|---|
| **Quasnooze wins** | Reduced-motion work underway (PR #397); local-first means no sign-in barrier; strong fit for Indian-language users (Tamil/Tanglish/Hinglish roadmap). |
| **Quasnooze loses** | Voice assistants default to English; Copilot wake is English-only; Wispr Flow claims 100+ languages but is cloud-only. Quasnooze's multilingual speech is **roadmap, not verified**. Screen-reader, captions, keyboard-only, and verbosity controls are partial. **(DOC for competitors; NOT_RUN for Quasnooze)** |
| **Must implement** | **1.** Verified multilingual + code-switching recognition (English/Indian English/Tamil/Hindi/Tanglish/Hinglish) with self-correction cleanup; **2.** Complete keyboard + screen-reader + captions + adjustable verbosity; **3.** Test pronunciation/numbers/dates/negation in every supported language. |

---

## 4. What the judges confirm is already a moat (expand, do not copy)

The judges agreed these are Quasnooze's structural advantages. They are the reason
"winning every competitor" is achievable without becoming a worse copy of any of them:

1. **Verified execution + receipts** — no competitor matches independent result verification.
2. **Recoverable, undoable actions** — SHA-256-verified rollback is unique.
3. **Local-first offline operation** — deterministic tools work with zero model and zero internet; every cloud competitor fails offline.
4. **Privacy by architecture** — zero telemetry, opt-in metrics, no sign-in for core use.
5. **Honest reporting** — withheld percentages, sample counts, "not run" instead of fake numbers.

**The judges' core warning:** these moats only matter if the product is *dependable in
the ordinary case*. A clarification that acts on "not fifteen" destroys trust faster than
any missing feature. Correctness first.

---

## 5. The judges' ranked implementation list — what to build to win

Ranked by **(gap severity × judge weight × whether it protects the moat)**. The top
items are the ones where a competitor today gives a user a reason to choose them instead
of Quasnooze.

| # | Implement | Why it wins (judge) | Evidence standard | Related audit finding |
|---|---|---|---|---|
| **1** | **Negated/correction-aware voice clarification** — understand "not X", "X, not Y", "neither", "actually make it Z", expire state on cancel/disconnect, never execute on partial transcripts. | J1 (25%) — a correctness failure in the trust core outweighs every feature gap. | Regression suite with the 8 natural correction phrasings; must pass. | P0.1 |
| **2** | **Full-duplex, interruptible voice** — streaming STT + TTS, VAD, echo cancellation, interruption handling, follow-up reference resolution. | J2 (25%) — GPT-Live made full-duplex the baseline; without it Quasnooze feels like last generation. | p95 interruption latency ≤300 ms; interruption tests. | §16 roadmap |
| **3** | **Real recovery execution** — retry/undo/keep buttons must execute and produce their own verified receipts; live receipts, not manual JSON. | J1 — recovery is a moat that is currently non-functional; a broken recovery card is worse than no card. | Per-operation receipt; duplicate-execution = 0 in tests. | P0.4 |
| **4** | **Shared JS↔C# desktop command contract** — versioned, validated, end-to-end tested; `speaking` op handled so the clarification is actually spoken; listening state resumes. | J2/J3 — JS tests passing while the user hears nothing is the worst kind of false confidence. | E2E companion test asserting the clarification is spoken. | P0.2 |
| **5** | **Provider selection wired to real audio** — wake engine, STT engine, voice selection, preview, pronunciation test, graceful fallback when an engine disappears. | J2 — a provider catalog that is not reachable through the audio pipeline is not a feature. | End-to-end audio test per provider; "unavailable" handling. | P0.5 |
| **6** | **Downloadable Windows distribution** — signed installer + portable zip + SHA256SUMS, clean-machine install testing, update/rollback/uninstall, preserved settings. | J3 (15%) — no one can try Quasnooze if it cannot be installed; distribution is the root cause of non-adoption. | ≥98% clean-machine install success; update/rollback 100% of cases. | P0.3 |
| **7** | **Inspectable personal memory** — working/preference/project/episodic/knowledge/routine/temporary categories with source, retention, and deletion; "what do you remember about me?", "forget this conversation". | J4 (20%) — Raycast/OpenClaw/AnythingLLM ship memory; Quasnooze's is not user-visible. | Memory introspection tests; deletion/retention honored. | §4 roadmap |
| **8** | **Verified multilingual + code-switching speech** — English, Indian English, Tamil, Hindi, Tanglish, Hinglish (P0); pronunciation, numbers, dates, negation, corrections tested per language. | J5 (15%) — this is the one axis where Quasnooze can be *distinctively* better than every cloud competitor, and the user's home context. | Per-language acceptance corpus; language registry ≠ verified support. | §8 roadmap |
| **9** | **Automatic model orchestration** — hardware detection, model download with consent, health checks, memory-pressure adaptation, transparent fallback; deterministic routing for timer/calculation. | J4 — Ollama/LM Studio prove users expect automatic local model management. | Model health-check + fallback tests; routing bench. | §10 roadmap |
| **10** | **Accessibility completion** — keyboard-only navigation, screen-reader pass, live captions, adjustable verbosity/speech speed, high contrast, voice-only navigation where safe. | J5 — a voice assistant's highest-value audience is people who find typing hard; PR #397 is a start, not a finish. | Accessibility audit pass on the desktop UI. | §14 roadmap |
| **11** | **Proactive intelligence** — opt-in reminders, quiet hours, frequency limits, "why this notification" explanations. | J4 — Copilot/Home Assistant routines set the bar for everyday usefulness. | Opt-in + quiet-hours + explanation tests. | §7 roadmap |
| **12** | **Screen-aware visual intelligence** — error explanation, document/spreadsheet summarization, temporary capture permissions, sensitive-field protection. | J4 — Gemini Live leads on multimodal; Quasnooze has UIA/OCR foundations to extend. | Permission + indicator tests; sensitive-field refusal. | §5 roadmap |

**The judges' single most important message:** items 1–6 are **correctness and
distribution**, not new features. They convert Quasnooze from "a repo with a strong
architecture" into "a product a stranger can install and trust". Items 7–12 are where
the differentiated lead is built. Sequence 1–6 first; ship nothing in 7–12 that depends
on 1–4 being correct.

---

## 6. Good-first-issue review (small/medium issues found and reviewed)

The user asked to review small and medium issues carrying the `good first issue` label.
Two open issues carry it; both were reviewed against their source code and **implemented
and verified** in this session.

### Issue #354 — `cli: add --help and -h to the voice hardware report command` (size/S, difficulty/easy)

**Review:** Valid and clean. `scripts/evaluate-voice-hardware.js` accepted only `--json`;
a contributor could not discover the command's options without running the full report.
The companion capture command (`desktop:voice-hardware`) and the "only evaluates
existing observations" rule were undocumented at the CLI.

**Implemented:**
- `printHelp()` exported from `scripts/evaluate-voice-hardware.js`, returning the usage
  text (default Markdown, `--json`, the Windows capture command, the observation-only rule).
- The direct-CLI branch handles `-h`/`--help` **before** `evaluateVoiceHardware()`, prints
  help and exits 0; normal and `--json` runs unchanged.
- Two subprocess tests in `test/voice-hardware.test.js`: both flags exit 0, print
  identical help, and contain no report markers.

**Verified:** `node --test test/voice-hardware.test.js` → 19/19 pass; full suite 1,699/1,699.

### Issue #303 — `test(skills): cover duplicate trigger normalisation and exact LIMITS boundaries` (size/M, difficulty/medium)

**Review:** Valid. `phraseList()` in `src/skills/instruction-manifest.js` de-duplicates
case-insensitively keeping the first spelling and preserving order, with no test. The
existing test asserted only *one-over-limit rejection* (`maxInstructions + 1`,
`maxTriggers + 1`) — the classic off-by-one acceptance hole was untested.

**Implemented:** seven new tests in `test/skills-loader.test.js`:
- duplicate triggers collapse to the first spelling, order preserved;
- whitespace-only differences (incl. non-breaking space) collapse to one key;
- excludes/require/forbid de-duplicate independently;
- a de-duplicated trigger matching an exclusion still refuses the manifest;
- a manifest exactly on every `LIMITS` value is accepted;
- a phrase exactly on `maxTriggerChars` / `maxConstraintChars` is accepted;
- one-character-past-each-limit is refused (for the limits not already covered).

**Verified:** `node --test test/skills-loader.test.js` → 43/43 pass; full suite 1,699/1,699;
`npm run audit` → 28/28 guard rails hold.

**Both issues were legitimate `good first issue` candidates** — small, self-contained,
well-specified, and now closed by this work. No other open issue carries the label.

---

## 7. How to keep winning (re-run cadence)

- Re-run this evaluation after each major competitor release (Copilot, GPT-Live,
  Gemini Live, Home Assistant) and after each Quasnooze milestone.
- Every "must implement" item above needs a **reproduce command** and a **measured
  target** before it is claimed shipped — the judges accept no unverified superiority.
- The physical-microphone, live-model, and cross-product benchmark numbers remain
  **NOT_RUN**; the judges flag them as the largest remaining evidence gap.

---

## 8. Implementation status & issue tracker (29 Dec 2026)

Implemented and verified in this session (full suite **1704/1704**, audit **28/28**):

| # | Item | Status |
|---|---|---|
| 1 | Negation/correction-aware voice clarification (`src/voice/disambiguate.js`, `src/desktop.js`) | ✅ Implemented + tested (8 correction phrases, re-ask on unclear) |
| 3 | Real recovery execution (`src/agent/recovery-plan.js`, `/api/recovery-plan/execute`, `public/trust-center.js`) | ✅ Implemented + tested (retry/undo/dismiss receipts, approval gating, wired to the real file journal) |

Open issues raised for the remaining competitor-derived work (labels reflect size,
difficulty, and area; small/medium self-contained items carry `good first issue`):

| Issue | Item | Labels |
|---|---|---|
| [#400](https://github.com/Quasynvo/Quasnooze/issues/400) | Full-duplex interruptible voice (ChatGPT GPT-Live) | area/voice, voice-engine, difficulty/hard, size/L, help wanted |
| [#401](https://github.com/Quasynvo/Quasnooze/issues/401) | Shared JS↔C# command contract so clarification is spoken | area/voice, area/cli, difficulty/medium, size/M, help wanted |
| [#402](https://github.com/Quasynvo/Quasnooze/issues/402) | Provider selection wired through native audio (Home Assistant) | area/voice, voice-engine, difficulty/medium, size/M, help wanted |
| [#403](https://github.com/Quasynvo/Quasnooze/issues/403) | Downloadable signed Windows installer (Raycast/LM Studio) | area/cli, difficulty/medium, size/M, help wanted |
| [#404](https://github.com/Quasynvo/Quasnooze/issues/404) | Inspectable personal memory (Raycast/OpenClaw) | area/memory, difficulty/medium, size/M, **good first issue**, help wanted |
| [#405](https://github.com/Quasynvo/Quasnooze/issues/405) | Verified multilingual + code-switching speech (Wispr Flow) | area/voice, voice-engine, difficulty/hard, size/L, help wanted |
| [#406](https://github.com/Quasynvo/Quasnooze/issues/406) | Automatic model orchestration (Ollama/LM Studio) | area/cli, performance, difficulty/medium, size/M, help wanted |
| [#407](https://github.com/Quasynvo/Quasnooze/issues/407) | Accessibility completion (keyboard, captions, verbosity) | accessibility, frontend, difficulty/medium, size/M, **good first issue**, help wanted |
| [#408](https://github.com/Quasynvo/Quasnooze/issues/408) | Proactive intelligence with quiet hours (Copilot/HA routines) | area/memory, difficulty/medium, size/M, help wanted |
| [#409](https://github.com/Quasynvo/Quasnooze/issues/409) | Screen-aware visual intelligence (Gemini Live) | frontend, architecture, difficulty/hard, size/L, help wanted |
| [#410](https://github.com/Quasynvo/Quasnooze/issues/410) | Physical-mic validation of the clarification fix | area/voice, testing, difficulty/easy, size/S, **good first issue**, help wanted |

**Sequence:** the two correctness items (#1, #3) are done. Next priorities are the
distribution and voice-contract items (#401, #402, #403) — they convert the product
from "a strong repo" into "an installable, dependable experience" — then the
differentiated lead items (#404–#408). The hard/large items (#400, #405, #409) need
dedicated owners and hardware.
