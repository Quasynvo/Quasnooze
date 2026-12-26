# Quasnooze Private Beta — 25 Real-World User Test Scenarios

Use disposable sample files in `test-fixtures/beta-samples/` or the built-in `[DEMO]` sandbox. Never run destructive tests against real personal files.

Failure classifications: `PASS`, `PARTIAL`, `FAIL`, `UX_CONFUSION`, `ENVIRONMENT_BLOCKED`.

---

## Category A — Install, Onboarding & First Launch (5)

### S01 · Checksum verification & install
- **Objective:** Confirm the tester can verify integrity and install cleanly.
- **Starting conditions:** Windows 10/11 PC with the beta package extracted.
- **Sample data:** `SHA256SUMS.txt` and installer `.exe`.
- **Expected outcome:** `Get-FileHash` matches; installer completes without asking to bypass OS security.
- **Verification:** App appears in Start Menu and launches to local UI.
- **Failure classification:** `FAIL` (mismatch/broken install) / `UX_CONFUSION` (unclear unsigned prompt notice).
- **Optional feedback question:** Was the unsigned build disclosure clear?

### S02 · First-launch readiness honesty (Ollama offline)
- **Objective:** Confirm readiness screen tells the truth when no AI model is running.
- **Starting conditions:** Fresh launch, Ollama stopped.
- **Sample data:** None.
- **Expected outcome:** `/beta.html` shows Ollama/Model as `Attention`, lists tools that work without a model, and shows zero raw stack traces.
- **Verification:** Read status banner and items; verify no fabricated "AI Ready" claim.
- **Failure classification:** `FAIL` if falsely ready.
- **Optional feedback question:** Did you understand what works without installing Ollama?

### S03 · Privacy & permissions onboarding
- **Objective:** Complete the Setup Guide and confirm local-only defaults.
- **Starting conditions:** First launch on `/onboarding.html`.
- **Sample data:** None.
- **Expected outcome:** Permissions clearly summarized; telemetry remains off; local-only voice default preserved.
- **Verification:** Re-check `/beta.html` "Current privacy & permissions" card.
- **Failure classification:** `FAIL` if permissions mismatch onboarding choices.
- **Optional feedback question:** Were any permission labels ambiguous?

### S04 · Optional voice calibration wizard
- **Objective:** Verify calibration layout and microphone fallback.
- **Starting conditions:** Open `/voice-setup.html` (with or without microphone).
- **Sample data:** None.
- **Expected outcome:** All wizard buttons sit cleanly inside the card with zero overlap/clipping; missing mic shows friendly notice.
- **Verification:** Inspect step 1–3 on desktop and narrow window widths.
- **Failure classification:** `UX_CONFUSION` / `FAIL` on overlap or broken flow.
- **Optional feedback question:** Did the wizard explain what happens to voice audio?

### S05 · Restart & state persistence
- **Objective:** Verify app restarts cleanly without losing saved data.
- **Starting conditions:** Add one test task and save onboarding choices.
- **Sample data:** Task title `"Verify restart persistence"`.
- **Expected outcome:** Closing and relaunching retains the task and onboarding state.
- **Verification:** Open Tasks drawer after restart and confirm task exists.
- **Failure classification:** `FAIL` if state resets or errors appear.
- **Optional feedback question:** Did startup feel reasonably fast?

---

## Category B — Everyday Assistant & Local Controls (5)

### S06 · No-model quick task & reminder
- **Objective:** Create and view a task and reminder without requiring Ollama.
- **Starting conditions:** Ollama stopped or running.
- **Sample data:** Task `"Review beta notes"`, reminder `"Check laundry"` in 10 minutes.
- **Expected outcome:** Both save immediately and appear in the Tasks & Reminders drawer.
- **Verification:** Refresh page and confirm persistence.
- **Failure classification:** `FAIL` if blocked waiting for LLM.
- **Optional feedback question:** Were due times easy to read and edit?

### S07 · Local memory save & forget
- **Objective:** Confirm memory facts can be saved, viewed, and deleted.
- **Starting conditions:** Open Memory drawer on `/index.html`.
- **Sample data:** `"Preferred demo folder is beta-samples"`.
- **Expected outcome:** Fact saves, appears in list, and disappears permanently when deleted.
- **Verification:** Refresh page after delete and confirm absence.
- **Failure classification:** `FAIL` if deleted fact returns.
- **Optional feedback question:** Is it clear where memories are stored?

### S08 · Command palette (`Ctrl+K`) navigation
- **Objective:** Jump between core surfaces without using the mouse.
- **Starting conditions:** Any page with the shared shell bar.
- **Sample data:** Search query `"Beta"` and `"Organizer"`.
- **Expected outcome:** Palette opens, filters results cleanly, navigates on `Enter`, closes on `Esc`.
- **Verification:** Confirm URL and focused heading change correctly.
- **Failure classification:** `UX_CONFUSION` / `FAIL`.
- **Optional feedback question:** Which shortcut or destination did you expect to find?

### S09 · Dark & Light theme legibility
- **Objective:** Verify contrast and readability in both themes.
- **Starting conditions:** Toggle theme from the shell bar across `/desktop.html`, `/index.html`, `/organize.html`, `/beta.html`.
- **Sample data:** None.
- **Expected outcome:** All text, placeholders, badges, and buttons remain clearly legible in both themes.
- **Verification:** Visually inspect form inputs, placeholders, and disabled buttons.
- **Failure classification:** `UX_CONFUSION` / `FAIL` on washed-out text.
- **Optional feedback question:** Did any control look hard to read?

### S10 · Live local AI chat turn (requires Ollama)
- **Objective:** Send a prompt to `qwen3:4b` and verify honest local response.
- **Starting conditions:** Ollama running with `qwen3:4b`.
- **Sample data:** `"Summarize three tips for organizing project folders locally."`
- **Expected outcome:** Streamed/completed response arrives without cloud calls or fabricated tool receipts.
- **Verification:** Inspect reply and status indicator; mark `ENVIRONMENT_BLOCKED` if Ollama is offline.
- **Failure classification:** `ENVIRONMENT_BLOCKED` / `FAIL`.
- **Optional feedback question:** How would you rate response clarity and speed?

---

## Category C — Document Intelligence & Citations (5)

### S11 · Register disposable sample folder
- **Objective:** Index `test-fixtures/beta-samples/` safely.
- **Starting conditions:** Open `/documents.html`.
- **Sample data:** `test-fixtures/beta-samples/` (5 sample files).
- **Expected outcome:** Files index cleanly and show accurate counts/types.
- **Verification:** Compare listed file count to folder contents.
- **Failure classification:** `FAIL` on missed/duplicate entries.
- **Optional feedback question:** Were supported file formats clear?

### S12 · Exact keyword search with citations
- **Objective:** Find a specific line and verify source attribution.
- **Starting conditions:** Sample folder indexed.
- **Sample data:** Search query `"Q4 budget variance"`.
- **Expected outcome:** Returns snippet pointing to `sample-project-notes.txt` with citation path.
- **Verification:** Open source file and confirm exact match.
- **Failure classification:** `FAIL` if citation points to wrong file.
- **Optional feedback question:** Were excerpts long enough to judge relevance?

### S13 · Invoice metadata lookup
- **Objective:** Retrieve numeric values accurately without hallucination.
- **Starting conditions:** Sample folder indexed.
- **Sample data:** Search query `"INV-2026-0412"`.
- **Expected outcome:** Snippet shows `$1,240.00` from `sample-invoice-2026.txt`.
- **Verification:** Cross-check exact dollar figure against fixture file.
- **Failure classification:** `FAIL` on altered numbers.
- **Optional feedback question:** Was the source date easy to verify?

### S14 · Compare two sample documents
- **Objective:** Identify key differences between draft and revision notes.
- **Starting conditions:** Sample folder indexed.
- **Sample data:** `sample-project-notes.txt` vs `sample-meeting-summary.md`.
- **Expected outcome:** Side-by-side comparison cites both files accurately.
- **Verification:** Confirm no fabricated sentences appear.
- **Failure classification:** `PARTIAL` / `FAIL`.
- **Optional feedback question:** What comparison detail would help most?

### S15 · Remove folder from index without deleting files
- **Objective:** Confirm unindexing never deletes files on disk.
- **Starting conditions:** Sample folder indexed.
- **Sample data:** `test-fixtures/beta-samples/`.
- **Expected outcome:** Folder disappears from index, while all 5 files remain untouched on disk.
- **Verification:** List folder contents in File Explorer.
- **Failure classification:** `FAIL` if any file is modified or removed.
- **Optional feedback question:** Was the confirmation wording reassuring?

---

## Category D — File Organization & Safe Recovery (5)

### S16 · Preview-first organization plan
- **Objective:** Confirm preview makes zero changes on disk.
- **Starting conditions:** Copy `test-fixtures/beta-samples/` into a temporary folder.
- **Sample data:** Copied sample files.
- **Expected outcome:** Organizer proposes destination folders while leaving originals untouched.
- **Verification:** Check source directory before clicking Execute.
- **Failure classification:** `FAIL` if files move during preview.
- **Optional feedback question:** Were proposed destinations easy to understand?

### S17 · Guided Demo organization + SHA-256 verification
- **Objective:** Execute the `[DEMO]` organization flow safely.
- **Starting conditions:** `/beta.html` → click **Start / Restart Demo**.
- **Sample data:** Built-in disposable `[DEMO]` files.
- **Expected outcome:** Preview, Execute, and Undo steps all succeed with matching SHA-256 hashes in the verification receipt.
- **Verification:** Expand **Latest verification receipt** and confirm `sha256Match: true`.
- **Failure classification:** `FAIL` on hash mismatch.
- **Optional feedback question:** Did the verification receipt give you confidence?

### S18 · Undo restores original paths & contents
- **Objective:** Verify rollback leaves no broken files.
- **Starting conditions:** After executing an organize plan on a disposable copy.
- **Sample data:** Organized disposable sample folder.
- **Expected outcome:** Undo restores every file byte-for-byte to its original path.
- **Verification:** Compare file names and hashes before and after undo.
- **Failure classification:** `FAIL` if any file is lost or altered.
- **Optional feedback question:** Was the Undo action easy to find?

### S19 · Cancel or decline an organize plan
- **Objective:** Verify cancelling produces zero filesystem changes.
- **Starting conditions:** Preview open on disposable folder.
- **Sample data:** Copied sample files.
- **Expected outcome:** Plan cancelled cleanly; activity log shows cancelled status.
- **Verification:** Confirm original directory unchanged.
- **Failure classification:** `FAIL` if partial moves happen.
- **Optional feedback question:** Did cancellation feedback feel immediate?

### S20 · Unapproved path protection
- **Objective:** Verify app refuses to organize folders outside approved roots.
- **Starting conditions:** Open `/organize.html`.
- **Sample data:** Attempt to reference a restricted system folder (e.g. `C:\Windows`).
- **Expected outcome:** Clear refusal message explaining the safety boundary; zero changes made.
- **Verification:** Confirm no operation starts.
- **Failure classification:** `FAIL` if allowed.
- **Optional feedback question:** Was the safety explanation respectful and clear?

---

## Category E — Workflow Automation & Cleanup (5)

### S21 · Create a manual reusable workflow
- **Objective:** Build a paused/manual workflow without auto-running on startup.
- **Starting conditions:** Open `/workflows.html`.
- **Sample data:** Workflow `"Weekly Beta Check"` targeting tasks/docs summary.
- **Expected outcome:** Saves with schedule paused/manual by default.
- **Verification:** Reload `/workflows.html` and verify status.
- **Failure classification:** `FAIL` if it auto-executes unexpectedly.
- **Optional feedback question:** Were workflow steps clear to assemble?

### S22 · Dry-run & receipt verification
- **Objective:** Run a workflow preview and verify receipt honesty.
- **Starting conditions:** Workflow created in S21 or `[DEMO]` workflow step.
- **Sample data:** Disposable `[DEMO]` workflow.
- **Expected outcome:** Receipt lists exact steps completed without fabricated side effects.
- **Verification:** Match receipt timestamp and IDs to actual items.
- **Failure classification:** `FAIL` if receipt claims unperformed work.
- **Optional feedback question:** Did the receipt include enough detail?

### S23 · Guided Demo full cleanup
- **Objective:** Confirm **Remove Demo Data** leaves no clutter behind.
- **Starting conditions:** At least 4 `[DEMO]` steps completed on `/beta.html`.
- **Sample data:** Active `[DEMO]` sandbox.
- **Expected outcome:** Sandbox folder, `[DEMO]` task, reminder, memory, and workflow are removed; personal items remain untouched.
- **Verification:** Check Tasks/Memory/Workflows lists and confirm no `[DEMO]` entries remain.
- **Failure classification:** `FAIL` if demo items linger or personal items disappear.
- **Optional feedback question:** Did cleanup feel predictable and safe?

### S24 · Redacted feedback export inspection
- **Objective:** Confirm feedback exports never leak secrets or personal paths.
- **Starting conditions:** Save a feedback entry containing fake path `C:\Users\TestUser\secret.txt` and fake token `sk-FAKE1234567890abcdef`.
- **Sample data:** Synthetic fake secret strings (never real keys!).
- **Expected outcome:** Preview shows `<USER_PATH>` and `[REDACTED_KEY]`, zero raw secrets, zero conversations.
- **Verification:** Inspect full JSON inside **Redacted export preview**.
- **Failure classification:** `FAIL` on any leaked path or token.
- **Optional feedback question:** Do you feel comfortable sharing this export file?

### S25 · Opt-in local metrics toggle & clear
- **Objective:** Verify metrics are off by default and cleanly erasable.
- **Starting conditions:** Open `/beta.html` Local Product Metrics section.
- **Sample data:** Toggle on, run 1 demo step, inspect raw JSON, then click **Clear metrics**.
- **Expected outcome:** Disabled by default; counts only increment while enabled; Clear resets counters to zero/null.
- **Verification:** Expand **Inspect raw local metrics JSON** before and after clear.
- **Failure classification:** `FAIL` if metrics record while disabled or persist after clear.
- **Optional feedback question:** Are the metric labels transparent and useful?
