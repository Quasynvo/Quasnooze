# Channel setup, in detail

Each channel is independent. Enable one, or all five. Quasnooze boots with whatever is configured.

## Telegram — recommended first channel (~2 minutes)

1. In Telegram, message **@BotFather**.
2. Send `/newbot`, pick a display name and a username ending in `bot`.
3. Copy the token (`123456789:AAE...`).
4. Message **@userinfobot** and copy your numeric id (`Id: 123456789`).
5. `npm run setup` → Telegram step → paste both.

**Why the allowlist matters.** A bot username is public. Without `TELEGRAM_ALLOWED_IDS`,
anyone who finds your bot could drive your laptop. Quasnooze's default is to refuse everyone
and echo their id back so you can add it deliberately.

**Approvals** arrive as inline ✅ / ❌ buttons. Tapping calls
`/api/approve` under the hood via the callback handler.

**Privacy note.** Telegram is a cloud service; messages pass through Telegram's servers.
Quasnooze's *processing* is local, but the transport is not. If you prefer a homeserver you
control, Matrix is supported below; the Matrix bridge only handles plaintext rooms and does not
implement end-to-end encryption.

## Discord (~5 minutes)

1. [discord.com/developers/applications](https://discord.com/developers/applications) → **New Application**.
2. **Bot** tab → **Reset Token** → copy it.
3. **Bot → Privileged Gateway Intents → Message Content Intent → ON.**
   Without this, Discord sends empty message bodies and the bot looks broken.
4. **OAuth2 → URL Generator**: scopes `bot`; permissions at minimum *Send Messages*,
   *Read Message History*. Open the generated URL to invite it.
5. Enable **Developer Mode** (Settings → Advanced), right-click your channel → **Copy Channel ID**.
6. `DISCORD_BOT_TOKEN=…` and `DISCORD_CHANNEL_IDS=…` in `.env`.

**Why the allowlist matters.** A Discord bot is public by default: anyone who has the
application's client id can invite it to their own server. Quasnooze therefore answers in
the channels listed in `DISCORD_CHANNEL_IDS` and nowhere else — DMs included — and while
that list is empty the bridge does not connect at all. Empty means *no channels*, never
*every channel*.

Quasnooze uses its **own WebSocket client** (`src/channels/ws.js`) — no `discord.js`, no
dependency tree, about 120 lines implementing exactly the RFC 6455 client features the
gateway needs, including resume.

## Slack (~5 minutes, needs workspace admin)

1. [api.slack.com/apps](https://api.slack.com/apps) → **Create New App** → From scratch.
2. **OAuth & Permissions → Bot Token Scopes:** `chat:write`, `channels:history`,
   `channels:read`, `users:read`.
3. **Install to Workspace** → copy the `xoxb-…` token.
4. In Slack, `/invite @yourbot` into the channel, then copy the channel id
   (`C0123456789`, visible in the channel URL or via right-click → Copy link).
5. `SLACK_BOT_TOKEN=…`, `SLACK_CHANNEL_IDS=…`.

Quasnooze polls `conversations.history` every ~3.5 s rather than using Socket Mode — no public
URL, no second token, and it replies in-thread when the conversation is threaded.

## Matrix (plain-text rooms; no extra dependency)

1. Create or choose a dedicated Matrix account for the bot and note its full user ID
   (for example, `@quasnooze:example.org`).
2. Obtain an access token for that account using your homeserver/client's supported method.
   Treat it like a password; store it only in your private `.env`.
3. Join the bot account to the room where you want to talk to it. The bridge does not
   auto-join room invitations.
4. Set the homeserver's base URL (for example, `https://matrix.example.org`), the token,
   and the full Matrix user ID(s) that may use Quasnooze:

   ```env
   MATRIX_HOMESERVER=https://matrix.example.org
   MATRIX_ACCESS_TOKEN=your-private-access-token
   MATRIX_ALLOWED_SENDERS=@you:example.org
   ```

`MATRIX_ALLOWED_SENDERS` is required. An empty list means the bridge does not connect;
messages from anyone not listed are silently ignored without a reply. User IDs must match
exactly. The account can see joined-room history during initial sync, but Quasnooze deliberately
ignores that first timeline so old messages are never replayed after a restart. New plaintext
`m.text` messages in joined rooms go through the same agent, session-scoped approvals, and
router as the other channels. Reply `yes` to allow an action once, or `no` to deny it.

The adapter uses Matrix's Client-Server REST API and long-polling sync with Node's built-in
`fetch`; it adds no runtime dependency. It does **not** implement Matrix end-to-end encryption,
so encrypted events are not readable. Use a dedicated unencrypted room and consider the
homeserver and every room member trusted to see messages and replies. Remote homeservers must
use HTTPS; plain HTTP is accepted only for loopback development.

## WhatsApp (optional, unofficial)

```
WHATSAPP_ENABLED=true
WHATSAPP_ALLOWED_NUMBERS=919876543210,447700900123
```

Then `npm install` (pulls `@whiskeysockets/baileys`) and restart. A QR code prints in the
terminal the first time; scan it with **WhatsApp → Settings → Linked devices**.

`WHATSAPP_ALLOWED_NUMBERS` is required: with it empty the bridge refuses to connect, because
a paired account receives DMs from anyone who has the number. Numbers are compared as digits
with the country code, so `+91 98765 43210` and `919876543210` are the same person. Group
chats are not answered — a group has no number to match, and there is no group allowlist.

**The honest warnings:**

- WhatsApp's Terms of Service prohibit automating a personal account. Enforcement is
  automated and unappealable; numbers get banned.
- Use a **secondary SIM**. Do not risk the number your life runs on.
- Messages transit WhatsApp's servers. Quasnooze's processing is local; the transport is not.
- The bridge is the most fragile part of Quasnooze because it chases a moving target.

If those trade-offs are unacceptable — and for most people they should be — use Telegram,
which offers the same "message my assistant from my phone" experience officially.

## Web panel / PWA

Open `http://<host>:7777?key=YOUR_KEY` once per device. The key is stored in a cookie.

- **iPhone:** Safari → Share → Add to Home Screen. Mic works in iOS 14.5+.
- **Android:** Chrome → ⋮ → Add to Home screen. Mic works in Chrome.
- Full-screen, push-to-talk, spoken replies with 🔈.

Tip: put the panel behind [Tailscale](https://tailscale.com) if you want it reachable
outside your home network without exposing a port to the internet. Do **not** port-forward
Quasnooze directly to the public internet.

### Pairing: `quasnooze pair`

Prints the LAN URL with the key attached, plus a QR code generated **locally** by
`qrcode-terminal` (`npm i qrcode-terminal`). The QR is never sent to a third-party QR service —
that would be an amusing way to hand your access key to someone else.

### Wake word

The 👂 toggle in the panel header enables "Hey Quasnooze". It uses the browser's own recogniser in
continuous mode to match the phrase while the tab is open. Browser speech recognition may send
microphone audio to the browser vendor even before a command follows the wake word, so the toggle
asks for explicit consent and points at the Windows voice host for recognition that stays on the
device. It stops when the tab or app closes, and the toggle is off by default on every device —
always-on microphones should be a choice, not a default.

On iOS, Safari may pause recognition when the screen locks; keep the screen on for hands-free
use, or use the mic button on the lock screen's dictation instead.
