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

## Validation Matrix

| Check | Status | Evidence |
| --- | --- | --- |
| Full automated test suite (`node --test`) | PASS | 1339/1339 passed, 0 failed, 0 skipped, 71.2s (`npm run verify`) |
| Security & safety self-check (`node scripts/audit.js`) | PASS | 26/26 guard rails passed (`npm run verify`) |
| Committed benchmark freshness (`node scripts/bench.js --check --no-suite`) | PASS | `bench: fresh` (`npm run verify`) |
| Focused Batch 3 tests (`voice-stream`, `voice-stream-http`, `hardening`) | PASS | 53/53 passed, 0 failed, 6.1s |
| Desktop UI & accessibility scripts (`scripts/check-desktop-*.cjs`) | BLOCKED | `playwright-core` is not installed in this sandbox |
| Physical Windows companion & installer validation (`desktop/windows.ps1`) | BLOCKED | Linux sandbox; no Windows host available |
| Real local model inference benchmarks (`ollama`, `qwen3:4b`) | BLOCKED | No Ollama daemon or model weights available in sandbox |
| Physical microphone / hardware STT capture benchmarks | BLOCKED | No audio hardware available in sandbox |

## Remaining Limitations & Next Batch
1. **Windows runtime & installer verification**: Needs a real Windows 10/11 machine to validate `desktop/windows.ps1`, `~\Documents` path handling end-to-end, ACL behavior, upgrade/repair/uninstall flows, and `ollama` wizard setup.
2. **Real-model & hardware benchmarks**: Synthetic/fast-path/mocked checks are fresh; real `qwen3:4b` latency/RAM/routing benchmarks and physical mic STT benchmarks remain unexecuted until run on target hardware.
3. **Desktop UI & accessibility automation**: Run `scripts/check-desktop-accessibility.cjs` and `scripts/check-desktop-ui.cjs` in an environment with `playwright-core` installed.
4. **GitHub/PR hygiene**: Changes remain on branch `arena/1e819013-quasnooze` without merging into `main`, publishing releases, or modifying external state.
