#!/usr/bin/env node
import { resolveStatePaths, assertNoLegacyState, setupCommandHint, startCommandHint } from "../src/state-paths.js";
import { nodeSupport } from "../src/runtime.js";
import { createServer as createNetServer } from "node:net";
import { normalizeBrandEnv } from "../src/brand-config.js";
import { parseSetupEnv, renderSetupEnv } from "../src/setup-env.js";
import { resolveModelChoice, recommendOllamaModel, formatModelDownloadEstimate } from "../src/model-choice.js";
import { checkVoice } from "../src/voice.js";
import { detectCli } from "../src/cli-provider.js";
import { runFirstAnswerFlow, ollamaCompletion, formatFirstAnswerReport, FIRST_ANSWER_STATUSES } from "../src/first-answer.js";
/**
 * scripts/setup.js — the guided onboarding.
 *
 *   npm run setup          walk through everything, write .env, verify
 *   npm run setup -- --local  short local-only path to a verified first answer (#356)
 *   npm run doctor         just verify (same code, no prompts)
 *
 * Design rules:
 *  • never overwrite a value you already have — it is offered as the default;
 *  • verify tokens against the real API before saving, so you find out now
 *    rather than at 2am wondering why the bot is silent;
 *  • do not require anything. Every step is skippable; Quasnooze boots with an
 *    almost-empty .env;
 *  • no dependencies — plain readline.
 */
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, renameSync, openSync, fchmodSync, closeSync, chmodSync, unlinkSync } from "node:fs";
import { spawn } from "node:child_process";
import { networkInterfaces, totalmem } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const paths = resolveStatePaths({ root: ROOT });
assertNoLegacyState(ROOT, paths);
const ENV_PATH = paths.envPath;
const EXAMPLE_PATH = join(ROOT, ".env.example");

/* ────────────────────────────── pretty output ──────────────────────────── */

const C = {
  coral: (s) => `\x1b[38;5;87m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  teal: (s) => `\x1b[38;5;79m${s}\x1b[0m`,
  gold: (s) => `\x1b[38;5;214m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
};

const ok = (m) => console.log(`  ${C.green("✔")} ${m}`);
const no = (m) => console.log(`  ${C.red("✖")} ${m}`);
const warn = (m) => console.log(`  ${C.gold("▲")} ${m}`);
const hint = (m) => console.log(`    ${C.dim(m)}`);

function section(title, blurb) {
  console.log(`\n${C.coral("━".repeat(4))} ${C.bold(title)}`);
  if (blurb) console.log(C.dim(`   ${blurb}`));
  console.log("");
}

/* ─────────────────────────────── env parsing ───────────────────────────── */

function parseEnvFile(path) {
  return existsSync(path) ? parseSetupEnv(readFileSync(path, "utf8")) : {};
}

function renderEnv(values) {
  const example = existsSync(EXAMPLE_PATH) ? readFileSync(EXAMPLE_PATH, "utf8") : "";
  return renderSetupEnv(example, values);
}

/* ─────────────────────────────── prompting ─────────────────────────────── */

const rl = createInterface({ input: stdin, output: stdout });

// ── line queue ─────────────────────────────────────────────────────────────
// readline's own question() hangs forever (and Node exits 13) if stdin ends
// mid-prompt, and its 'close' fires before buffered lines are consumed when
// input is piped. A tiny queue fixes both: lines are delivered in order, and
// "no more input" is a normal value we can handle instead of a hang.
const EofError = Object.assign(new Error("input ended"), { code: "PINCH_EOF" });
const lineQueue = [];
const lineWaiters = [];
let inputEnded = false;

rl.on("line", (line) => {
  const waiter = lineWaiters.shift();
  if (waiter) waiter(line);
  else lineQueue.push(line);
});
rl.on("close", () => {
  inputEnded = true;
  while (lineWaiters.length) lineWaiters.shift()(null);
});

function nextLine() {
  if (lineQueue.length) return Promise.resolve(lineQueue.shift());
  if (inputEnded) return Promise.resolve(null);
  return new Promise((resolve) => lineWaiters.push(resolve));
}

async function question(text) {
  stdout.write(text);
  const line = await nextLine();
  if (line === null) throw EofError;
  return line;
}

async function ask(question_, fallback = "") {
  const suffix = fallback ? C.dim(` [${fallback}]`) : "";
  const answer = (await question(`  ${question_}${suffix} ${C.coral("›")} `)).trim();
  return answer || fallback;
}

async function confirm(question_, fallback = true) {
  const answer = (await question(`  ${question_} ${C.dim(`(${fallback ? "Y/n" : "y/N"})`)} ${C.coral("›")} `))
    .trim()
    .toLowerCase();
  if (!answer) return fallback;
  return answer.startsWith("y");
}

async function choose(question_, options, fallbackIndex = 0) {
  console.log(`  ${question_}`);
  options.forEach((opt, i) => console.log(`    ${C.coral(String(i + 1))}. ${opt.label} ${C.dim(opt.hint || "")}`));
  const answer = (await question(`  ${C.dim(`[${fallbackIndex + 1}]`)} ${C.coral("›")} `)).trim();
  const index = answer ? Number(answer) - 1 : fallbackIndex;
  return options[index] && index >= 0 && index < options.length ? options[index] : options[fallbackIndex];
}

/* ──────────────────────────────── helpers ──────────────────────────────── */

const digits = (s) => String(s || "").replace(/\D/g, "");

function lanUrl(port) {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs || []) {
      if (addr.family === "IPv4" && !addr.internal) return `http://${addr.address}:${port}`;
    }
  }
  return `http://localhost:${port}`;
}

async function jsonFetch(url, options = {}, timeout = 15000) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { ok: res.ok, status: res.status, body };
}

/* ─────────────────────────────── verification ──────────────────────────── */

/** Bind-test a port without keeping it: `doctor` must say "already running" now, not at next boot. */
async function checkPortFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const probe = createNetServer();
    probe.once("error", (err) => resolve({ free: false, code: err.code }));
    probe.listen(port, host, () => probe.close(() => resolve({ free: true })));
  });
}

async function checkOllama(url) {
  try {
    const { ok: good, body } = await jsonFetch(`${url}/api/tags`, {}, 4000);
    if (!good) return { ok: false, error: `HTTP ${body?.status || "error"}` };
    return { ok: true, models: (body.models || []).map((m) => m.name) };
  } catch (err) {
    return { ok: false, error: err.name === "TimeoutError" ? "timed out" : err.message };
  }
}

/**
 * Tokens get pasted from web pages, PDFs and chat apps, which is exactly how
 * quotes and stray spaces end up inside them. Checking the shape first is
 * better feedback, and it also means the only thing that ever reaches a
 * provider is a string that matches that provider's format — not whatever
 * happened to be on the line in .env.
 */
const TOKEN_SHAPE = {
  telegram: /^\d{6,12}:[A-Za-z0-9_-]{30,}$/,
  discord: /^[A-Za-z0-9._-]{50,}$/,
  slack: /^xox[abposr]-[A-Za-z0-9-]{10,}$/,
};

function shapeOf(kind, token) {
  const re = TOKEN_SHAPE[kind];
  if (!token) return "empty";
  if (re && !re.test(token)) return `${kind} token does not look like a ${kind} token (check for quotes or a missing character)`;
  return null;
}

async function checkTelegram(token) {
  const bad = shapeOf("telegram", token);
  if (bad) return { ok: false, error: bad };
  try {
    // The token is pasted from a browser and ends up in a URL path. Percent-
    // encode it so a stray "/", "?", "#" or space cannot reshape the request
    // to the provider — the shape regex above is a courtesy, this is the
    // actual confinement.
    const { body } = await jsonFetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`);
    if (!body?.ok) return { ok: false, error: body?.description || "invalid token" };
    return { ok: true, label: `@${body.result.username}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function checkDiscord(token) {
  const bad = shapeOf("discord", token);
  if (bad) return { ok: false, error: bad };
  try {
    const { ok: good, body } = await jsonFetch("https://discord.com/api/v10/users/@me", {
      headers: { authorization: `Bot ${token}` },
    });
    if (!good) return { ok: false, error: body?.message || "invalid token" };
    return { ok: true, label: `${body.username}#${body.discriminator}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function checkSlack(token) {
  const bad = shapeOf("slack", token);
  if (bad) return { ok: false, error: bad };
  try {
    const { body } = await jsonFetch("https://slack.com/api/auth.test", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "{}",
    });
    if (!body?.ok) return { ok: false, error: body?.error || "invalid token" };
    return { ok: true, label: `${body.user} @ ${body.team}` };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/* ──────────────────────────────── the wizard ───────────────────────────── */

/**
 * Atomic .env write shared by full and local setup: back up the previous
 * file (0600), write to a sibling temp file, then rename over .env.
 */
function writeEnvFile(values) {
  // Copy rather than check-then-copy: if there is no .env, ENOENT tells us so
  // and there is nothing to back up. Same outcome, no race.
  try {
    const backup = `${ENV_PATH}.backup-${Date.now()}`;
    copyFileSync(ENV_PATH, backup);
    try { chmodSync(backup, 0o600); } catch { /* Windows ACLs handle ownership */ }
    hint(`previous .env copied to ${basename(backup)}`);
  } catch (err) {
    if (err.code !== "ENOENT") hint(`could not back up the old .env: ${err.message}`);
  }
  mkdirSync(dirname(ENV_PATH), { recursive: true, mode: 0o700 });
  const envTmp = `${ENV_PATH}.${process.pid}.tmp`;
  try {
    const fd = openSync(envTmp, "w", 0o600);
    try {
      try { fchmodSync(fd, 0o600); } catch { /* Windows ACLs handle ownership */ }
      writeFileSync(fd, renderEnv(values), "utf8");
    } finally {
      closeSync(fd);
    }
    renameSync(envTmp, ENV_PATH);
  } catch (err) {
    try { unlinkSync(envTmp); } catch { /* best-effort tmp cleanup */ }
    throw err;
  }
  console.log(`\n  ${C.green("✔")} wrote ${C.bold(".env")} (permissions: keep this file private)\n`);
}

/** Streamed `ollama pull` for the local path; rejects so the flow can report
 *  an interrupted download instead of claiming success. */
function pullOllamaModel(model) {
  return new Promise((resolve, reject) => {
    console.log(C.dim(`\n   streaming: ollama pull ${model}\n`));
    const child = spawn("ollama", ["pull", model], { stdio: "inherit" });
    child.on("error", (err) => reject(new Error(
      `could not run \`ollama\` (${err.code || err.message}) — install it from https://ollama.com, then retry`,
    )));
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ollama pull exited with code ${code} — re-running resumes from the partial download`));
    });
  });
}

async function setup() {
  const existing = parseEnvFile(ENV_PATH);
  const values = { ...existing };

  console.log(C.coral(`
   ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
      ✦  ${C.bold("Q U A S N O O Z E")} ${C.dim("setup")}
   ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀`));
  console.log(`
   Seven short steps. Everything is optional except your name and a brain.
   Press ${C.bold("Enter")} to accept the default shown in brackets.
   ${C.dim("Nothing is uploaded anywhere by this script.")}
`);

  /* 1 ─ identity ───────────────────────────────────────────────────────── */
  section("1/7 · Who am I working for?", "Just so Quasnooze knows what to call you.");
  values.OWNER_NAME = await ask("Your name", values.OWNER_NAME || "friend");
  const guessTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  values.OWNER_TIMEZONE = await ask("Timezone", values.OWNER_TIMEZONE || guessTz);

  /* 2 ─ brain ──────────────────────────────────────────────────────────── */
  section("2/7 · The brain", "The model that does the thinking. Local is private and free.");
  const provider = await choose(
    "How should Quasnooze think?",
    [
      { label: "Ollama (local)", hint: "— private, free, recommended" },
      { label: "OpenAI-compatible API", hint: "— OpenAI, Groq, LM Studio, vLLM, OpenRouter" },
      { label: "Subscription CLI brain", hint: "— bring your own Claude/Codex/Gemini login; no API key" },
      { label: "Mock brain", hint: "— no model, canned replies, just to try the plumbing" },
    ],
    values.LLM_PROVIDER === "openai" ? 1 : values.LLM_PROVIDER === "mock" ? 2 : 0
  );

  if (provider.label.startsWith("Ollama")) {
    values.LLM_PROVIDER = "ollama";
    values.OLLAMA_URL = await ask("Ollama URL", values.OLLAMA_URL || "http://127.0.0.1:11434");
    const rec = recommendOllamaModel({ totalMemBytes: totalmem() });
    hint(`Recommended for this machine: ${rec.model} (~${rec.approxDownloadGb} GB) — ${rec.reason}`);
    const probe = await checkOllama(values.OLLAMA_URL);
    if (probe.ok) {
      ok(`Ollama is running — ${probe.models.length} model(s) installed`);
      probe.models.forEach((name, index) => hint(`${index + 1}. ${name}`));
      let selected = false;
      while (!selected) {
        try {
          values.OLLAMA_MODEL = resolveModelChoice(
            await ask("Model number or name", values.OLLAMA_MODEL || probe.models[0] || rec.model),
            probe.models,
            probe.models[0] || rec.model
          );
          selected = true;
        } catch (err) { warn(err.message); }
      }
      if (!probe.models.includes(values.OLLAMA_MODEL)) {
        const sizeNote = formatModelDownloadEstimate(values.OLLAMA_MODEL, rec);
        const pull = await confirm(`"${values.OLLAMA_MODEL}" is not installed. Pull it now? (${sizeNote}; re-running resumes interrupted downloads)`, true);
        if (pull) {
          console.log(C.dim(`\n   streaming: ollama pull ${values.OLLAMA_MODEL}\n`));
          await new Promise((resolve) => {
            const child = spawn("ollama", ["pull", values.OLLAMA_MODEL], { stdio: "inherit" });
            child.on("error", () => {
              warn("could not run `ollama` — install it from https://ollama.com then run the pull yourself");
              resolve();
            });
            child.on("exit", (code) => {
              if (code !== 0) {
                warn(`ollama pull exited with code ${code}. Re-run \`ollama pull ${values.OLLAMA_MODEL}\` to resume from partial download.`);
              }
              resolve();
            });
          });
        } else {
          hint(`later: ollama pull ${values.OLLAMA_MODEL}`);
        }
      }
    } else {
      warn(`Ollama is not reachable at ${values.OLLAMA_URL} (${probe.error})`);
      hint("Install: https://ollama.com  →  then run `ollama serve` in another terminal.");
      values.OLLAMA_MODEL = await ask("Model to use once it is running", values.OLLAMA_MODEL || rec.model);
      hint(`later: ${rec.fallbackCommand} (interrupted downloads resume automatically)`);
      hint(`nobody home yet — Quasnooze still boots, and will tell you clearly when the brain is down.`);
    }
    hint("After setup on Windows, run `npm run desktop:doctor -- --mic` to verify microphone & speech prerequisites.");
  } else if (provider.label.startsWith("OpenAI")) {
    values.LLM_PROVIDER = "openai";
    values.OPENAI_BASE_URL = await ask("Base URL", values.OPENAI_BASE_URL || "https://api.openai.com/v1");
    values.OPENAI_KEY = values.OPENAI_KEY || values.OPENAI_API_KEY || "";
    const key = await ask("API key (stored only in .env)", values.OPENAI_KEY ? "•••• (keep)" : "");
    if (key && !key.includes("••••")) values.OPENAI_API_KEY = key;
    values.OPENAI_MODEL = await ask("Model", values.OPENAI_MODEL || "gpt-4o-mini");
    if (values.OPENAI_API_KEY) ok("key saved — Quasnooze will call this endpoint only when you talk to it");
    else warn("no key set — set OPENAI_API_KEY later or the brain will error");
  } else if (provider.label.startsWith("Subscription")) {
    const family = [
      { id: "claude-code", label: "Claude Code", binary: "claude" },
      { id: "codex", label: "Codex", binary: "codex" },
      { id: "gemini-cli", label: "Gemini CLI", binary: "gemini" },
      { id: "cursor-cli", label: "Cursor Agent CLI", binary: "cursor-agent" },
      { id: "copilot-cli", label: "GitHub Copilot CLI", binary: "copilot" },
    ];
    const chosen = await choose("Which CLI is already signed in on this machine?", family.map((f) => ({ label: `${f.label} (${f.binary})` })), 0);
    const pick = family.find((f) => chosen.label.startsWith(f.label)) || family[0];
    values.LLM_PROVIDER = pick.id;
    const found = await detectCli(pick.binary);
    if (found.found) ok(`${pick.binary} found${found.version ? ` (${found.version})` : ""} — run \`${pick.binary}\` once to sign in if you have not already`);
    else warn(`${pick.binary} is not on PATH yet — install it and sign in once; Quasnooze will happily wait`);
    hint("Each turn is handed to that CLI on stdin; nothing goes anywhere else.");
  } else {
    values.LLM_PROVIDER = "mock";
    warn("mock brain selected: the plumbing works, the intelligence does not.");
  }

  /* 3 ─ workspace ──────────────────────────────────────────────────────── */
  section("3/7 · Where may Quasnooze work?", "Reading, writing and shell commands are confined to these folders.");
  hint(`current: ${values.QUASNOOZE_WORKSPACE || "(your home directory)"}`);
  const ws = await ask("Workspace root(s), comma separated", values.QUASNOOZE_WORKSPACE || "");
  if (ws) values.QUASNOOZE_WORKSPACE = ws;

  /* 4 ─ chat apps ──────────────────────────────────────────────────────── */
  section("4/7 · Chat apps", "Message Quasnooze from the apps you already use. Skip any you don't want.");

  // Telegram
  console.log(`\n  ${C.bold("Telegram")} ${C.dim("— easiest, ~2 minutes")}`);
  hint("1. Open Telegram, message @BotFather, send /newbot, pick a name");
  hint("2. Paste the token it gives you here");
  hint("3. Message @userinfobot to get your numeric id (locks the bot to you)");
  if (await confirm("Set up Telegram?", Boolean(values.TELEGRAM_TOKEN))) {
    const token = await ask("Bot token", values.TELEGRAM_TOKEN || "");
    if (token) {
      const result = await checkTelegram(token);
      if (result.ok) {
        ok(`token valid — bot is ${result.label}`);
        values.TELEGRAM_TOKEN = token;
        const ids = await ask("Your Telegram user id(s), comma separated", values.TELEGRAM_ALLOWED_IDS || "");
        values.TELEGRAM_ALLOWED_IDS = digits(ids) ? ids.replace(/[^\d,\s]/g, "") : "";
        if (!values.TELEGRAM_ALLOWED_IDS) {
          warn("no id set — the bot will refuse everyone and show them their id to add.");
        }
      } else {
        no(`token rejected: ${result.error}`);
        values.TELEGRAM_TOKEN = existing.TELEGRAM_TOKEN || "";
      }
    }
  }

  // Discord
  console.log(`\n  ${C.bold("Discord")} ${C.dim("— 5 minutes, needs one intent enabled")}`);
  hint("1. discord.com/developers/applications → New Application → Bot → Reset Token");
  hint("2. In the Bot tab, enable MESSAGE CONTENT INTENT (required)");
  hint("3. OAuth2 → URL Generator → scope `bot` → invite it to your server");
  hint("4. Right-click the channel → Copy Channel ID (enable Developer Mode in settings)");
  if (await confirm("Set up Discord?", Boolean(values.DISCORD_BOT_TOKEN))) {
    const token = await ask("Bot token", values.DISCORD_BOT_TOKEN || "");
    if (token) {
      const result = await checkDiscord(token);
      if (result.ok) {
        ok(`token valid — bot is ${result.label}`);
        values.DISCORD_BOT_TOKEN = token;
        values.DISCORD_CHANNEL_IDS = await ask(
          "Channel id(s) to watch, comma separated (blank = every channel it can see)",
          values.DISCORD_CHANNEL_IDS || ""
        );
        hint("if messages get ignored, MESSAGE CONTENT INTENT is almost always the reason");
      } else {
        no(`token rejected: ${result.error}`);
      }
    }
  }

  // Slack
  console.log(`\n  ${C.bold("Slack")} ${C.dim("— 5 minutes, workspace admin needed")}`);
  hint("api.slack.com/apps → From scratch → OAuth & Permissions → Bot token scopes:");
  hint("chat:write, channels:history, channels:read, users:read");
  hint("Install to workspace → copy the xoxb- token → invite the bot to a channel");
  if (await confirm("Set up Slack?", Boolean(values.SLACK_BOT_TOKEN))) {
    const token = await ask("Bot token (xoxb-…)", values.SLACK_BOT_TOKEN || "");
    if (token) {
      const result = await checkSlack(token);
      if (result.ok) {
        ok(`token valid — ${result.label}`);
        values.SLACK_BOT_TOKEN = token;
        values.SLACK_CHANNEL_IDS = await ask(
          "Channel id(s) to watch (C0123…), comma separated",
          values.SLACK_CHANNEL_IDS || ""
        );
      } else {
        no(`token rejected: ${result.error}`);
      }
    }
  }

  // WhatsApp
  console.log(`\n  ${C.bold("WhatsApp")} ${C.dim("— optional, read this")}`);
  warn("This uses the unofficial WhatsApp Web protocol (Baileys).");
  hint("· Automating a personal account breaks WhatsApp's Terms of Service.");
  hint("· Accounts do get banned for it. Use a SECONDARY number you can lose.");
  hint("· Your messages still pass through WhatsApp's servers, as always.");
  if (await confirm("Enable WhatsApp anyway?", values.WHATSAPP_ENABLED === "true")) {
    values.WHATSAPP_ENABLED = "true";
    values.WHATSAPP_ALLOWED_NUMBERS = await ask(
      "Allowed phone numbers with country code, comma separated (blank = ask on first message)",
      values.WHATSAPP_ALLOWED_NUMBERS || ""
    );
    if (!existsSync(join(ROOT, "node_modules", "@whiskeysockets"))) {
      if (await confirm("Install the WhatsApp bridge now? (npm install, ~40MB)", true)) {
        await new Promise((resolve) => {
          const child = spawn("npm", ["install", "--no-audit", "--no-fund"], { cwd: ROOT, stdio: "inherit" });
          child.on("error", () => { warn("npm install failed — run it yourself later"); resolve(); });
          child.on("exit", resolve);
        });
      }
    }
  } else {
    values.WHATSAPP_ENABLED = "false";
  }

  /* 5 ─ about you ─────────────────────────────────────────────────────── */
  section("5/7 · Tell Quasnooze about you", "Written once, read every turn, never invented beyond.");
  hint("Like an about-me note. One fact per line, blank line to finish.");
  hint("Example: Name: Ranjith · City: Chennai · Work: ML engineer at Accenture");
  const settings = normalizeBrandEnv({ ...values, ...normalizeBrandEnv(process.env) });
  const existingProfile = settings.PINCH_PROFILE || join(settings.PINCH_DATA || paths.dataDir, "profile.md");
  const profileLines = [];
  // Read without an existsSync probe: ENOENT means "no profile yet", and there
  // is no check-then-use window for a race to slip through.
  let current = "";
  try {
    current = readFileSync(existingProfile, "utf8").trim();
  } catch {
    current = "";
  }
  if (current) {
    ok(`you already have a profile (${current.split("\n").length} line(s)) — press Enter to keep it`);
    // Profile contents are personal; never echo them into setup logs.
  }
  for (let i = 0; i < 6; i++) {
    const line = (await question(`  ${C.dim(i === 0 ? "fact" : "more (blank to stop)")} ${C.coral("›")} `)).trim();
    if (!line) break;
    profileLines.push(line);
  }
  if (profileLines.length) {
    // No existsSync gate: writeFileSync creates or truncates in one step, so
    // there is no window between "does it exist" and "write it".
    try {
      mkdirSync(dirname(existingProfile), { recursive: true, mode: 0o700 });
      // Write-then-rename: the file you already have is either the old one or
      // the new one, never a half-written mixture (same trick store.js uses).
      const tmp = `${existingProfile}.${process.pid}.tmp`;
      try {
        const fd = openSync(tmp, "w", 0o600);
        try {
          try { fchmodSync(fd, 0o600); } catch { /* Windows ACLs handle ownership */ }
          writeFileSync(fd, profileLines.join("\n") + "\n", "utf8");
        } finally {
          closeSync(fd);
        }
        renameSync(tmp, existingProfile);
      } catch (err) {
        try { unlinkSync(tmp); } catch { /* best-effort tmp cleanup */ }
        throw err;
      }
      ok(`saved ${profileLines.length} fact(s) to data/profile.md`);
    } catch (err) {
      warn(`could not write the profile: ${err.message}`);
    }
  }

  /* 6 ─ voice ──────────────────────────────────────────────────────────── */
  section("6/7 · Voice", "Talking to Quasnooze from your phone.");
  hint("The web panel has a mic button that uses your phone's own speech engine:");
  hint("· iPhone/iPad — Safari (iOS 14.5+), tap 🎙️, speak, it sends automatically");
  hint("· Android   — Chrome, tap 🎙️, speak, it sends automatically");
  hint("Replies can be spoken aloud with the 🔈 button in the header.");
  hint("Add the panel to your home screen for a full-screen, always-on feel.");
  const whisper = await ask(
    "Optional: whisper.cpp URL for transcribing voice notes sent in chat apps (blank to skip)",
    values.WHISPER_URL || ""
  );
  if (whisper) values.WHISPER_URL = whisper;

  /* 6 ─ security ──────────────────────────────────────────────────────── */
  section("7/7 · Locking it down", "Quasnooze listens on your LAN so your phone can reach it.");
  values.QUASNOOZE_PORT = await ask("Port", values.QUASNOOZE_PORT || "7777");
  values.QUASNOOZE_HOST = "0.0.0.0";
  if (!values.QUASNOOZE_KEY) values.QUASNOOZE_KEY = randomBytes(18).toString("hex");
  const keepKey = await confirm(
    `Keep the generated access key (stored privately in .env)? Without one, anyone on your Wi-Fi can use Quasnooze.`,
    true
  );
  if (!keepKey) values.QUASNOOZE_KEY = "";

  const autoApprove = await confirm(
    "Let Quasnooze run shell commands and write files WITHOUT asking each time? (not recommended)",
    values.QUASNOOZE_AUTO_APPROVE === "true"
  );
  values.QUASNOOZE_AUTO_APPROVE = autoApprove ? "true" : "false";

  /* ── write ───────────────────────────────────────────────────────────── */
  writeEnvFile(values);

  /* ── verify ──────────────────────────────────────────────────────────── */
  await doctor(values);
  rl.close();
}

/* ──────────────────────────────── doctor ───────────────────────────────── */

/**
 * The short local-only path (#356): no identity/channel/voice/lockdown
 * prompts — a local brain, a consented download, and a verified first
 * answer read back before "ready". Settings are written either way so a
 * retry keeps them; a mock is never substituted.
 */
async function setupLocal() {
  const existing = parseEnvFile(ENV_PATH);
  const values = { ...existing };

  console.log(C.coral(`
   ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
      ✦  ${C.bold("Q U A S N O O Z E")} ${C.dim("setup --local")}
   ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀`));
  console.log(`
   The short path to a first real local answer. Identity, chat apps,
   voice and lockdown prompts are skipped — run full ${C.bold("npm run setup")}
   any time to change them. Microphone and cloud stay off.
   ${C.dim("Nothing is uploaded anywhere by this script.")}
`);

  // Identity defaults are kept silently so the local path stays short;
  // existing .env values always win.
  values.OWNER_NAME = values.OWNER_NAME || "friend";
  values.OWNER_TIMEZONE = values.OWNER_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

  section("The brain (local only)", "Ollama on this machine — private, free, no key, no cloud.");
  values.LLM_PROVIDER = "ollama";
  values.OLLAMA_URL = await ask("Ollama URL", values.OLLAMA_URL || "http://127.0.0.1:11434");
  const rec = recommendOllamaModel({ totalMemBytes: totalmem() });
  hint(`Recommended for this machine: ${rec.model} (~${rec.approxDownloadGb} GB) — ${rec.reason}`);
  const probe = await checkOllama(values.OLLAMA_URL);
  if (probe.ok) {
    ok(`Ollama is running — ${probe.models.length} model(s) installed`);
    probe.models.forEach((name, index) => hint(`${index + 1}. ${name}`));
    let selected = false;
    while (!selected) {
      try {
        values.OLLAMA_MODEL = resolveModelChoice(
          await ask("Model number or name", values.OLLAMA_MODEL || probe.models[0] || rec.model),
          probe.models,
          probe.models[0] || rec.model
        );
        selected = true;
      } catch (err) { warn(err.message); }
    }
  } else {
    warn(`Ollama is not reachable at ${values.OLLAMA_URL} (${probe.error})`);
    hint("Install: https://ollama.com  →  then run `ollama serve` in another terminal.");
    values.OLLAMA_MODEL = await ask("Model to use once it is running", values.OLLAMA_MODEL || rec.model);
  }

  const settings = { provider: "ollama", url: values.OLLAMA_URL, model: values.OLLAMA_MODEL };
  const result = await runFirstAnswerFlow({
    settings,
    estimate: formatModelDownloadEstimate(settings.model, rec),
    probe: () => checkOllama(settings.url),
    confirmDownload: ({ model, estimate }) =>
      confirm(`Download "${model}" now? (${estimate}; interrupted downloads resume)`, true),
    pull: (model) => pullOllamaModel(model),
    complete: (prompt, { signal } = {}) => ollamaCompletion({ url: settings.url, model: settings.model, prompt, signal }),
    onEvent: (event) => {
      if (event.type === "cached") ok(`"${event.model}" is already installed — no download`);
      if (event.type === "completing") console.log(C.dim("   asking the model one real question …"));
    },
  });

  // Local defaults for the skipped lockdown step: localhost-only panel,
  // a generated key if none exists yet, approvals stay manual.
  values.QUASNOOZE_HOST = values.QUASNOOZE_HOST || "127.0.0.1";
  values.QUASNOOZE_PORT = values.QUASNOOZE_PORT || "7777";
  if (!values.QUASNOOZE_KEY) values.QUASNOOZE_KEY = randomBytes(18).toString("hex");
  if (values.QUASNOOZE_AUTO_APPROVE === undefined) values.QUASNOOZE_AUTO_APPROVE = "false";

  writeEnvFile(values);

  console.log("");
  for (const line of formatFirstAnswerReport(result).split("\n")) console.log(`  ${line}`);
  console.log("");

  if (result.status === FIRST_ANSWER_STATUSES.READY) {
    await doctor(values);
    return true;
  }
  warn("Not ready yet — the settings above were saved, so a retry keeps them. Fix the step named in the report, then re-run `npm run first-answer` or `npm run setup -- --local`.");
  return false;
}

async function doctor(values = parseEnvFile(ENV_PATH)) {
  section("Verifying", "Actually calls each service — no guesses.");
  const port = values.QUASNOOZE_PORT || "7777";

  const rows = [];
  rows.push(await checkVoice(values.WHISPER_URL));

  const provider = (values.LLM_PROVIDER || "ollama").toLowerCase();
  if (provider === "ollama") {
    const probe = await checkOllama(values.OLLAMA_URL || "http://127.0.0.1:11434");
    if (probe.ok) {
      const has = probe.models.includes(values.OLLAMA_MODEL);
      rows.push([
        has ? "ok" : "warn",
        `brain: ollama` + (has ? ` · ${values.OLLAMA_MODEL}` : ` running, but ${values.OLLAMA_MODEL} not pulled (ollama pull ${values.OLLAMA_MODEL})`),
      ]);
    } else {
      rows.push(["warn", `brain: ollama unreachable (${probe.error}) — start it with \`ollama serve\``]);
    }
  } else if (provider === "openai") {
    rows.push([values.OPENAI_API_KEY ? "ok" : "warn", `brain: ${values.OPENAI_BASE_URL} · ${values.OPENAI_MODEL}${values.OPENAI_API_KEY ? "" : " (no key)"}`]);
  } else {
    rows.push(["warn", "brain: mock (canned replies)"]);
  }

  if (values.TELEGRAM_TOKEN) {
    const result = await checkTelegram(values.TELEGRAM_TOKEN);
    rows.push([
      result.ok ? "ok" : "fail",
      result.ok
        ? `telegram: ${result.label}${values.TELEGRAM_ALLOWED_IDS ? "" : " — no ALLOWED_IDS set, bot will refuse everyone"}`
        : `telegram: ${result.error}`,
    ]);
  } else rows.push(["skip", "telegram: not configured"]);

  if (values.DISCORD_BOT_TOKEN) {
    const result = await checkDiscord(values.DISCORD_BOT_TOKEN);
    rows.push([
      result.ok ? "ok" : "fail",
      result.ok ? `discord: ${result.label}${values.DISCORD_CHANNEL_IDS ? ` · ${values.DISCORD_CHANNEL_IDS.split(",").length} channel(s)` : " · all channels"}` : `discord: ${result.error}`,
    ]);
  } else rows.push(["skip", "discord: not configured"]);

  if (values.SLACK_BOT_TOKEN) {
    const result = await checkSlack(values.SLACK_BOT_TOKEN);
    rows.push([
      result.ok ? "ok" : "fail",
      result.ok ? `slack: ${result.label}${values.SLACK_CHANNEL_IDS ? ` · ${values.SLACK_CHANNEL_IDS.split(",").length} channel(s)` : " · no channels set!"}` : `slack: ${result.error}`,
    ]);
  } else rows.push(["skip", "slack: not configured"]);

  rows.push([
    values.WHATSAPP_ENABLED === "true" ? "warn" : "skip",
    values.WHATSAPP_ENABLED === "true" ? "whatsapp: enabled (unofficial — use a secondary number)" : "whatsapp: disabled",
  ]);

  rows.push([values.QUASNOOZE_KEY ? "ok" : "warn", values.QUASNOOZE_KEY ? "access key: set" : "access key: EMPTY — anyone on your network can use Quasnooze"]);
  rows.push([values.QUASNOOZE_AUTO_APPROVE === "true" ? "warn" : "ok", values.QUASNOOZE_AUTO_APPROVE === "true" ? "approvals: AUTO (Quasnooze can act without asking)" : "approvals: ask in chat"]);

  const paint = { ok: C.green("✔"), warn: C.gold("▲"), fail: C.red("✖"), skip: C.dim("·") };
  for (const [level, message] of rows) console.log(`  ${paint[level]} ${message}`);

  const url = lanUrl(port);
  const startHint = startCommandHint(paths, ROOT);
  console.log(`
${C.coral("━".repeat(4))} ${C.bold("Ready")}

   ${C.bold(startHint)}   ${C.dim(startHint === "npm start" ? "or: node src/index.js" : "starts the panel and chat apps")}

   panel on this machine   ${C.bold(`http://localhost:${port}`)}
   panel from your phone   ${C.bold(url)}

   ${C.dim("Read the access key from your private .env and enter it in the panel.")}
   ${C.dim("Then: Add to Home Screen, tap 🎙️, and just talk.")}
`);
  return rows;
}

/* ───────────────────────────────── main ────────────────────────────────── */

process.on("SIGINT", () => {
  console.log(`\n\n  ${C.gold("▲")} Interrupted — nothing was written.\n`);
  process.exit(0);
});

const args = process.argv.slice(2);
try {
  if (args.includes("--check") || args.includes("--doctor")) {
    if (!existsSync(ENV_PATH)) {
      // No config yet is exactly when a person runs doctor — so doctor
      // checks the environment anyway instead of bailing after one line.
      // Node tier, panel port, brain reachability and the resolved paths
      // are all knowable without a .env, and each maps to a next action.
      const hint = setupCommandHint(paths, ROOT);
      const paint = { ok: C.green("✔"), warn: C.gold("▲"), fail: C.red("✖"), skip: C.dim("·") };
      const support = nodeSupport();
      const port = Number(process.env.PORT) || 7777;
      const [portProbe, ollama] = await Promise.all([
        checkPortFree(port),
        checkOllama(process.env.OLLAMA_URL || "http://127.0.0.1:11434"),
      ]);
      const [voiceLevel, voiceMessage] = await checkVoice(process.env.WHISPER_URL);
      console.log(`\n  ${C.gold("▲")} No config yet — here is the lay of the land first.\n`);
      console.log(`  ${support.tier === "below-minimum" ? paint.fail : support.message ? paint.warn : paint.ok} node: ${process.version}${support.message ? ` — ${support.message}` : ""}`);
      console.log(`  ${portProbe.free ? paint.ok : paint.fail} panel port ${port}: ${portProbe.free ? "free" : `already in use (${portProbe.code || "busy"}) — another Quasnooze may be running`}`);
      console.log(`  ${ollama.ok ? paint.ok : paint.warn} brain (Ollama): ${ollama.ok ? `reachable, ${ollama.models.length} model(s) installed` : `not reachable yet (${ollama.error || "no answer"}) — install from https://ollama.com, then \`ollama serve\` and \`ollama pull qwen3:4b\``}`);
      console.log(`  ${voiceLevel === "warn" ? paint.warn : paint.skip} ${voiceMessage}`);
      console.log(`  ${C.dim("·")} config file (once setup runs): ${ENV_PATH}`);
      console.log(`  ${C.dim("·")} data folder: ${paths.dataDir}\n`);
      console.log(`  Run ${C.bold(hint)} to finish setup (about a minute; everything is optional except a brain).\n`);
      rl.close();
      process.exit(1);
    }
    await doctor();
    rl.close();
    process.exit(0);
  }
  if (args.includes("--local")) {
    const readyNow = await setupLocal();
    rl.close();
    process.exit(readyNow ? 0 : 1);
  }
  await setup();
  process.exit(0);
} catch (err) {
  if (err?.code === "PINCH_EOF") {
    console.log(`\n  ${C.gold("▲")} Input ended before setup finished — ${C.bold("nothing was written")}.`);
    console.log(`    Re-run ${C.bold(setupCommandHint(paths, ROOT))} when you are ready.\n`);
    // Exit 1, not 0: setup did not complete, and anything scripting around it
    // (a dotfiles installer, a CI bootstrap) must be able to tell. A human at
    // a terminal reads the message above either way.
    process.exit(1);
  }
  console.error(`\n${C.red("setup failed:")} ${err.message}\n`);
  process.exit(1);
}
