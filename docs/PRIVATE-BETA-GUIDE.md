# Quasnooze Private Beta Guide & Independent Tester Plan

> **Maturity:** `ENGINEERING_PREVIEW` (`productionReady: false`)
> **Build notice:** Current Windows installers are **unsigned development builds**. Do not bypass Windows SmartScreen or security controls unless you intentionally trust the build you compiled/verified from checksums.

---

## 1. Private Beta Package Checklist

Every private beta bundle should match a single commit SHA and include:

- Windows installer (`.exe`) built by the Windows installer workflow
- `SHA256SUMS.txt` matching the exact installer filename and byte hash
- Build manifest (`gitCommitSha`, `appVersion`, `buildDate`, `signed: false`)
- Redacted validation report from `npm run validate:windows`
- This getting-started & troubleshooting guide
- Disposable sample documents folder (invoices, two proposal versions, messy demo folder)
- Known limitations summary (live local model quality, physical voice calibration, unsigned binary)

No automatic telemetry, cloud uploads, or background model downloads occur.

---

## 2. Getting Started (No Terminal Required for Daily Use)

1. Verify the installer SHA-256 checksum against `SHA256SUMS.txt`.
2. Launch the installer and open **Quasnooze** from the Start menu.
3. Follow the onboarding screen:
   - Choose your timezone (defaults to your computer's timezone; editable in Settings).
   - Keep **Local-only privacy** enabled (default).
   - If **Ollama** is already running with `qwen3:4b`, Quasnooze connects automatically.
   - If Ollama is missing or stopped, deterministic features (tasks, reminders, document search, file preview/undo, Recovery Center) still work offline; AI chat clearly explains what needs Ollama.
4. Try your first action using a **disposable sample folder** before approving any personal directory.
5. To remove your data later, use **Settings → Privacy & Data** (clear history, forget facts, revoke folder permissions, clear demo data) or uninstall and choose whether to keep or delete your local data folder.

---

## 3. Five Everyday User Journeys (Disposable Data Only)

| Journey | Goal | What to verify |
|---|---|---|
| **A — Productivity** | Add 2 tasks, fix a due date, set a reminder, cancel 1 item, restart app | Exact items & local timestamps persist after closing and relaunching |
| **B — Private Documents** | Approve disposable folder, index, ask grounded question, compare v1 vs v2, save comparison | Citations point to real lines; saved comparison exists on disk |
| **C — Safe File Organization** | Preview messy sample folder, exclude PDFs, approve move, undo | PDFs untouched; externally edited file preserved during undo |
| **D — Recurring Automation** | Create Friday 5 PM weekly summary, resolve folder, approve, run twice across restart | Separate dated reports created; prior report remains byte-identical |
| **E — Offline Mode** | Stop Ollama, use tasks/reminders/search, restart Ollama | Clear offline message (no cloud fallback); AI chat recovers smoothly |

---

## 4. Known Limitations & Troubleshooting

- **Unsigned build warning:** Expected until code signing is configured. Verify `SHA256SUMS.txt` first.
- **No model installed / Ollama stopped:** Start Ollama locally and verify with `ollama list`. Quasnooze never downloads a model without your explicit choice.
- **Voice calibration:** Local-only mode blocks browser `SpeechRecognition` because browsers cannot guarantee on-device processing. Use text input or a configured local loopback Whisper/native Windows voice host.
- **Invalid/ambiguous dates:** Nonexistent dates (e.g. Feb 29 on non-leap years) and DST spring-forward gaps are refused instead of guessed; repeated DST fall-back times ask which occurrence you mean.
- **Feedback export:** Use the built-in redacted feedback export; review the file for personal text before sharing.

---

## 5. Lightweight Independent Tester Plan (5 Testers)

> **Current status:** **`NOT_RUN`** — no external human tester sessions have been fabricated or executed yet.

Recruit **5 independent testers** who have not seen Quasnooze's source code. Give each tester the beta package and disposable sample folder — **zero developer assistance during the session**.

### Voluntary, Privacy-Preserving Metrics Collected

| Metric | How recorded | Status |
|---|---|---|
| Installation success | Yes / No + any friction note | `NOT_RUN` |
| Time to first useful action | Minutes from launch to first completed task | `NOT_RUN` |
| Unassisted task completion | Count of Journeys A–E completed without help | `NOT_RUN` |
| Clarification failures | Cases where the assistant asked needlessly or failed to ask | `NOT_RUN` |
| Incorrect actions / wrong dates | Any action differing from tester intent | `NOT_RUN` |
| False completion claims | Any "done" claim contradicted by disk/UI | `NOT_RUN` |
| Recovery success | Ability to undo, cancel, or recover after stopping Ollama | `NOT_RUN` |
| User confidence (1–5) | Voluntary post-session rating | `NOT_RUN` |
| Willingness to use again | Voluntary Yes / Maybe / No | `NOT_RUN` |
| Repeat usage after 3–7 days | Voluntary follow-up check | `NOT_RUN` |
