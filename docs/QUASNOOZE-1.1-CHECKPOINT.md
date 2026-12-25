# Quasnooze 1.1 Implementation Checkpoint

- **Branch**: `arena/1e819013-quasnooze`
- **Base commit**: `d081b8127fc86e57c9f02ea3d35b800a34fd7802` (`main`)
- **Environment**: Linux sandbox, Node `v22.22.3`, zero-dependency core
- **Updated**: 2026-12-25

## Completed Batches

### Batch 1 — Execution Correctness & Voice Stream Lifecycle (`2e7099d`)
- **`src/verify.js`**: Added unified `EXECUTION_STATUS` and `resolveExecutionStatus()`; tightened numeric `calculator`, `add_task`, `remind`, and `remember` verification with `recordId`/state/time/channel/address checks; guarded non-string `write_file` content; returned structured verification `evidence`.
- **`src/tools.js`**: Replaced predictable `add_task` and `remind` IDs with `crypto.randomBytes(3)` hex suffixes.
- **`src/skills/compiler.js`**: Passed `{ workspaceRoots: config.workspaceRoots }` into `classifyCommand()`.
- **`src/skills/replay.js` & `src/cli.js`**: Reported `executionStatus`, `allVerified`, `verified`, `unverified`, and `resumedFrom`; added `AbortSignal`, `resumeFrom`, and `freshConsent` handling; wrapped `verify()` calls in `try/catch`; aligned CLI replay summary with real verification counts.
- **`src/agent/workflow.js`, `src/agent/receipts.js`, `src/agent.js`**: Added `WorkflowLimitError` refusing empty/oversized goals; enforced `0o600` tmp file write + cleanup in workflows; propagated `verificationStatus`/`executionStatus` onto frozen receipts and `verification` metadata onto `finishExecution`.
- **`src/voice/stream.js`**: Added strict base64 validation and pre-aborted `sendChunk()` guard; replaced broken `next()` waiters and `finish()` polling with FIFO single-waiter queue, `idleWaiters`, and `inFlight`/`finalQueued` guards; cleaned up abort listeners; forced terminal events past `maxEvents`.
- **Tests**: Added/updated regression coverage in `test/verify.test.js`, `test/skill-compiler.test.js`, `test/agent-workflow.test.js`, and `test/voice-stream.test.js`.

### Batch 2 — Security Containment, Workflow B Integrity & Atomic Doctor State (`2e7099d`)
- **`src/path-containment.js` & `src/tools.js`**: Shared `PROTECTED_RELATIVE_PATHS`, `isProtectedPath()`, and `isSensitiveEnvFile()` across both `tools.js` and `risk.js`.
- **`src/risk.js`**: Synced all 12 catastrophic `DENY` patterns into `screen()`; checked `isProtectedPath()` on `cwd` and path-shaped arguments plus `isSensitiveEnvFile()`; expanded `looksLikePath` to cover bare/parent traversal (`..`), Windows separators (`\\`), and absolute paths.
- **`src/tools.js`**: Added `FILE_DIGEST_MAX_BYTES` (16 MB) and `digestFileIfSmall()`; journaled optional `sha256`/`bytes` in file-action batches; verified post-`rename()` digests (`integrityVerified`) in `moveToTrash()` and `applyFileStep()`; refused unsafe `undo_last` rollback when destination file contents changed after the batch.
- **`src/doctor.js`**: Hardened `writeState()` with atomic `${path}.${process.pid}.tmp` writes, `mode: 0o600`, and best-effort tmp cleanup.
- **Tests**: Added regression coverage in `test/risk.test.js` and `test/tools.test.js`. Fixed JSDoc wording in `src/path-containment.js` so `test/env-docs.test.js` does not mistake dotenv filename examples for `process.env` reads.

### Batch 3 — Zero-Polling Backpressure, Secret/Store Durability, HTTP Auth & Windows Paths
- **`src/voice/stream.js`**: Replaced the remaining `setTimeout(5)` backpressure polling loop in `transcribeStream()` with deterministic `waitForCapacity()`; moved `pendingZeroWaiters` before early-abort `cancel()` to prevent a TDZ `ReferenceError`; woke `pendingZeroWaiters` and `capacityWaiters` on `close()`; broke cleanly when `limits.maxQueue < 1` or stream finishes.
- **`src/store.js`**: Hardened `atomicWrite()` to write tmp files with `mode: 0o600`, enforce `chmodSync(tmp, 0o600)`, and clean up `.tmp` files on error.
- **`scripts/setup.js`**: Switched `.env` writes to atomic `${ENV_PATH}.${process.pid}.tmp` with `mode: 0o600`, `chmodSync`, and cleanup; applied `chmodSync(backup, 0o600)` and cross-platform `basename(backup)` on `.env` backups; added tmp cleanup for `profile.md` writes.
- **`src/config.js`**: Expanded Windows-style backslash tilde workspace roots (`/^~(?=$|[/\\])/`).
- **`src/server.js`**: Used constant-time `timingSafeEqual` key matching in `authorised()` and cookie issuance; parsed `selfPort` with `URL` so IPv6 loopback hosts (`[::1]:port`) match same-origin CORS checks accurately; enforced bounded raw upload size on `POST /api/voice/stream` even without `Content-Length`.
- **Tests**: Added regression tests in `test/voice-stream.test.js` and `test/hardening.test.js`.

### Batch 4 — CodeQL Alert Remediation & Router Callback Attribution
- **`src/tools.js`**: Eliminated the `lstatSync` → `readFile` TOCTOU race condition flagged by CodeQL (`src/tools.js:280`) in `digestFileIfSmall()` by opening once with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, checking `handle.stat()`, and streaming SHA-256 over a 64 KB buffer with a hard `FILE_DIGEST_MAX_BYTES` (16 MB) cap and `handle.close()` in `finally`.
- **`src/store.js`**: Eliminated the path-based `chmodSync(tmp, 0o600)` alert flagged by CodeQL (`src/store.js:52`) in `atomicWrite()` by opening the temp file descriptor once (`openSync(tmp, "w", 0o600)`), applying best-effort `fchmodSync(fd, 0o600)`, writing and `fsyncSync()`-ing via the same descriptor, and closing in `finally` before `renameSync()`.
- **`scripts/setup.js`**: Switched atomic `profile.md` and `.env` temp writes to the same descriptor-based `openSync` + `fchmodSync` + `writeFileSync(fd)` pattern.
- **`src/router.js`**: Tracked `deltaError` inside `ResilientRouter` so exceptions thrown by the caller's `onDelta` callback propagate directly instead of being misclassified as backend outages / `STREAM_CUT` or triggering fallback retries.
- **Tests**: Added regression test in `test/router.test.js` (`caller onDelta errors propagate without blaming the backend or retrying fallback`).

### Batch 5 — Atomic Owner-Only Backup, Export & Skill Enablement Writes
- **`src/backup.js`**: Added `atomicWriteOwnerFile()` (`assertNoSymlink()`, `mkdirSync(..., { mode: 0o700 })`, `openSync(tmp, "w", 0o600)` + `fchmodSync` + `writeFileSync(fd)` + `fsyncSync` + `closeSync` + `renameSync` + best-effort `unlinkSync` cleanup) and routed `writeBackup()`, `writeCollection()`, and `pre-restore` backup snapshots through it.
- **`src/export.js`**: Hardened `writeExport()` to refuse symlink targets, create parent dirs with `mode: 0o700`, and write owner-only `0o600` exports atomically via an open descriptor with `fsyncSync()` and tmp cleanup.
- **`src/skills/loader.js`**: Hardened `writeEnablement()` to refuse symlinked `skills-enabled.json` targets and persist enablement records atomically via an open `0o600` descriptor with `fsyncSync()` and tmp cleanup.
- **Tests**: Added symlink-refusal & atomic no-leftover-tmp regression tests in `test/backup-restore.test.js`, `test/export-cost.test.js`, and `test/skills-loader.test.js`.

### Batch 6 — Compiled Skill Registry Containment/Atomicity & Scheduler Catch-Up Logging
- **`src/skills/registry.js`**: Replaced prefix-only `abs.indexOf(SKILLS_ROOT) !== 0` checks (which matched sibling directories like `<data>/skills-evil/...`) with strict `isStrictlyInsideSkills(abs)` (`abs.startsWith(SKILLS_ROOT + sep)`) and exact `root !== SKILLS_ROOT` check; routed `writeApprovals()` and `saveSkill()` through `atomicWriteSkillFile()` (`mkdirSync(..., { mode: 0o700 })`, symlink refusal, `openSync(tmp, "w", 0o600)` + `fchmodSync` + `writeFileSync(fd)` + `fsyncSync` + `closeSync` + `renameSync` + tmp cleanup).
- **`src/scheduler.js`**: Logged startup catch-up `tick()` errors via `log.warn?.(...)` instead of silently swallowing them.
- **Tests**: Added regression test in `test/skill-compiler.test.js` (`saveSkill and approveSkill write owner-only 0o600 files atomically and refuse symlink overwrites`).

## Merged PR History (`origin/main`)
- **PR #256** (Batches 1–3): merged to `main` as `af4f99b689879071faf410adab81d092a596141b`
- **PR #257** (Batches 4–5): merged to `main` as `4df3af29d38e0177a5cab576a4affc1c4ede98fd`
- **PR #258** (Batch 6): merged to `main` as `a77ee7cd536994b02bb6ada2f3e3df1d70465b20`

## Phase 2 Product Engineering Changes (Current Branch)
- **Milestone A — Desktop UI & Accessibility Testing**:
  - Updated `scripts/check-desktop-ui.cjs` to fall back `playwright` → `playwright-core`, honor `QUASNOOZE_CHROMIUM_EXECUTABLE`, auto-start a disposable loopback static server with synthetic `/api/*` data, check `desktop.html`, `index.html`, `cosmic.html?demo=1`, `visualizer.html`, and `voice.html`, verify XSS safety & Tasks/Reminders drawer, and save screenshots to `QUASNOOZE_UI_SCREENSHOT_DIR`.
  - Fixed `public/desktop.html` missing `type="button"` attributes on non-submit buttons and `public/desktop.js` hardcoded `'en-IN'` clock locale.
  - Enhanced `public/index.html` with `aria-label`s, safe `textContent` rendering for remembered facts, and live Tasks & Reminders panels in the Memory & Status drawer.
  - Added `.github/workflows/ci.yml` `desktop-ui` job (`ubuntu-latest`) installing `playwright-core` + Chromium without modifying runtime dependencies, running both UI & accessibility checks, and uploading screenshot artifacts.
- **Milestone B — Hardware-Aware Onboarding & Windows Installation**:
  - Added `recommendOllamaModel()` in `src/model-choice.js` (`<6 GB → qwen3:1.7b`, `6–12 GB → qwen3:4b`, `12+ GB → qwen3:8b`, plus low-disk warnings and pull commands).
  - Wired RAM-based model recommendations, interrupted-pull resume hints, and `npm run desktop:doctor -- --mic` guidance into `scripts/setup.js`.
- **Milestone C — Real AI Performance & Intelligence Benchmark**:
  - Fixed throughput math bug in `scripts/braincheck.js` by separating prompt processing (`ttft`) from generation duration (`total - ttft`).
  - Added `scripts/benchmark-real.js` (`npm run benchmark:real`) covering chat, multi-turn context, tool selection, argument extraction, ambiguous clarification, unsupported refusal, document grounding, memory recall, malformed-tool recovery, cancellation, and disconnect handling with Ollama native `prompt_eval_duration`/`eval_duration` separation, p50/p95 latencies, peak RSS, CPU delta, quantization, hardware, and git commit metadata (`--fixture` explicitly labeled non-real; exit `2` `BLOCKED` when Ollama unreachable).
- **Milestone F — One-Command Local Validation**:
  - Added `scripts/validate-product.js` (`npm run validate:product`) and `scripts/validate-product.ps1` reporting strictly `PASS`/`FAIL`/`BLOCKED`/`NOT RUN`/`NOT APPLICABLE` without sensitive user data.
- **Tests**: Added `test/phase2-product.test.js` covering hardware recommendations, throughput math separation, benchmark CLI contracts, Workflow 1 document intelligence, and UI hygiene guards.

## Phase 2 Milestone Status Matrix

| Original Milestone | Status | Evidence / Notes |
| --- | --- | --- |
| Milestone A — Desktop UI & Accessibility Testing | PARTIALLY IMPLEMENTED | Scripts upgraded, UI/a11y bugs fixed, CI `desktop-ui` job added. Chromium binary download is `BLOCKED BY ENVIRONMENT` in this sandbox (`cdn.playwright.dev` ECONNRESET); will execute on GitHub Actions `ubuntu-latest` on push. |
| Milestone B — Windows Installation & First-Run Experience | PARTIALLY IMPLEMENTED | Hardware-aware model recommendation, resume hints, and doctor guidance implemented in `src/model-choice.js` & `scripts/setup.js`. Full interactive Windows installer, upgrade/repair/uninstall, and live mic/speaker setup remain `NOT RUN` (require physical Windows 10/11 desktop). |
| Milestone C — Real AI Performance & Intelligence | IMPLEMENTED BUT UNVERIFIED | `scripts/braincheck.js` math bug fixed and `npm run benchmark:real` implemented & verified in `--fixture` and offline `BLOCKED` modes. Live Ollama `qwen3:4b` run is `BLOCKED BY ENVIRONMENT` (no Ollama daemon/weights in sandbox). |
| Milestone D — Complete Voice Product Experience | NOT STARTED (hardware eval BLOCKED) | Existing stream hardening merged in PR #256/#257; interactive calibration wizard and physical mic Indian English accuracy tests remain `NOT RUN`. |
| Milestone E — Three Flagship Workflows | PARTIALLY IMPLEMENTED | Workflow 1 (`searchDocuments`) verified end-to-end in `test/phase2-product.test.js`; Workflow 2 file journaling & Workflow 3 skill compile/approval/replay already covered by unit tests merged in PR #256–#258. Full interactive UI/LLM end-to-end run pending live model + browser. |
| Milestone F — One-Command Local Validation | IMPLEMENTED AND VERIFIED | `npm run validate:product` and `scripts/validate-product.ps1` implemented and executed locally with honest `PASS`/`BLOCKED`/`NOT RUN`/`NOT APPLICABLE` statuses. |

## Remaining Limitations
1. **Browser Chromium execution**: Sandbox egress blocks `cdn.playwright.dev`; verify real Chromium execution and screenshots in the new GitHub Actions `desktop-ui` job.
2. **Interactive Windows runtime & installer verification**: Automated compile/contract checks pass on Windows CI; interactive Windows 10/11 validation requires a physical desktop host (`pwsh -File scripts/validate-product.ps1 -RealModel`).
3. **Real Ollama `qwen3:4b` benchmark**: Never fabricate real-model results; run `npm run benchmark:real -- --model qwen3:4b --out benchmark-real.json` on a host with Ollama running.
4. **Physical microphone / hardware STT evaluation**: Remains `NOT RUN` until executed on real hardware with explicit user consent.
