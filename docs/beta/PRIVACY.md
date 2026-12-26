# Privacy & Local-Only Guarantee

Quasnooze is built around a **local-first, zero-telemetry** architecture.

## What stays on your PC
- All conversations, tasks, reminders, memories, document indexes, organize receipts, and workflows are stored locally in your data directory (`%APPDATA%\Quasnooze\data` or `./data`).
- Beta feedback entries are saved locally in `data/beta-feedback.json` with restrictive file permissions (`0o600` on POSIX systems).
- Optional product metrics are stored locally in `data/beta-metrics.json` and are **disabled by default**.

## What is NEVER sent automatically
- No automatic feedback upload
- No automatic GitHub issue creation
- No third-party analytics, ads, crash reporting, or tracking pixels
- No external fonts or CDNs loaded by the app shell

## Feedback export privacy controls
When you choose to preview or download a redacted feedback export on `/beta.html`, only approved fields are included:
- App version, OS platform, configured model name
- Feedback category, redacted reproduction steps, redacted expected outcome
- Optional redacted diagnostics (OS, Node version, total RAM GB, Ollama reachable yes/no, available voice engine IDs)

Excluded **by default**:
- Conversations & prompt history
- Raw audio recordings
- Document contents
- Credentials, API keys, and tokens
- Full personal filesystem paths (`C:\Users\<name>`, `/home/<name>`)
- Private memories
- Environment variable values

Always inspect the **Redacted export preview** before sharing any file externally.
