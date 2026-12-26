# Troubleshooting Guide — Quasnooze Private Beta

## 1. "Local AI engine (Ollama) — Attention"
- Confirm Ollama is installed and running (`ollama list` in PowerShell).
- Pull a model if none are installed: `ollama pull qwen3:4b`.
- Return to `/beta.html` and click **Re-check**.
- Note: tasks, reminders, memory, document search, file organization, and manual workflows still work without Ollama.

## 2. SmartScreen warning on unsigned beta installer
- Verify the installer hash against `SHA256SUMS.txt` using `Get-FileHash`.
- Only proceed with builds obtained from the trusted GitHub Actions artifact or project maintainer.
- **Do not disable Windows Defender or OS security policies globally.**

## 3. Microphone not detected or voice calibration fails
- Check **Windows Settings → Privacy & security → Microphone**.
- Close other apps exclusively locking the mic.
- If no microphone is available, continue with typed chat — voice is strictly optional.

## 4. Port already in use / app won't start
- Check if another Quasnooze window is already running in Task Manager.
- Close the old instance and relaunch.

## 5. File organizer refuses a folder
- By design, system directories (like `C:\Windows` or `Program Files`) are blocked.
- Choose a user project folder or use the disposable `[DEMO]` sandbox / `test-fixtures/beta-samples/`.

## 6. Undo reports a mismatch or skipped file
- Check whether a file was renamed, edited, or deleted outside Quasnooze after execution.
- Save a **File Organizer & Undo** feedback note (without private file contents) so we can investigate.

## 7. Clean reset / uninstall
- Click **Remove Demo Data** on `/beta.html` if you ran the Guided Demo.
- Uninstall via **Windows Settings → Apps → Installed apps**.
- Optionally back up and delete `%APPDATA%\Quasnooze` for a completely clean slate.
