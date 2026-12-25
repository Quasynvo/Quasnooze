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

## Validation Matrix

| Check | Status | Evidence |
| --- | --- | --- |
| Full automated test suite (`node --test`) | PASS | 1343/1343 passed on Batch 5; 1343/1344 on Batch 6 full run with 1 test-arg typo, then fixed test suite 27/27 PASS (`skill-compiler.test.js`) |
| PR #257 merged | PASS | Merged to `main` as `4df3af2` (CodeQL alerts cleared) |
| GitHub Actions `test (22/24/26)` & `smoke` (PR #257) | PASS | All passed on `305fccd` |
| GitHub Actions `Windows companion compile and contract tests` (PR #256) | PASS | Passed on PR #256 (`5618b34`, 1m26s) |
| GitHub Actions `Gitleaks`, `OSV-Scanner`, `Semgrep`, `Trivy`, `zizmor`, `Dependency review` (PR #257) | PASS | All passed on `305fccd` |
| Security & safety self-check (`node scripts/audit.js`) | PASS | 26/26 guard rails passed |
| Committed benchmark freshness (`node scripts/bench.js --check --no-suite`) | PASS | `bench: fresh` |
| Desktop UI & accessibility scripts (`scripts/check-desktop-*.cjs`) | BLOCKED | `playwright-core` is not installed in this sandbox |
| Physical Windows interactive installer & live companion UX | BLOCKED | Automated compile/contract tests passed on Windows CI; interactive desktop host remains unavailable |
| Real local model inference benchmarks (`ollama`, `qwen3:4b`) | BLOCKED | No Ollama daemon or model weights available in sandbox |
| Physical microphone / hardware STT capture benchmarks | BLOCKED | No audio hardware available in sandbox |

## Remaining Limitations & Next Batch
1. **Interactive Windows runtime & installer verification**: Automated `Windows companion compile and contract tests` pass in CI; interactive Windows 10/11 validation of `desktop/windows.ps1`, ACLs, upgrade/repair/uninstall, and `ollama` wizard setup still needs a live desktop machine.
2. **Real-model & hardware benchmarks**: Synthetic/fast-path/mocked checks are fresh; real `qwen3:4b` latency/RAM/routing benchmarks and physical mic STT benchmarks remain unexecuted until run on target hardware.
3. **Desktop UI & accessibility automation**: Run `scripts/check-desktop-accessibility.cjs` and `scripts/check-desktop-ui.cjs` in an environment with `playwright-core` installed.
4. **GitHub/PR status**: PR #256 is open from `arena/1e819013-quasnooze` → `main` without merging or publishing releases.
