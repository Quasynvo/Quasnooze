Adds **Quasnooze** to *Assistants*.

Quasnooze is a local-first personal AI assistant: Ollama is the default
provider, and tools, memory, reminders and conversation history live on the
machine running it. Optional cloud providers, browser speech, network tools and
messaging channels each have a separate, explicit boundary that the user turns
on.

Why it meets the bar for this list:

- **Local model first, not local as a fallback.** `src/brain.js` defaults to
  Ollama; an openai-compatible provider only activates when the user configures
  a key. Fallback between providers is opt-in and never silently restarts a
  stream that already reached the user.
- **Zero runtime dependencies.** Everything is Node 22+ built-ins — including a
  hand-written RFC 6455 WebSocket client for the Discord gateway instead of a
  bot framework. Nothing is installed to try it but the checkout.
- **Documented permission model, not a system prompt.** Shell and file tools
  pass a deterministic risk classifier (`src/risk.js`): read-only commands run,
  anything else asks for approval in the UI, and a blocklist stays blocked even
  if approved. The animation is presentation; it can never approve an action.
- **Tested and reviewed like software, not a demo.** 1,781 `node:test` cases in
  179 files, CI on Node 22 and 24 plus a Windows job, CodeQL, and a nightly
  audit of the guard rails. MIT licensed.
- **Honest about limits.** The README states which surfaces are previews, that
  the voice visual is a canvas signal rather than a 3D avatar, that local does
  not mean encrypted, and that plugins are not OS-sandboxed.
  `docs/CAPABILITIES.json` ties every claimed capability to a file you can open.

Affiliation: I maintain Quasnooze.

Runs on Windows for the native speech host; the web and chat-channel assistant
also runs on Linux and macOS. I checked the entry against `scripts/lint.py`
(9 sections, 116 entries, 0 errors with this row) and kept it to a single row
in the existing table. Happy to adjust the wording, section or install value
if you'd prefer it elsewhere.
