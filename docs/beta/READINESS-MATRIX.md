# Quasnooze Product Readiness Matrix (Phase 8 Baseline)

**Overall maturity:** `ENGINEERING_PREVIEW` (`productionReady: false`) — preparing for **Private Beta**, **not** general availability.

Labels follow strict evidence criteria:
- `IMPLEMENTED`: code exists in repo
- `AUTOMATED_VERIFIED`: verified by automated tests / CI / Playwright checks
- `HARDWARE_VERIFIED`: verified on physical consumer Windows 10/11 hardware
- `HUMAN_VERIFIED`: verified by independent human beta testers
- `PARTIAL`: implemented with known gaps or pending checks
- `BLOCKED`: awaiting external environment (e.g. live Ollama `qwen3:4b`)
- `NOT_RUN`: not yet executed

| # | Area | Status | Evidence / Notes |
|---|---|---|---|
| 1 | Local HTTP Server & API | `AUTOMATED_VERIFIED` | Full `node --test` suite + CI + security audit passing |
| 2 | Core UI & Shared App Shell | `AUTOMATED_VERIFIED` | 10+ pages, zero `innerHTML` in shell/beta, zero external URLs |
| 3 | Dark & Light WCAG 2.2 AA Contrast | `AUTOMATED_VERIFIED` | Phase 7.6 gate: 467/467 light, 467/467 dark (PR #274) |
| 4 | Onboarding & Readiness Honesty | `AUTOMATED_VERIFIED` | `/onboarding.html`, `/api/beta/readiness`, honest offline messaging |
| 5 | Disposable Guided Demo (`[DEMO]`) | `AUTOMATED_VERIFIED` | 8 real steps, SHA-256 receipts, full cleanup (`test/phase8-beta.test.js`) |
| 6 | Local-First Feedback & Redaction | `AUTOMATED_VERIFIED` | 10 categories, path/secret redaction, previewable allowlisted export |
| 7 | Opt-In Local Product Metrics | `AUTOMATED_VERIFIED` | Disabled by default, zero tracking, p50/p95 & repeat-days math |
| 8 | Tasks, Reminders & Local Memory | `AUTOMATED_VERIFIED` | Works offline without Ollama; persistence verified in tests |
| 9 | Document Intelligence & Citations | `AUTOMATED_VERIFIED` | Unit/API verified; live Windows real-user doc sets `NOT_RUN` |
| 10 | File Organizer & SHA-256 Undo | `AUTOMATED_VERIFIED` | Preview-first, safe rollback; physical NTFS edge cases `NOT_RUN` |
| 11 | Workflow Studio & Receipts | `AUTOMATED_VERIFIED` | Paused/manual defaults & dry-run verification receipts |
| 12 | Local AI Chat (`qwen3:4b`) | `BLOCKED` | Live Ollama absent in CI sandbox; run `evaluate:acceptance` locally |
| 13 | Windows Installer & Packaging | `PARTIAL` | CI builds unsigned installer + SHA-256; physical Windows install `NOT_RUN` |
| 14 | Independent Human Beta Testing | `NOT_RUN` | Ready to distribute after Phase 8 PR CI completes; zero invented results |
