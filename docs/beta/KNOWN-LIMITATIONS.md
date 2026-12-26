# Known Limitations — Quasnooze Private Beta

This document honestly describes current boundaries so testers know what is expected vs. what is a defect.

## Build & platform limits
- **Unsigned Windows development build:** Internal beta installers are not yet code-signed. Windows SmartScreen may show an unrecognized publisher warning. Never bypass OS security controls for untrusted downloads; always verify the SHA-256 checksum first.
- **Physical Windows 10/11 hardware verification pending:** Automated CI tests run Windows packaging and smoke validation in GitHub Actions, and UI visual tests run in headless Chromium. Independent testing on real consumer Windows laptops/desktops is still needed.

## Local AI & model limits
- **Open-ended AI chat requires Ollama:** Without a running Ollama service and an installed model (e.g. `qwen3:4b`), Quasnooze cannot generate open-ended LLM answers. Deterministic tools (time, tasks, reminders, memory, doc search, file org preview/undo, manual workflows) still work.
- **No live `qwen3:4b` evaluation results in this PR:** Sandboxed CI does not ship live `qwen3:4b` inference. Quality evaluation (`evaluate:acceptance` / `evaluate:ai`) must be run locally on hardware with Ollama installed.

## Document intelligence limits
- Supported text formats work best (`.txt`, `.md`, `.csv`, `.json`, and supported local extracts). Scanned image-only PDFs without OCR may return empty text.
- Very large document folders may increase initial indexing time.

## File organizer & undo limits
- Always operate on approved folders; restricted system directories are blocked by design.
- Undo tracks Quasnooze-executed plans only. Changes made manually outside Quasnooze after an organize run can prevent exact rollback.

## Voice & microphone limits
- Optional voice input requires a working OS microphone and browser/desktop permission.
- Speech recognition quality depends on the available local voice provider (e.g. Windows native speech or configured local engine) and room noise. Typed chat always works as a fallback.

## Maturity notice
- Quasnooze is currently in **Private Beta preparation (`ENGINEERING_PREVIEW`, `productionReady: false`)**. Do not rely on it as the sole backup for irreplaceable files.
