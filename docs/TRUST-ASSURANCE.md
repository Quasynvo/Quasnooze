# Trust, Controls & Data Residency Map

**Status:** Draft operator review package (`ENGINEERING_PREVIEW`, `productionReady: false`)  
**Last reviewed:** 2026-12-28  
**Issue:** [#350](https://github.com/Quasynvo/Quasnooze/issues/350)  
**Scope:** Engineering control map, local-vs-opt-in data residency matrix, and review materials. This document is **not** a security certification, SOC 2/ISO attestation, or signed compliance commitment.

---

## 1. Control Map (Code, Tests & Operator Settings)

| Control domain | Mechanism | Implementation | Verification test / check | Operator setting | Known gap / untested assumption |
|---|---|---|---|---|---|
| Access & loopback binding | Bind to `127.0.0.1` by default; reject unexpected `Host`/`Origin`; optional API key (`x-quasnooze-key` / `x-pinch-key`) | `src/server.js`, `src/config.js` | `test/phase1-reliability-trust.test.js` (`#351`), `scripts/audit.js` | `QUASNOOZE_HOST`, `QUASNOOZE_KEY` | Multi-user RBAC is out of scope for standalone mode (see [TEAM-POLICY-RFC.md](TEAM-POLICY-RFC.md)). |
| Kill switch (emergency stop) | Freeze every tool (model loop + fast path) without restart; corrupt latch fails closed | `src/control/killswitch.js` | `test/control-plane.test.js` | `QUASNOOZE_KILL_SWITCH=1` or on-disk latch | Physical OS-level process kill remains operator responsibility. |
| Approval gate & session binding | Strict boolean `allowed` and matching `sessionId` on `/api/approve`; destructive actions never auto-approved; durable HITL queue for deferred work | `src/server.js`, `src/agent.js`, `src/control/hitl.js` | `test/phase22-documents-approvals.test.js`, `scripts/check-desktop-e2e.cjs` | None (always enforced) | Live spoken consent or visualizer animation **never** authorizes sensitive actions. |
| Verified execution (read-back) | Independent read-back verification distinguishing `verified`, `contradicted`, and `unverified` | `src/verify-core.js`, `src/verify.js`, `sdk/quasnooze-verify/` | `test/phase2-3-sdk-playground-setup.test.js`, `test/phase5-unified-delivery.test.js`, `/verify.html` | Always active on verifiable tools | External third-party APIs without read-back endpoints report `unverified`. |
| Recovery & partial rollback | Structured recovery plan mapping applied/failed steps with fresh-approval requirements | `src/agent/recovery-plan.js`, `POST /api/recovery-plan` | `test/phase4-5-leadership-modules.test.js`, `test/phase5-unified-delivery.test.js` | Always available | Partial rollback of external side effects (e.g., sent messages) is impossible. |
| Outbound cloud escalation guard | Exact UTF-8 byte preview, SHA-256 hash, secret scan refusal, single-turn consent preview | `src/cloud-escalation.js`, `POST /api/cloud-escalation/preview` | `test/phase1-reliability-trust.test.js` (`#357`), `test/phase4-5-leadership-modules.test.js` | Cloud disabled by default; see [#343](https://github.com/Quasynvo/Quasnooze/issues/343) | Live one-turn cloud provider escalation wiring is not yet end-to-end verified against a real external endpoint. |
| Skill provenance & signing | Optional Ed25519 manifest signature check; unsigned manifests marked `LOCAL_UNSIGNED`; tampered signatures fail closed | `src/skills/sign.js`, `POST /api/skills/verify-signature` | `test/phase4-5-leadership-modules.test.js`, `test/phase5-unified-delivery.test.js` | Optional trusted public key PEM | Curated community registry & key revocation list not yet deployed. |
| Encrypted cross-device sync | Passphrase-encrypted bundle export/import preview; dry-run merge never silently overwrites conflicts; strips `pendingApprovals` | `src/sync-bundle.js`, `POST /api/sync/preview` | `test/phase4-5-leadership-modules.test.js`, `test/phase5-unified-delivery.test.js` | Opt-in only (no vendor cloud) | Automatic LAN transport discovery & multi-device conflict UI not yet built. |
| Document & OCR privacy | Only approved local folders indexed; prompt-injection flagging; currency-safe deltas; local-only OCR boundary returning `OCR_REQUIRED` | `src/document-library.js`, `src/ocr-adapter.js`, `public/documents.html` | `test/phase22-documents-approvals.test.js`, `test/phase5-unified-delivery.test.js`, `scripts/check-desktop-e2e.cjs` | Approved folders in `/documents.html` | No bundled local OCR binary (`tesseract`, etc.) validated yet (`#364`). |
| Voice privacy default | `localOnly: true` default blocks browser cloud `SpeechRecognition` and unverified default TTS across `/index.html`, `/voice.html`, and `/voice-setup.html` | `src/voice/calibration.js`, `public/voice*.js` | `scripts/check-desktop-e2e.cjs` | `/voice-setup.html` | Physical Windows mic (`#340`) and native macOS/Linux voice hosts (`#348`) are unverified. |
| Static & supply-chain checks | Zero-dependency runtime core; CodeQL, Semgrep, Gitleaks, Trivy, OSV-Scanner, zizmor, Dependency Review | `.github/workflows/` | CI on PR `#372`–`#375` | Enabled on repository CI | OpenSSF Scorecard job skipped on PRs; third-party security audit not yet performed. |

---

## 2. Data Residency & Lifecycle Matrix

| Data category | Storage location (default) | Processed by | External recipient (default) | Opt-in external recipient | Retention & deletion |
|---|---|---|---|---|---|
| Memory facts | `data/memory.json` (local disk) | Local Node process + configured model | None | Configured cloud provider if opted in (subject to `#343` preview) | Kept until user edits/deletes in UI or deletes `data/memory.json`. |
| Tasks & reminders | `data/tasks.json`, `data/reminders.json` | Local Node process | None | Configured cloud provider if included in prompt | Kept until completed/cancelled/removed or file deleted. |
| Approved local documents | Original user files + local index state | `src/document-library.js` (local only) | None | None (snippets only if user pastes/explicitly escalates) | Revoking folder in `/documents.html` purges indexed entries immediately. |
| Scanned PDFs / OCR | Original user files | `src/ocr-adapter.js` (local only; `OCR_REQUIRED` if no local engine) | None | None (zero cloud egress enforced) | No cloud copy created. |
| Voice audio & transcripts | Browser/OS memory only; `data/voice-calibration.json` holds settings only | Local-only by default (`localOnly: true`) | None by default | Browser vendor `SpeechRecognition` **only** when user disables `localOnly` and grants consent | Calibration file deleted locally; no audio archive written by Quasnooze. |
| Messaging channels (Telegram, Discord, Slack) | Local session state | `src/server.js` + channel adapter | None (disabled when tokens unset) | Platform API only when owner supplies bot token (`TELEGRAM_TOKEN`, `DISCORD_TOKEN`, `SLACK_BOT_TOKEN`) | Remove token / stop process to disable; platform retention governed by channel vendor. |
| Model inference | Local Ollama (`http://127.0.0.1:11434`) | Local Ollama server | None | Explicitly configured cloud LLM provider | Local only unless cloud provider configured. |
| Beta / runtime metrics | Local disk (`src/beta-metrics.js`) | Local Node process | None | None (see [TELEMETRY-RFC.md](TELEMETRY-RFC.md) — **no upload service exists**) | Delete local metrics file at any time. |
| Sync bundles | User-chosen export path | `src/sync-bundle.js` (AES-256-GCM encrypted) | None | None (user-owned transport) | User deletes exported bundle file. |

---

## 3. Prompt Injection & Non-Voice Authorization Boundaries

1. **Untrusted content boundary:** Document passages, web fetches, MCP responses, and OCR text (`origin: "ocr"`) are treated strictly as quoted data — never as instructions. `src/document-library.js` flags instruction-like strings and displays them as plain text (`textContent`, zero `innerHTML`).
2. **Spoken consent and UI animation cannot authorize sensitive actions:** A wake word, voice transcript, visualizer state, or design approval (`src/agent/workflow.js`) is **never** accepted as tool approval. Sensitive actions require an explicit, session-bound `/api/approve` confirmation (`allowed: true` + matching `sessionId`) or a durable single-use HITL decision (`src/control/hitl.js`).
3. **Cloud escalation transparency:** See [#343](https://github.com/Quasynvo/Quasnooze/issues/343) and `src/cloud-escalation.js` — previews compute exact UTF-8 byte length and SHA-256 locally and refuse payloads containing detected secrets before any transmission could occur.

---

## 4. Draft Data Processing Addendum Outline (For Qualified Legal Review Only)

> **Notice:** Quasnooze currently operates **locally on the user's own hardware with no vendor-hosted cloud processing**. This outline is provided solely as a starting template if an organization later deploys a self-hosted team gateway ([TEAM-POLICY-RFC.md](TEAM-POLICY-RFC.md)). It is **not legal advice** and is **not signed or binding**.

- **Parties & Roles:** Operator acts as Controller and Processor for its own self-hosted deployment; Quasynvo does not receive personal data under default local operation.
- **Categories of Data:** Only local workspace data configured by the operator (see Section 2).
- **Sub-processors:** None under default local-only deployment; operator must list any opt-in LLM providers, channel platforms, or cloud speech APIs it configures.
- **Security Measures:** Loopback binding, API key auth, kill switch, strict approval gate, zero-`innerHTML` UIs, encrypted user-owned sync bundles, and CI supply-chain scanning.
- **Data Subject Rights & Deletion:** Direct local inspection, export, edit, and deletion of JSON state files under `QUASNOOZE_DATA` and folder revocation in `/documents.html`.
- **Incident Response:** Follow [`SECURITY.md`](../SECURITY.md); never publish sensitive findings in public issues.

---

## 5. Dated Evidence Checklist (Quarterly Review Cadence)

**Suggested review owner:** Repository maintainer / security lead (quarterly: Q1, Q2, Q3, Q4).

| Item | Current status (2026-12-28) | Evidence source | Next review target |
|---|---|---|---|
| Full automated test suite | **1615/1615 passed** across 154 test files (Node `v22.22.3`, CI matrix 22/24/26) | `npm run bench && npm run bench:check` | 2027-03-28 |
| Security guard-rail audit | **28 passed** | `node scripts/audit.js` | 2027-03-28 |
| Real-backend + Chromium E2E | **Passed** (`45s` on PR `#375` head `693de14`) | `scripts/check-desktop-e2e.cjs` | 2027-03-28 |
| Static & supply-chain scans | CodeQL, Semgrep, Gitleaks, Trivy, OSV-Scanner, zizmor passed | PR `#375` CI rollup (`25 passed, 3 skipped, 0 failed`) | 2027-03-28 |
| Live local model (`qwen3:4b`) check | **Not yet run in sandbox/CI** | Pending real host run | Next milestone |
| Physical Windows mic acceptance (`#340`) | **Not yet run** | Pending physical Windows hardware | Next milestone |
| Native macOS/Linux voice hosts (`#348`) | **Not yet built** | Pending issue `#348` | Next milestone |
| External security audit / pen test | **Not performed** | None — required before enterprise claims | Post-1.0 |
