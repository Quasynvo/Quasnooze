# Getting Started — Quasnooze Private Beta (Windows)

Welcome to the Quasnooze Private Beta. Quasnooze is a **local-first desktop AI workspace** designed to run privately on your PC with no mandatory cloud account or telemetry.

> **Important disclosure (unsigned development build):** Internal beta builds are currently **unsigned**. Windows SmartScreen or security prompts may warn about an unrecognized publisher. **Do not disable or bypass Windows security controls** to run untrusted software. Only install builds you received directly from the project's trusted GitHub Actions artifact or authorized repository maintainer after verifying the included `SHA-256` checksum.

## Supported platforms & recommended hardware
- **OS:** Windows 10 (64-bit) or Windows 11 (64-bit)
- **RAM:** 8 GB minimum for core non-AI tools; **16 GB recommended** for running a local LLM (`qwen3:4b`) comfortably
- **Disk:** ~5 GB free (installer + local model weights if you install Ollama)
- **Network:** Optional — only needed if you choose to download a local model via Ollama

## What works without installing an AI model?
Even before Ollama is running, you can use:
- Time, date, and calculator tools
- Tasks, reminders, and local memory
- Private document indexing, search, and source citations
- Preview-first file organization with SHA-256-verified undo
- Manual workflows with verification receipts
- Beta Readiness, Guided Demo (`[DEMO]`), and local-first Feedback

## Installation & first launch
1. Verify the downloaded installer's SHA-256 hash against `SHA256SUMS.txt` in the beta package:
   ```powershell
   Get-FileHash .\Quasnooze-Setup.exe -Algorithm SHA256
   ```
2. Run the installer and follow the prompts (no admin bypasses required for per-user install).
3. Launch **Quasnooze** from the Start Menu.
4. Complete the **Setup Guide** (`/onboarding.html`): privacy preferences, optional local model check (Ollama), and optional voice calibration.
5. Open **Beta & Feedback** (`/beta.html` or via **More → Beta & Feedback** or `Ctrl+K`) to verify readiness and optionally try the disposable **Guided Demo**.

## Local AI model setup (optional, for open-ended chat)
1. Install [Ollama](https://ollama.com) from its official site.
2. Pull the recommended local test model:
   ```powershell
   ollama pull qwen3:4b
   ```
3. Return to **Beta & Feedback** and click **Re-check**.

## Where data is stored
Quasnooze stores state locally inside its configured data directory (typically `%APPDATA%\Quasnooze\data` for desktop installs or `./data` for source runs):
- Tasks, reminders, memory, sessions, documents index, organize history, workflows
- `beta-feedback.json` (private local feedback entries, never auto-uploaded)
- `beta-metrics.json` (opt-in local counters, disabled by default)
- `beta-demo-sandbox/` (disposable demo files — deleted when you click **Remove Demo Data**)

## Uninstall
1. Remove any demo data first in **Beta & Feedback → Remove Demo Data** (optional).
2. Uninstall **Quasnooze** via **Windows Settings → Apps → Installed apps**.
3. If you want a complete reset, manually delete the `%APPDATA%\Quasnooze` folder after backing up anything you want to keep.
