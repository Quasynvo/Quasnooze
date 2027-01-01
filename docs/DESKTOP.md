# Quasnooze resident assistant — Windows preview

Quasnooze's desktop mode is a **resident Windows host**, not a browser speech API wrapped around chat. A small always-on-top widget and notification-area icon stay available while Quasnooze runs. The command deck is its control surface; closing the browser does not stop the native host. Closing the widget hides it; **Quit Quasnooze** in the tray exits the assistant.

**Validation boundary:** Node tests and browser checks have run on Linux. The native host targets C# 5/.NET Framework 4.8 and has a Windows PowerShell compilation/self-test job in CI; that CI compilation and self-test pass on the hosted Windows runner. Real Windows execution, UI Automation/OCR grounding, physical click behavior, microphone recognition, audio-device switching, login startup and hotkey behavior have **not yet been verified in this environment or on real Windows hardware**. This is a reviewable preview, not a claim of production-ready Jarvis or control of every application.

![Quasnooze command deck, captured with a mocked API fixture; no active AI or microphone](images/command-deck.png)

This screenshot uses a **mock brain**, with **no native host or installed model**. Its clock result is real; its 1 ms value measures that clock handler, **not model inference, wake recognition or end-to-end voice latency**.

## Fluid Motion in the command deck

The browser command deck uses the shared [Fluid Motion Voice Engine](VISUALIZER.md). It consumes the existing native phase and fresh scalar microphone level; it does not request browser microphone access. Native speaking motion is a labelled decorative spectrum, not output-frequency analysis or lip sync. The WinForms widget uses the new static voice mark and its existing text state labels; the five-state canvas animation is a browser feature.

The separate `/visualizer.html` microphone playground is optional and does not replace System.Speech recognition. Its browser permission is independent of the native host permission.

## Start on Windows

Requirements:

- Windows 10/11, Node.js 22+, Windows PowerShell 5.1 and .NET Framework 4.8 with WinForms/System.Speech. No Python, browser speech SDK or cloud audio account is required. Restricted execution policies may prevent launching the helper; Quasnooze does not change machine policy or bypass organisational controls.
- A microphone and a compatible **English desktop System.Speech recognizer** for voice. Quasnooze prefers en-IN, then en-US, then another installed English recognizer. Modern Windows voice-access support alone does not prove that the classic desktop recognizer is installed. If none is available, use typing and install the appropriate English speech components in Windows Settings before restarting. There is no silent browser/cloud fallback.
- For general reasoning, a working loopback Ollama installation and an installed model. Native quick actions do not require a model. Hardware/model size determine inference speed; no universal RAM requirement or response-time promise is made here.

Installed-app path (no clone, no Node install): a release build's `Quasnooze-Setup.exe` bundles Node and a **precompiled** native companion, creates shortcuts, and launches straight into the resident assistant — one tray icon owned by the launcher; summoning foregrounds the native window instead of opening a browser.

Developer/from-source path. From the repository directory:

```powershell
npm run setup
quasnooze install   # one-time: Desktop + Start Menu shortcuts, cached native compile (--autostart for sign-in start)
npm run desktop
# Equivalent CLI: node bin/pinch.js desktop
```

Do not leave a separate `npm start` instance listening on the same port. Setup accepts either an installed model's name or its listed number: `1` now resolves to the first installed name, not a model literally named `1`. Choose a model that actually appears in `ollama list`; the deck can switch among locally installed selections.

Desktop launch binds the service to **127.0.0.1**, creates a random process-lifetime key if none was configured, and forces broad auto-approval **off**, without rewriting `.env`. Existing workspace/tool protections and individual approval rules still apply. Read-only tools may run without confirmation according to the existing risk tiers; this is not an OS security sandbox.

Experimental hands-free computer control (the **Computer only** checkbox in the native window) routes spoken/typed commands to a limited local command set with native approvals — see [HANDS-FREE.md](HANDS-FREE.md).

### Daily use

1. At rest the Signal Ribbon sits at the top-center of your screen as a compact dim pill (`HEY QUASNOOZE · MUTED`) — press **Ctrl+Alt+P** or click it to open native chat (clicking never starts the microphone); use **Talk** or the wake phrase to speak; it expands while hearing/working and settles back to the pill when muted, at 0% CPU. Use **Enable local wake** in the widget. A default-No consent dialog explains the microphone and nearby-speaker risks. Every restart starts muted.
2. Say **Hey Quasnooze**, pause until **LISTENING**, then say one instruction. This first implementation is a two-stage local grammar plus dictation recognizer, **not** an acoustic neural wake-word engine and not continuous free-form conversation. Accuracy depends on microphone, noise, speech pack and accent.
3. Alternatively use **Talk**, **Ctrl+Alt+P** (summons with the type box focused when voice is unavailable), the widget text field, or **Deck** for native chat (the full browser dashboard stays under the tray's **Full dashboard (browser)** item). If the microphone or speech pack is unavailable, the ribbon stays as a silent dim pill reading `TYPE A COMMAND · CLICK` and pulses gently on hover — click it and type; no browser opens. A hotkey conflict is displayed rather than silently claimed as registered.
   - **Hold-to-talk dictation (any app):** hold **Right Alt** (configurable in native Settings → *Hold-to-talk dictation*: Left Alt, Right Ctrl, Left Ctrl, or Off; "tap toggles hands-free" makes the key a toggle instead of a hold), speak, and release — the transcript is pasted into the focused app via a clipboard swap (your previous clipboard content is restored right after) — or press the key again in toggle mode. **Esc** during a hold cancels without pasting and retains no audio. A quick tap of the key behaves like a plain Alt tap, and AltGr combinations (key + letter) still reach the app, so language layouts keep working. Dictation **never starts while an approval is pending or a request is running** — the key passes through untouched instead. Paste also refuses password/credential fields, exactly like typed dictation. It uses the built-in local System.Speech engine; if another speech-to-text engine is selected, hold-to-talk says so plainly (browser speech recognition is not used on desktop) instead of failing silently. Ctrl+Alt+D keeps the older press-to-dictate-into-focus behaviour.
4. **Mute microphone** releases recognition. **Stop voice** cancels speech, but does not cancel a running action or turn off armed wake listening. The mic pauses while working or speaking, to reduce self-triggering.
5. `quasnooze install --autostart` registers sign-in autostart (microphone still starts muted unless Hands-free mode was chosen in native Settings); autostart is off by default in both installers; the tray's **Toggle start with Windows** remains for manual control. The confirmation changes just your user's `Startup/Quasnooze.lnk`; using it again removes that shortcut. It does not add an administrator service, change machine policy, or enable the microphone on login. Keep Node and the repository at their configured paths.

The first run compiles the native host once through PowerShell and caches it under `%LOCALAPPDATA%\Quasnooze`; later launches reuse the cache until a host source changes. `quasnooze install` wires up shortcuts/autostart around it. This is still not a signed executable installer. A console may remain visible/minimised with the Node process.

## What actually works in this implementation

| Request/control | Route and boundary |
|---|---|
| `what time is it` | Local clock, configured timezone, no model |
| `system status` | Actual free/total RAM and **computer** uptime, no model; not CPU/GPU telemetry |
| `open calculator`, `open notepad`, `open file explorer` | Fixed native app allowlist, no executable guessing or model call |
| `open github`, `open youtube`, `open google`, `open https://example.com/` | Credential-free HTTPS only, exact address shown in a default-No native confirmation; the requested website uses the network |
| `find README` | Filename-only configured-workspace search: at most 2,000 entries, four levels, 20 matches, about a second of traversal budget; hidden entries, symlinks and protected paths excluded. Filesystem I/O can exceed the traversal budget. Not full-disk indexing or content search |
| `read my clipboard` | Native default-No confirmation before reading; returned text is not inserted into model history by this action. It may be spoken aloud and displayed to key holders, so do not use it for secrets |
| `remind me in 20 minutes to stretch` | Persistent reminder, delivered through the running desktop host. Must be running, awake and connected; not an alarm service or guaranteed delivery. A reminder received while a request/approval is active waits until that request finishes |
| General questions/tasks | Existing agent using loopback Ollama (or explicitly configured canned mock); remote/OpenAI selections refused for resident requests. Existing tools, workspace limits and per-action approvals apply |
| `list_windows`, `focus_window`, `minimise_window`, `close_window`, `launch_app` | Via the Windows companion's typed `os` channel with a timeout (a silent host is UNREACHABLE, never a success). Windows are matched by title/process with bounded fuzzy matching; ambiguous names return candidates and change nothing; a window that closed mid-call is a typed failure; the reply names the window actually focused. Launch resolves a plain name from the built-in list or `%APPDATA%\Quasnooze\apps.json` to an absolute `.exe` started with no arguments and no shell. Close is approval-gated plus a native confirmation naming the application |
| `read_clipboard`, `write_clipboard` | Per-call approval (never session-granted). On resident Windows, routed over the companion's typed `os` channel; elsewhere via `shell: false` OS clipboard binaries. Reads cap at 4,096 UTF-8 bytes with original byte length reported and refuse secret-shaped payloads; writes preview the exact replacement text. Disabled when `QUASNOOZE_CLIPBOARD=off` |
| `type_text` | A native dry run captures the foreground window title/process/handle and checks the focused field with UI Automation. The approval shows bounded text plus its full count and keystroke count. Every call needs fresh explicit approval, even with auto-approve; password fields and failed field inspection are refused. Execution uses the approved handle/title, rechecks foreground focus before every Unicode `SendInput` keystroke, and supports immediate abort with an exact sent count. Maximum 4000 UTF-16 characters, 20 ms per-character delay |
| `find_on_screen`, `click_on_screen` | Read-only search returns at most 10 ranked named candidates with rectangle and owning window. Bounded UI Automation is first and works without a vision model; local Windows OCR is a fallback only when accessibility has no match. OCR uses an in-memory foreground-window capture, masks Quasnooze's own widget, returns text/rectangles only and uploads no pixels. The separate click always requires fresh approval naming the element, window and rectangle, even with auto-approve. A single-use preparation and native revalidation bind the current target; changed/closed/non-approved windows, stale text/rectangles, password/unsupported controls and ambiguous OCR matches fail instead of clicking elsewhere. UI Automation uses Invoke/Toggle/SelectionItem patterns; OCR re-OCRs locally, hit-tests the native computed center against the approved root window to reject covering windows, and clicks only that center. No model coordinates, replay loop or independent success read-back |
| Approve / deny | Explicit button against the exact current desktop approval ID; spoken `yes` cannot approve. Native Allow reconfirms the full action, default No; long descriptions require the deck |

Without a native host, the deck still supports clock, system status and bounded search, and says that native voice/app/reminder delivery is unavailable. It does not simulate an installed assistant. The default web home is the command deck; the existing chat remains at **Conversation history** (`/index.html`) for normal web/channel conversations. Non-Windows users can keep using that existing surface; the resident host itself refuses non-Windows launch.

**Not implemented:** universal pixel-perfect desktop automation, autonomous click loops, general vision-provider screen understanding, mail/calendar integrations beyond existing project tools, OS shutdown/reboot, speaker identification, offline weather knowledge, an interruption/cancellation protocol for running tools, a neural wake-word pipeline, or a signed auto-updating installer. Screen grounding is deliberately bounded to named UI Automation elements plus the local OCR fallback above; OCR is lower-assurance than a native control and still requires the same fresh approval. Do not give Quasnooze elevated privileges or assume a wake phrase authenticates a person.

## Speed: changes, not invented benchmarks

- Deterministic everyday intents bypass the LLM. Both tests and the real HTTP clock interaction exercise this route.
- Ollama requests set `think: false` by default, avoiding hidden reasoning on models that support that setting. Set `OLLAMA_THINK=true` only when the extra reasoning/latency is wanted. Unsupported or older model/server combinations may need upgrading or a different model.
- Setup resolves numeric model choices; the deck lists actual installed names rather than claiming readiness from a selected string alone.
- Transport failures are marked in stored assistant messages and omitted from future model prompts, including the legacy unreachable-error prefix. This prevents a recovered model from being primed to repeat an old runtime failure.
- Model POSTs cannot follow redirects to another endpoint.

`ms` in the activity panel is **server request completion time**, not time-to-first-token or wake-to-speech latency. Cold loading, CPU-only inference, a large model, long context and tool calls can still be slow. Use `npm run brain` on the target PC; compare cold and warm requests using the same model and prompt. No real Ollama inference benchmark or audio latency measurement was possible in the Linux validation environment.

## Privacy and architecture

```text
Windows System.Speech / typed widget
          ↕ private stdin/stdout JSON-lines (no native HTTP executor)
Node Windows bridge → resident runtime → local fast path / scoped approval / agent
          ↕ existing authenticated, Host/Origin-checked service
                command deck
```

- `desktop/Companion.cs`: WinForms widget, tray, local recognition/TTS, fixed native actions and bounded UI Automation grounding. `desktop/ScreenOcr.cs` adds the local in-memory OCR fallback; `desktop/PulseBar.cs` is the Signal Ribbon overlay; `desktop/windows.ps1` compiles all of them, and `desktop/QuasnoozeLauncher.cs` is the packaged tray launcher — it spawns the bundled Node runtime with desktop mode enabled (`QUASNOOZE_DESKTOP=1`/`PINCH_DESKTOP=1`, parity with `scripts/desktop.js`), so the installed app starts the resident companion instead of a browser-only server; `desktop/startup.ps1` handles the per-user shortcut.
- `src/windows-companion.js`: child lifecycle, minimal child environment (no model/messaging credentials), UTF-8 stream decoding, bounded replies and expiring action IDs. Clipboard/URL confirmations are rechecked for expiry before acting.
- `src/desktop.js`: serial resident request session, bounded file finder, local-model boundary, current-session approval IDs, queued reminders. Disconnect denies a pending desktop approval.
- `/api/desktop`: authenticated GET snapshot and POST **one** command, control or approval. It cannot start the native host. Cookie-only API authentication remains refused; foreign Origin/Host protections remain in force.
- `public/desktop.html`: no external runtime libraries and **no browser microphone API**. Dynamic text uses text nodes. Service loss marks microphone state **UNKNOWN** and tells you to check/mute the native tray; a disconnected page cannot prove that a still-running native microphone is off.

The native component neither saves audio nor intentionally sends it to a cloud speech service. Recognized text used for general requests enters the **existing local agent/session storage**, and reminders persist in Quasnooze's data directory. Fast-path recent commands/results remain in runtime memory; clipboard results are displayed in the authenticated deck and may be spoken. Screen-search labels, window titles and click-target text are omitted from persisted tool traces and harness metadata; short-lived ordinal referents remain in memory only. The OCR fallback never writes or transmits its capture. Existing optional tools, websites, remote MCP servers and messaging integrations have their own network/data boundaries. **Local speech is not a promise that every tool stays offline.** Only use trusted model endpoints/tools and keep the service key private.

The key is initially passed to the browser URL by the native Deck action; the page removes it into tab-local sessionStorage. Browser history, extensions, local process inspection and local malware are outside this application's security boundary. A key holder is a trusted operator, not a low-privilege tenant.

The older chat page's optional browser speech feature is separate: it now requires fresh consent and warns that the browser vendor may process audio. It does **not** satisfy the local wake requirement and is never started by the command deck.

## Jarvis review: what was useful

The user supplied [GitHub's Jarvis repository search](https://github.com/search?q=jarvis&type=repositories&s=stars&o=desc). Public pages were inspected as architecture references, not executed or copied:

- [microsoft/JARVIS](https://github.com/microsoft/JARVIS) is a research/tool-orchestration umbrella, not a drop-in always-present Windows assistant. Its popularity does not establish relevance to this desktop requirement.
- [OpenJarvis](https://github.com/open-jarvis/OpenJarvis) exposes a native desktop directory and Windows build work. The useful direction is a resident native shell plus local services, rather than treating a chat tab as physical presence; no implementation parity is claimed.
- [Priler/jarvis](https://github.com/Priler/jarvis) describes a Rust/Tauri desktop architecture, local STT and several wake approaches, but its README explicitly warns it is outdated and lists unfinished components. It is not evidence that every listed feature works.

The resulting Quasnooze choices are its own: native Windows resident shell, session-only mic consent, visible state/mute, deterministic quick actions, scoped confirmations and a command deck using the existing identity. No source, logo or performance claim was copied from these projects.

## Reproducible checks

```powershell
node --test
node scripts/audit.js
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File desktop/windows.ps1 -CheckOnly
```

The last command compiles and checks URL, screen-grounding and local OCR policies without opening a widget, microphone, UI Automation tree, screenshot or OCR engine. CI adds that command on `windows-latest` plus desktop orchestration/HTTP and screen-grounding contract tests. CI compilation does not establish real OCR accuracy, physical click behavior or microphone accuracy.

The [keyboard and assistive-technology acceptance matrix](DESKTOP-ACCESSIBILITY.md) records the actual-control audit, optional isolated accessibility checker, reproduced fixes, and **unperformed** consented Windows/screen-reader checks. Browser/DOM checks are not a screen-reader pass.

For optional browser regression checks, install Playwright **as developer tooling outside runtime dependencies**, install its Chromium browser, then run `scripts/check-desktop-ui.cjs` against a disposable, loopback mock service with **no native host or Ollama**. Set `NODE_PATH` to that tooling's `node_modules`, `QUASNOOZE_UI_BASE=http://127.0.0.1:7777/`, and optionally `QUASNOOZE_UI_SCREENSHOT` to an output PNG. The script covers actual clock calls, disconnected native state, missing model, dialogs, four widths, and a **separate synthetic** text-injection response. Synthetic injection data is never used in the screenshot.

### Required Windows acceptance pass before calling this release-ready

- Compile with Windows PowerShell; start, hide/show, quit and relaunch the tray/widget.
- Verify mic off at launch/login; opt in, wake → listening → one request → pause/TTS → armed; verify mute releases the microphone and no recognition happens during work/speech.
- Test missing recognizer, denied permission, device unplug/switch, noise/false activation, en-IN/en-US recognition and hotkey collision.
- Confirm exact URL/clipboard consent, cancellation, 30-second expiry, sensitive tool approval, denied action, long description, disconnect and concurrent reminder.
- With synthetic non-destructive windows, verify UIA candidate/window/rectangle output, OCR-unavailable degradation, local OCR fallback, own-window exclusion, stale/window-change refusal, fresh approval under auto-approve, denial/timeout, exact-once execution and no pixel upload. Record actual Windows/OCR-language results; do not infer them from Linux tests.
- Verify startup install/remove affects only the user's Quasnooze shortcut and starts muted after login; verify no process remains after tray Quit.
- Measure cold/warm Ollama completion and wake-to-listen / command-to-speech on named PC hardware. Do not reuse a clock-handler timing as an inference benchmark.


## Troubleshooting: chat microphone works, command-deck Talk does not

These are different engines: the chat browser recognizer may use a vendor service;
the command deck uses local Windows System.Speech and the **Windows default recording
device**. Browser success does not validate desktop-app microphone permission, that
default device, or classic English desktop recognition accuracy.

1. If the deck says connection needed, keep the `npm run desktop` process running
   and use **Deck** in the native widget to reopen the correct server/key. Do not
   open desktop.html as a `file://` page. Verify the clock fast path before testing
   speech. A page losing its API connection cannot establish native mic state.
2. Press Talk locally and accept the default-No native consent dialog. The widget
   is brought forward for consent; wait for LISTENING. Check Windows Settings >
   Privacy & security > Microphone > allow desktop apps, and System > Sound > Input.
   The browser can be using a different device. Check the selected input meter.
3. Read **Last speech event** in the deck: listening/hearing, rejected or
   low-confidence input, initial-silence timeout, input-signal problems and engine
   errors are now surfaced instead of silently returning to wake mode. Recognized
   text and confidence are local runtime diagnostics, not a cloud STT fallback.
   Rejected text is not executed. Historical diagnostic text is not a live mic LED.
4. Try `what time is it`, which bypasses the model. Only then test model requests;
   request completion time does not measure recognition latency.

The completion handler now rearms wake listening after a natural multiple-mode
completion too, rather than assuming only dictation can complete. Device-specific
failures and recognition quality still require a Windows microphone test; these
changes do not establish the cause on an unseen user's computer.

### Deeper voice review and diagnostic

See [VOICE-REVIEW.md](VOICE-REVIEW.md) for the full pipeline review, cancellation /
replacement fix, executable native lifecycle checks, and evidence limits.
`npm run desktop:doctor` lists prerequisites without recording;
`npm run desktop:doctor -- --self-test` probes recognition using synthetic WAV
without microphone access; `npm run desktop:doctor -- --mic` separately asks
permission for a short real input test and never executes the transcript.

The physical-microphone acceptance run (issue #161) is scripted the same way:
`npm run desktop:voice-hardware -- --room quiet` (then `--room kitchen-noise
--wake 60`) prompts you to speak the 48-utterance corpus through the Windows
default microphone, optionally watches an hour of ambient audio for wake-word
false accepts, and records the mute/release and screen-reader/reduced-motion
checklists into `test-fixtures/voice-hardware/v1/results.json`.
`npm run speech:hardware` scores that file into
[VOICE-HARDWARE-V1.md](VOICE-HARDWARE-V1.md), withholding any condition under
the 8-sample minimum. A default-No consent dialog appears before the
microphone opens; no audio is saved and no transcript is executed.

### Natural replies and optional follow-ups

See [CONVERSATION.md](CONVERSATION.md) for the agent/output review. The native tray
now offers **Conversational follow-ups (local)** with explicit session-only
consent: after a spoken response it listens for another instruction for up to 12
seconds without repeating the name. Silence returns to wake mode. It is still
half-duplex; spoken output starts after the final answer, and there is no promise
of simultaneous speaking/listening or measured real-model latency.

## Bounded host recovery

The resident Node process waits up to **15 seconds** for the Windows child UI's
`ready` event. A crash, pipe error/EOF, oversized pipe buffer or missing-ready
signal invalidates that host generation, clears pending native actions, denies
pending desktop approvals and marks the companion unavailable. The command deck
reports `starting`, `recovering` or `unavailable` rather than claiming readiness.
The task 012 readiness schema remains unchanged: these phases map to
`companion-unavailable`, with no transcript or command copied to diagnostics.

A recovery episode allows **three automatic restart attempts**, with a one-second
pause between attempts. A successful ready event does not replenish the budget:
repeated ready/crash loops still stop after three restarts. After exhaustion,
choose **Retry companion** in the command deck to explicitly start a new episode.
Quit cancels scheduled retries. Recovery waits for confirmed child exit before
spawning a replacement; if exit is not confirmed within two seconds of the kill
request, the UI reports unavailable and microphone state unknown. Retry cannot
launch an overlapping child; terminate the old process first. This controller
recovers the child companion, not a crashed Node parent or model backend.

Every replacement starts **muted**, without wake/follow-up consent or retained
approvals. Native input is gated until initialization. Old pipe events and late
model callbacks cannot control the replacement, display stale replies, or approve
work. No command, action or reply is queued for replay. Pending side-effect
outcomes are **unknown**, not automatically failed or safely cancelled: a tool or
OS action may already have begun. Inspect the outcome before issuing it again.
An in-flight model/tool request retains the single-request gate until it settles;
reconnection does not start another turn alongside it. Stop voice still does not
cancel an already running tool. Approval policy and local-only inference rules
are unchanged; there is no browser/cloud microphone fallback.

### Validation boundary

Automated tests inject child crashes, spawn/pipe errors, a non-exiting child,
missing-ready deadlines, stale events and a deterministic clock. They exercise
muted reconnects, retry exhaustion, quit, stale approvals and readiness derivation.
These tests **do not validate physical Windows behavior**. Native PowerShell/C#
compilation, speech permissions, crash/kill microphone release, sleep/wake,
tray/hotkey cleanup and real-device recovery need separate, consented Windows
checks. Record OS/build, Node version, speech pack/input device, precise failure
injection, observed states/microphone release, attempt count and retry/quit
results before claiming those checks passed. No such hardware/manual checks were
performed by this Linux-based change. Independent maintainer review is required.

## Voice provider selection (contract v1)

Engine selection is explicit and traceable end to end (#402). Clients POST
exactly one field to `/api/desktop`:

```json
{ "voiceSelection": { "wake": "system-speech-wake", "stt": "system-speech-stt", "tts": "system-speech-tts", "language": "en-IN" } }
```

- Every id is validated against the provider catalog (`src/voice/providers.js`):
  unknown ids, cloud-egress providers, and kind mismatches (e.g. a TTS id in
  the STT slot) are refused with `400` before anything reaches the companion.
  Omitted slots default to the built-in System.Speech engines.
- The validated selection is sent to the Windows companion as a versioned
  `voice-selection` message and applied to the runtime registry **only on its
  confirmation**. The companion implements only the three built-in
  System.Speech engines today; any other engine (Piper, Kokoro, whisper.cpp,
  sherpa-onnx, …) is refused by name with `422 ENGINE_UNAVAILABLE` and the
  active selection is left untouched — there is no silent fallback to a
  different engine. `GET /api/desktop` reports the outcome in
  `voiceSelection` (`selected` / `unavailable` / `applying`) alongside the
  active registry in `voiceProviders`.
- Selecting a sidecar engine therefore requires that sidecar to be running
  *and* a companion build that hosts it; until the native pipeline routes
  through it (Windows-hardware work, #402/#400), the refusal above is the
  honest answer rather than a pretend switch.

Interruption (#400, current slice): when a new request arrives while the
companion is speaking its reply, the runtime sends `stop-voice` before
processing it. Full-duplex listening-while-speaking (VAD/AEC, semantic
end-of-speech) remains native-side work and is not claimed here.
