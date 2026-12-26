# Phase 10 — Production Pathway Audit, Release Blockers & User Error Contract

**Baseline:** PR #276 (`bd439d4`) · **Status:** `ENGINEERING_PREVIEW` (`productionReady: false`)

---

## 1. Production Pathway Audit (Step 4)

Every user-visible surface classified strictly on actual runtime execution path:

| Surface | Classification | Actual Execution Path | Notes |
|---|---|---|---|
| **Connected Flagship Journey (`/beta.html`)** | `Production integrated` | `docLibrary` → `fileOrganizer` → `workflowStudio` (`createWorkflow` / `executeWorkflow` / `approval.gate` / `report.save` / `undoBatch`) | Rewritten in Phase 10 (`src/beta-flagship.js`). Zero `renameSync()`, zero direct `workflows.json` writes, zero prose-only workflow stubs. |
| **8-Step Guided Demo (`/beta.html`)** | `Production integrated` (sandboxed) | Real task/reminder/memory/workflow callbacks + isolated `data/beta-demo-sandbox/` SHA-256 verification | Demo activity isolated from `betaMetrics` (`src/server.js`). |
| **Private Beta Feedback (`/beta.html`)** | `Production integrated` | `src/beta-feedback.js` (`0o600` atomic JSON, redaction, previewable allowlisted export) | Zero auto-upload or public issue creation. |
| **Opt-in Local Metrics (`/beta.html`)** | `Production integrated` | `src/beta-metrics.js` (`enabled: false` default) | Zero third-party tracking; zero conversation contents. |
| **Document Intelligence (`/documents.html`)** | `Production integrated` | `src/document-library.js` (index, freshness check, search, compare, citations) | Verified in unit tests & Phase 10 flagship replay. |
| **File Organizer (`/organize.html`)** | `Production integrated` | `src/file-organizer.js` (preview, `planHash`, conflict skip, journal, SHA-256 undo) | External edits after preview protected cleanly (skipped without overwrite). |
| **Workflow Studio (`/workflows.html`)** | `Production integrated` | `src/workflows.js` (`ACTION_CATALOG`, typed params, drift checks, idempotency, checkpoints, fd-level SHA-256 `report.save`) | Fixed missing `existsSync` import in `checkDrift` (`docs.compare`) caught by Phase 10. |
| **Tasks, Reminders & Memory (`/index.html`)** | `Production integrated` | `src/store.js` + `/api/tasks`, `/api/reminders`, `/api/memory` | Works completely offline without Ollama. |
| **Onboarding & Readiness (`/onboarding.html`, `/beta.html`)** | `Production integrated` | `src/onboarding.js`, `collectSystemDiagnostics`, `/api/beta/readiness` | Honest offline status (`readyForChat: false`, `readyWithoutModel: true`). |
| **Activity & Recovery (`/desktop.html#activity`)** | `Production integrated` | `reconcileInterruptedExecutions`, `listRecoveryIssues` | Never auto-replays uncertain side effects. |
| **Voice Calibration & Chat (`/voice-setup.html`, `/voice.html`)** | `Unavailable without hardware` | Real mic/provider contract; synthetic speech corpus only | Physical Windows mic testing pending. |
| **Open-ended AI Chat (`qwen3:4b`)** | `Unavailable without model` | Local Ollama provider | Live `qwen3:4b` eval pending user-local run. |

---

## 2. Real Bugs Caught & Fixed During Phase 10

1. **`src/beta-flagship.js` prototype bypass (Finding 1):** Replaced direct `renameSync()` and prose-string workflow storage with real `docLibrary`, `fileOrganizer`, and `workflowStudio` calls, including approval pause/resume, report SHA-256 verification, replay on a second project, duplicate-trigger prevention, and real `undoBatch`.
2. **`src/workflows.js` latent `ReferenceError`:** `checkDrift()` called `existsSync(lp)` for `docs.compare` without importing `existsSync` from `node:fs` — fixed in Phase 10.
3. **`scripts/endurance-app.js` driver-vs-backend measurement confusion (Finding 2):** Added loopback `GET /api/beta/runtime-stats` on the real backend process (cross-platform Windows + Linux, zero `/proc` dependency), separated `backend` / `driver` / `browser` / `windowsCompanion` / `ollamaModelServer`, added real approval-gate & doc-search cancellations, and added manual `.github/workflows/endurance.yml`.

---

## 3. Release Blocker Status (Step 7)

| Blocker | Reason / Source | Can resolve in CI? | Requires HW / Human / Creds | Status |
|---|---|---|---|---|
| **Flagship workflow bypassed production engines** | `src/beta-flagship.js` | Yes | No | **RESOLVED (Phase 10)** |
| **`workflows.js` missing `existsSync` on `docs.compare`** | `src/workflows.js:870` | Yes | No | **RESOLVED (Phase 10)** |
| **Endurance driver-vs-backend measurement mix** | `scripts/endurance-app.js` | Yes | No | **RESOLVED (Phase 10)** |
| **Live Ollama `qwen3:4b` intelligence eval** | No GPU/model in CI sandbox | No | Local Ollama (`qwen3:4b`) | **OPEN (External)** |
| **Physical Windows 10/11 install & mic check** | Headless Linux/Windows CI runners | No | Physical Windows PC + mic | **OPEN (External)** |
| **Independent human beta testing (5 users)** | Zero external participants run yet | No | Human testers | **OPEN (External)** |
| **Windows Authenticode code signing** | Unsigned beta installer | No | Code-signing certificate | **OPEN (External)** |
| **Competitor hands-on benchmark runs** | 30 tasks ready; paid/external installs unauthorized | No | Authorized local HW | **OPEN (`NOT_RUN`)** |

---

## 4. User-Facing Recoverable Error Contract (Step 8)

All recoverable failures in `/beta.html` and core APIs follow five plain-language elements (zero raw stack traces shown to normal users, expandable technical details only):
1. **What happened** (e.g., Ollama unreachable, file changed after preview, missing required parameter)
2. **Whether any work was completed** (e.g., "0 files moved while awaiting approval")
3. **Whether user data was affected** (e.g., "Your existing edit was preserved intact")
4. **What Quasnooze can do next** (e.g., keep deterministic tools active, pause at safe checkpoint, skip drifted file)
5. **What action the user can take** (e.g., start Ollama, refresh preview, undo batch, export redacted diagnostics)
