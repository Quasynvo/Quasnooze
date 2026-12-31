/**
 * egress.js — every byte that can leave this machine, listed (#539).
 *
 * "Local-first" is a claim; this module makes it auditable. Every
 * outbound destination Quasnooze can reach is declared here with what
 * it receives, whether it is on by default, and what turns it off.
 * `quasnooze egress` prints the inventory for THIS configuration —
 * configured destinations are named, unconfigured ones are shown as
 * dormant — so a user can answer "what leaves my machine, and when?"
 * without reading the source.
 *
 * This is a declaration, not a runtime monitor: it describes the code
 * as shipped. Adding a new network caller without adding its row here
 * is the bug this file exists to prevent — the test suite pins the
 * well-known hosts against the catalogue.
 *
 * Off by default until configured: every row except the local ones
 * needs an env setting (a key, a token, a channel enable flag) before
 * a single byte moves. The one exception with a check on boot is the
 * opt-in update notice (#541), default-off and consent-gated.
 */
import { providerCatalogue } from "./providers.js";
import { CLI_PRESETS } from "./cli-provider.js";

export function isLoopbackUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

/** Host portion of a URL for display; "invalid URL" never throws. */
export function hostOf(url) {
  try { return new URL(url).host; } catch { return "(invalid URL)"; }
}

const always = (when) => when;
const whenConfigured = (condition) => condition;

/**
 * Build the egress inventory for a config/env pair.
 * Row shape: { id, destination, what, when, active, offSwitch }
 *   active  — true when this configuration would actually use it
 *   when    — human text: the trigger
 *   offSwitch — the exact env/config that silences it, or null for local
 */
export function egressInventory(cfg, env = {}) {
  const rows = [];
  const llm = cfg.llm || {};

  // ── the brain ──────────────────────────────────────────────────────────
  if (llm.provider === "ollama") {
    const url = llm.ollamaUrl || "http://127.0.0.1:11434";
    rows.push({
      id: "brain.ollama",
      destination: `${url} (${isLoopbackUrl(url) ? "this machine" : "LAN/other host you configured"})`,
      what: "Chat turns: your messages, tool results and memory context sent to the model server.",
      when: "Every turn that is not answered by the deterministic fast path.",
      active: true,
      offSwitch: null,
    });
  } else if (llm.provider === "openai") {
    rows.push({
      id: "brain.cloud",
      destination: `${llm.openaiBaseUrl || "https://api.openai.com/v1"} (${llm.presetLabel || llm.preset || "OpenAI-compatible"})`,
      what: "Chat turns: your messages, tool results and memory context sent to the cloud endpoint.",
      when: "Every turn that is not answered by the deterministic fast path.",
      active: true,
      offSwitch: "LLM_PROVIDER=ollama (local) or LLM_PROVIDER=mock",
    });
    if (llm.preset === "openrouter") {
      rows.push({
        id: "brain.openrouter-attribution",
        destination: "openrouter.ai (HTTP-Referer / X-Title headers)",
        what: "Your app name and localhost panel URL in request headers — no message content.",
        when: "Every OpenRouter turn.",
        active: true,
        offSwitch: "A preset other than openrouter (attribution only applies there)",
      });
    }
  } else if (llm.provider === "cli") {
    const preset = llm.cliPreset || {};
    rows.push({
      id: "brain.cli",
      destination: `${preset.binary || "cli"} (local subprocess; the vendor's cloud, via their app)`,
      what: "The flattened conversation transcript on the CLI's stdin. Auth stays in the vendor's own vault — no key passes through Quasnooze.",
      when: "Every turn the fast path does not answer.",
      active: true,
      offSwitch: "LLM_PROVIDER=ollama (local) or LLM_PROVIDER=mock",
    });
  } else if (llm.provider === "mock") {
    rows.push({
      id: "brain.mock",
      destination: "(nowhere)",
      what: "Canned replies. No model, no network.",
      when: "Every turn.",
      active: true,
      offSwitch: null,
    });
  }

  // Fallback hops can also leave the machine even when the primary is local.
  const fallback = String(llm.fallback || "").toLowerCase();
  if (fallback === "openai" && llm.provider !== "openai") {
    rows.push({
      id: "brain.fallback-cloud",
      destination: `${llm.openaiBaseUrl || "https://api.openai.com/v1"} (fallback)`,
      what: "Only when the primary fails: the same turn payload goes to the cloud endpoint.",
      when: "Primary provider failure, if LLM_FALLBACK=openai.",
      active: Boolean(llm.openaiKey),
      offSwitch: "LLM_FALLBACK= (empty) or LLM_FALLBACK=off",
    });
  }

  // ── chat channels (each dormant until its token/enable is set) ────────
  const telegram = cfg.telegram || {};
  rows.push({
    id: "channel.telegram",
    destination: "https://api.telegram.org",
    what: "Messages you send/receive via your bot; the panel is unaffected.",
    when: "While the Telegram channel is enabled (TELEGRAM_TOKEN set).",
    active: Boolean(telegram.token),
    offSwitch: "TELEGRAM_TOKEN= (empty)",
  });

  const discord = cfg.discord || {};
  rows.push({
    id: "channel.discord",
    destination: "wss://gateway.discord.gg (Discord gateway)",
    what: "Gateway events and messages for your bot.",
    when: "While the Discord channel is enabled (DISCORD_BOT_TOKEN set).",
    active: Boolean(discord.token),
    offSwitch: "DISCORD_BOT_TOKEN= (empty)",
  });

  const slack = cfg.slack || {};
  rows.push({
    id: "channel.slack",
    destination: "https://slack.com/api",
    what: "Slack API calls for your workspace bot.",
    when: "While the Slack channel is enabled (SLACK_BOT_TOKEN set).",
    active: Boolean(slack.token || slack.botToken),
    offSwitch: "SLACK_BOT_TOKEN= (empty)",
  });

  const whatsapp = cfg.whatsapp || {};
  rows.push({
    id: "channel.whatsapp",
    destination: "WhatsApp servers (via the Baileys Web protocol)",
    what: "Messages through WhatsApp's infrastructure. Unofficial bridge — see the warning in src/channels/whatsapp.js.",
    when: "Only while WHATSAPP_ENABLED is on AND the allow-list is non-empty.",
    active: Boolean(whatsapp.enabled),
    offSwitch: "WHATSAPP_ENABLED=off",
  });

  const matrix = cfg.matrix || {};
  rows.push({
    id: "channel.matrix",
    destination: matrix.homeserver ? `${hostOf(matrix.homeserver)} (your homeserver)` : "(your MATRIX_HOMESERVER)",
    what: "Client-Server API calls to the homeserver you configured.",
    when: "While MATRIX_ACCESS_TOKEN and MATRIX_HOMESERVER are set.",
    active: Boolean(matrix.homeserver && (matrix.accessToken || env.MATRIX_ACCESS_TOKEN)),
    offSwitch: "MATRIX_ACCESS_TOKEN= (empty)",
  });

  // ── voice ───────────────────────────────────────────────────────────────
  if (cfg.whisperUrl) {
    rows.push({
      id: "voice.whisper-http",
      destination: `${cfg.whisperUrl} (${isLoopbackUrl(cfg.whisperUrl) ? "this machine" : "host you configured"})`,
      what: "Audio clips for transcription when HTTP Whisper is configured.",
      when: "Voice turns, while WHISPER_URL is set.",
      active: true,
      offSwitch: "WHISPER_URL= (empty) — on-device STT remains",
    });
  }
  rows.push({
    id: "voice.on-device",
    destination: "(nowhere — on-device)",
    what: "On-device speech recognition runs locally; audio never leaves the machine.",
    when: "Voice turns when the on-device engine is selected.",
    active: true,
    offSwitch: null,
  });

  // ── tools & misc (opt-in, dormant by default) ──────────────────────────
  rows.push({
    id: "tool.web-search",
    destination: "https://html.duckduckgo.com (DuckDuckGo HTML)",
    what: "Search queries from the web_search tool result the agent decides to run.",
    when: "Only when a turn invokes the search tool.",
    active: true,
    offSwitch: "Disable the web_search tool/skill (opt-in per turn)",
  });

  rows.push({
    id: "update.registry",
    destination: "https://registry.npmjs.org (Quasnooze package metadata)",
    what: "A version lookup only: nothing about you, your config, or your usage.",
    when: "Manually (`quasnooze update`), or weekly IF you opt in (`quasnooze update --notice on`).",
    active: false,
    offSwitch: "Default off — consent via `quasnooze update --notice on`; revoke with `--notice off`",
  });

  // Provider catalogue rows for dormant cloud presets: honest dormancy.
  for (const row of providerCatalogue(env, llm.preset || "")) {
    if (row.transport === "cli") {
      const preset = CLI_PRESETS[row.id];
      rows.push({
        id: `preset.${row.id}`,
        destination: `${preset?.binary || row.id} (local CLI)`,
        what: "Dormant unless LLM_PROVIDER selects it; then turns go to that CLI on stdin.",
        when: `Only if LLM_PROVIDER=${row.id}.`,
        active: llm.preset === row.id,
        offSwitch: `LLM_PROVIDER=ollama (or any other preset)`,
      });
    } else if (row.kind === "cloud" && !row.active) {
      rows.push({
        id: `preset.${row.id}`,
        destination: hostOf(row.baseUrl || ""),
        what: "Dormant: only used if you select this preset.",
        when: `Only if LLM_PROVIDER=${row.id}.`,
        active: false,
        offSwitch: `LLM_PROVIDER=ollama (or any other preset)`,
      });
    }
  }

  return rows;
}

/** The text `quasnooze egress` prints. */
export function egressReport(cfg, env = {}) {
  const rows = egressInventory(cfg, env);
  const active = rows.filter((r) => r.active);
  const lines = [
    "",
    `  Egress inventory — what can leave this machine, for this configuration.`,
    `  ${active.length} active destination(s); ${rows.length - active.length} dormant. Nothing below is fetched silently:`,
    "  dormant rows need an env setting from you before a single byte moves.",
    "",
  ];
  for (const r of rows) {
    lines.push(`  ${r.active ? "●" : "○"} ${r.destination}`);
    lines.push(`      ${r.what}`);
    lines.push(`      when: ${r.when}`);
    lines.push(`      off:  ${r.offSwitch || "n/a (local)"}`);
    lines.push("");
  }
  lines.push("  This describes the shipped code paths. The update check is the only");
  lines.push("  periodic caller, and it is opt-in and default-off (#541).");
  lines.push("");
  return lines.join("\n");
}
