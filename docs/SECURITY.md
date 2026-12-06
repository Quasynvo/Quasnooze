# Security notes

**Reporting a vulnerability:** use [GitHub's private advisory form](https://github.com/Quasynvo/Quasnooze/security/advisories/new) —
not a public issue. The full policy (what is in scope, response times, what is
already known and accepted) is in the [repository security policy](../SECURITY.md).

Quasnooze is an agent with a shell. Read this before you leave it running.

> **Audited.** This file describes the design. What an external attacker actually
> achieved against a running build — six defects, including two critical ones — is in
> [`AUDIT.md`](AUDIT.md), with the fixes and the regression tests that guard them. The
> short version: the test suite was green while all six were live, which is why the audit
> exists.

## Threat model

| Adversary | In scope? | Defence |
|---|---|---|
| A stranger who guesses your bot's username | Yes | per-channel allowlists (ids, channels, numbers) |
| Another device on your Wi-Fi | Yes | `QUASNOOZE_KEY` on every page and `/api` call |
| A malicious web page or file read by the model (prompt injection) | Yes | approval gate on every mutating action; the model cannot bypass it |
| A buggy or over-eager model | Yes | 8-round cap, command screen, workspace sandbox |
| Someone with physical/OS access to the machine | No | full-disk encryption is on you |
| The model provider, if you choose a cloud one | No — that is the deal | keep `LLM_PROVIDER=ollama` for true local privacy |

## What is enforced in code

1. **Approval gate** — `agent.js` blocks `shell` and `write_file` until a human answers.
   Default deny. 10-minute expiry. Denials are fed back to the model as text so it stops
   rather than retrying.
2. **Workspace sandbox** — `resolveInWorkspace()` canonicalises the path through
   `realpathSync()` (deepest existing ancestor, so new files are checked against their real
   parent), then checks containment of both the target and every allowed root. This closes
   the symlink escape found in the audit: a lexical check passes `link -> /etc` and reads
   `/etc/passwd`. Escapes raise `SafePathError` and are surfaced to the model as a refusal.
3. **Command screen** — `screenCommand()` denies filesystem-wiping, block-device, fork-bomb,
   pipe-to-interpreter (`curl … | sh`), `find / -delete` and power-off patterns with a stated
   reason, before approval is even requested. Absolute paths outside the workspace are
   *flagged in the approval prompt* rather than blocked, so the human sees
   `run: cat /etc/shadow ⚠ outside workspace: /etc/shadow`. The screen is a smoke alarm, not
   a sandbox; the approval gate is the load-bearing control.
4. **No dynamic code** — the calculator is a shunting-yard parser. There is no `eval`,
   no `new Function`, nowhere.
5. **Honesty audit (`src/guard.js`)** — after every reply, code checks the model's claims
   against the tools that actually ran: "I sent it" with no tool that sends, an email address
   nobody supplied, a URL nothing fetched, or "I remember…" with empty memory. Mismatches are
   appended to the reply for the user to see. This defends against a *model* being wrong, which
   prompting alone does not fix.
6. **Reminder delivery is addressed, not broadcast** — a reminder is pinned to the
   `channel:target` that created it, so it cannot leak into another chat. If that channel is
   offline it falls back to the local web panel and logs why; it never silently disappears.
7. **Child processes get a scrubbed environment** — `childEnv()` strips every variable that
   looks like a credential (`TOKEN`, `SECRET`, `PASSWORD`, `API_KEY`, `_KEY`, `SESSION`,
   `COOKIE`, …) before `runShell` spawns anything, so a command the model runs — or a
   `postinstall` script in a repo it clones — cannot read `QUASNOOZE_KEY`, `TELEGRAM_TOKEN` or
   `OPENAI_API_KEY`. Specific names can be re-admitted with `QUASNOOZE_ENV_PASSTHROUGH`.
8. **Host and Origin are validated** — every request is checked before routing: a forged
   `Host` (DNS rebinding) is refused, a foreign `Origin` (CSRF from any page you visit) is
   refused, and `Access-Control-Allow-Origin` is never reflected blindly. Requests with no
   `Origin` still work, so `curl` and the CLI are unaffected. Extra names go in
   `QUASNOOZE_ALLOWED_HOSTS`, wildcards included.
9. **Timeouts kill the process group** — a command that backgrounds children is killed with
   `process.kill(-pid, 'SIGKILL')`, so nothing survives the 120 s cap.
10. **Resource bounds** — 8 tool rounds per turn, 120 s per command, stdout capped at 60 KB,
    sessions capped at 200 messages, memory at 500 facts.
11. **Chat-channel allowlists fail closed** — `createAllowList()` (`src/channels/auth.js`) treats
    an empty allowlist as *nobody*, not everybody. Telegram refuses and echoes the sender's id
    once per ten minutes so you can add it; Discord and WhatsApp do not connect at all until
    `DISCORD_CHANNEL_IDS` / `WHATSAPP_ALLOWED_NUMBERS` are filled. A stranger who finds a public
    bot username, or invites a public bot to their server, gets silence — not a shell.
    `test/channel-auth.test.js` holds both halves of that promise.

## Known risks you accept by running it

- **Approving a destructive command.** The gate shows you exactly what will run. If you tap
  Allow on `rm -rf`, it runs. The human is the last line of defence, on purpose.
- **Prompt injection via tool output.** A search result or file can contain instructions
  aimed at the model. This is why mutating actions are gated: injected text still needs your
  approval to act.
- **WhatsApp automation.** Unofficial protocol; against WhatsApp ToS; accounts get banned.
  Use a secondary number or skip it.
- **Cloud providers.** `LLM_PROVIDER=openai` sends your prompts to that endpoint. Visible in
  `.env`, never the default.
- **Screenshots.** The `screenshot` tool captures the whole screen, which may include things you
  did not intend to show a model. It is behind the approval gate and the file stays local, but
  read the prompt before allowing it. Saving a screenshot does not attach it to a model call;
  image upload still requires the user to supply that image in a message.
- **Screen grounding.** `find_on_screen` reads bounded Windows UI Automation metadata first and
  uses local in-memory OCR only when accessibility finds no match. No screenshot is uploaded,
  no vision provider is called, and OCR masks Quasnooze's own window. `click_on_screen` is a
  separate dangerous tool with fresh approval every time, even under auto-approve. The approval
  names the current element text, control type, owning window/process and rectangle. A single-use
  preparation plus native revalidation refuses stale text/rectangles, changed or closed windows,
  password/unsupported controls, ambiguous OCR matches and model-supplied coordinates. UI
  Automation invokes the exact control; OCR re-reads the foreground window locally, hit-tests
  its computed center against the approved root window to reject covering windows, and clicks
  only that center. There is no replay or autonomous click loop, and the result is
  explicitly unverified because Quasnooze has no independent application-state read-back.
  Search labels, window titles and click targets are omitted from persisted traces and harness
  metadata; OCR accuracy and physical Windows behavior still require manual validation.
- **`system_control`** can lock or sleep the machine, and — through the Windows companion only —
  adjust volume, mute, and send media keys (play/pause, next, previous). Shutdown and reboot are
  deliberately not implemented, so a confused model cannot power off a workstation mid-job.
  Volume and media actions take an enum plus an integer (0–100, rejected when out of range, never
  clamped) and go through Core Audio and media-key APIs — no model text ever reaches a shell.
  Because they are reversible and non-destructive, approving one volume/media action can cover the
  rest of the session; the approval prompt says so when it applies. Lock and sleep always ask,
  every time, and the session grant dies with the process.
- **Window and app tools** (`list_windows`, `focus_window`, `minimise_window`, `close_window`,
  `launch_app`) act only through the Windows companion. Names are matched against open window
  titles/processes with bounded fuzzy matching — an ambiguous name returns the candidates and
  changes nothing — and a window that closed mid-call is a typed failure, not a guess. Launch
  resolves only a plain name from the companion's built-in list or your own
  `%APPDATA%\Quasnooze\apps.json` to an absolute `.exe` path and starts it with no arguments and no
  shell, so no model text ever becomes a command line. `close_window` is destructive: it is behind
  the approval gate and the companion asks again on the machine, naming the application.
- **Clipboard tools** (`read_clipboard`, `write_clipboard`) require per-call approval — never a
  session grant — because reading a clipboard is a privacy event and writing replaces whatever was
  copied. Reads cap at 4,096 UTF-8 bytes while reporting the original byte length, and refuse
  secret-shaped content (password-manager payloads, private-key headers, API/bearer tokens,
  credentialed URLs) with an explanation rather than silently truncating. Writes show the exact
  replacement text in the approval preview and pass bytes over stdin or the companion's typed `os`
  channel (no shell). Clipboard text is omitted from tool traces, never written to
  `telemetry.ndjson`, never included in support bundles, and refused by `remember` unless you ask.
  Set `QUASNOOZE_CLIPBOARD=off` to disable both tools completely.
- **File-action tools** (`move_path`, `rename_path`, `trash_path`, `undo_last`) require
  per-call approval and only ever `rename()` — nothing they touch can be unlinked. A batch
  of operations is previewed once (every source and destination named) and approved once;
  both ends must sit in the same workspace root, and a cross-root move is refused rather
  than copied. An existing destination needs the explicit `overwrite` flag and is moved to
  the local `.quasnooze-trash` folder first, never overwritten in place. Every mutation is
  journaled in `data/file-journal.json` (source, destination, timestamp, turn id, batch
  id) ahead of the rename it describes, `undo_last` reverses a whole batch — including a
  partially applied one, reporting exactly what it restored — and `list_recent_changes`
  reads the record. Unattended runs refuse all four, and the honesty guard treats a
  "moved/trashed/restored" claim as needing the matching tool in the trace.

## Hardening checklist

- [ ] `QUASNOOZE_KEY` set (the wizard generates one)
- [ ] `QUASNOOZE_AUTO_APPROVE=false`
- [ ] `QUASNOOZE_WORKSPACE` narrow — a projects folder, not `~`
- [ ] `QUASNOOZE_ENV_PASSTHROUGH` empty unless a build genuinely needs one named secret
- [ ] `QUASNOOZE_ALLOWED_HOSTS` set only for a proxy or tunnel you control
- [ ] `node --test` green — 91 tests, including `test/audit.test.js` and `test/http-surface.test.js`
- [ ] allowlists filled for every enabled channel
- [ ] `data/` backed up or excluded from anything you sync to a cloud drive
- [ ] if you only use one machine: `QUASNOOZE_HOST=127.0.0.1`
- [ ] honesty guard left on (`QUASNOOZE_GUARD=on`)
- [ ] `data/profile.md` contains nothing you would not put in a plain text file
