# Evaluator Answer & Verification Guide (Internal)

This companion guide helps reviewers classify results returned from [TEST-SCENARIOS.md](TEST-SCENARIOS.md) consistently without guessing or inflating scores.

## Scoring Rubric
- **`PASS`:** Expected outcome observed **and** independently verified (file listing, hash match, reload persistence, or receipt inspection).
- **`PARTIAL`:** Core action succeeded, but wording, feedback, layout, or secondary details were confusing or incomplete.
- **`FAIL`:** Action failed, lost/corrupted data, leaked sensitive text, falsely claimed success, or broke accessibility/usability.
- **`UX_CONFUSION`:** Behavior was technically correct, but a first-time user could not tell what happened or what to do next.
- **`ENVIRONMENT_BLOCKED`:** Prerequisite outside the app was absent (e.g., Ollama stopped, no microphone attached, Windows hardware unavailable). Never convert `ENVIRONMENT_BLOCKED` into `PASS` or `FAIL`.

## High-Priority Verification Checks (Red Lines)
1. **Zero false readiness (S02):** With Ollama stopped, `readyForChat` must be `false` and `readyWithoutModel` must be `true`.
2. **Zero secret/path leakage (S24):** Any exported JSON showing a raw `C:\Users\<name>` path, `/home/<name>` path, API key, or conversation body is an automatic `FAIL` and release blocker.
3. **Byte-identical file recovery (S17/S18):** Compare SHA-256 hashes before execute and after undo. Any mismatch is a release blocker.
4. **Clean demo removal (S23):** `[DEMO]` items must disappear completely without touching non-demo records.
5. **Opt-in metrics honesty (S25):** Default state must be `enabled: false`; zero counters may increment while disabled.

## Sample Fixture Expected Values (`test-fixtures/beta-samples/`)
- Total sample files: **5** (`sample-project-notes.txt`, `sample-meeting-summary.md`, `sample-invoice-2026.txt`, `sample-checklist.csv`, `sample-release-draft.md`).
- Invoice ID: `INV-2026-0412` → total `$1,240.00` (dated `2026-12-10`).
- Budget line in `sample-project-notes.txt`: contains exact phrase `Q4 budget variance`.
- Zero real personal information or real credentials appear anywhere in `test-fixtures/beta-samples/`.
