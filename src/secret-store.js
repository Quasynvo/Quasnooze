/**
 * secret-store.js — owner secrets in the OS credential store (#535).
 *
 * Until now the only secrets Quasnooze protected at rest were its own
 * encryption key material (src/crypto-store.js, Keychain/DPAPI/libsecret
 * with a 0600-file fallback). The OWNER's secrets — the OpenAI key, the
 * Telegram/Discord/Slack tokens, the Matrix access token — sat in plain
 * .env. This module extends the same backends to those, opt-in:
 *
 *   QUASNOOZE_SECRET_STORE=on
 *
 * Resolution order for a *stored* secret named NAME:
 *   1. process env (explicit shell/export always wins — CI, tests)
 *   2. OS credential store (Keychain / DPAPI / libsecret), service
 *      "quasnooze-secrets", account = NAME:<dataDir-hash>
 *   3. .env file (the historical default; this module never deletes or
 *      rewrites it — `quasnooze secrets migrate` copies values in, and
 *      the owner removes them from .env themselves)
 *
 * Invariants, mirroring crypto-store.js:
 *   - Secret material travels on stdin only — never argv (visible in ps).
 *   - Values are never logged, never returned by list/meta APIs, and
 *     never embedded in errors.
 *   - Fail-closed reads: a store that is enabled but unreachable falls
 *     back to .env with a stderr warning, never to an empty string that
 *     would silently break a configured channel.
 *   - `listSecretNames` returns names + presence only, so doctor/panel
 *     surfaces can say "stored in keychain" without exposing values.
 *
 * The panel key is handled separately (see resolvePanelAuth below and
 * the panel change): it moves from localStorage (persistent, readable
 * by any script on the origin) to sessionStorage (tab-scoped), matching
 * the desktop shell's existing posture.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const SECRET_STORE_SERVICE = "quasnooze-secrets";
export const SECRET_STORE_ENV = "QUASNOOZE_SECRET_STORE";

/** Owner secret names this store knows about (env names, as in .env). */
export const SECRET_NAMES = Object.freeze([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "DEEPSEEK_API_KEY",
  "TOGETHER_API_KEY",
  "XAI_API_KEY",
  "TELEGRAM_TOKEN",
  "DISCORD_BOT_TOKEN",
  "SLACK_BOT_TOKEN",
  "MATRIX_ACCESS_TOKEN",
]);

export function secretStoreEnabled(env = process.env) {
  return /^(1|on|true|yes)$/i.test(String(env[SECRET_STORE_ENV] || ""));
}

function accountFor(name, dataDir) {
  const digest = createHash("sha256").update(resolve(String(dataDir))).digest("hex").slice(0, 16);
  return `${name}:${digest}`;
}

const warned = new Set();
function warnOnce(key, message) {
  if (warned.has(key)) return;
  warned.add(key);
  process.stderr.write(`[quasnooze] warning: ${message}\n`);
}

/* ── backend transports (same shapes as crypto-store.js) ──────────────── */

function macGet(name, dataDir) {
  if (process.platform !== "darwin") return null;
  try {
    const res = spawnSync("security", ["find-generic-password", "-s", SECRET_STORE_SERVICE, "-a", accountFor(name, dataDir), "-w"], { encoding: "utf8", timeout: 5000 });
    return res.status === 0 && res.stdout ? res.stdout.replace(/\n$/, "") : null;
  } catch { return null; }
}

function macSet(name, dataDir, value) {
  if (process.platform !== "darwin") return false;
  try {
    const cmd = `add-generic-password -U -s ${SECRET_STORE_SERVICE} -a ${accountFor(name, dataDir)} -w ${value}\n`;
    const res = spawnSync("security", ["-i"], { input: cmd, encoding: "utf8", timeout: 5000 });
    return res.status === 0;
  } catch { return false; }
}

function linuxGet(name, dataDir) {
  if (process.platform !== "linux") return null;
  try {
    const res = spawnSync("secret-tool", ["lookup", "service", SECRET_STORE_SERVICE, "account", accountFor(name, dataDir)], { encoding: "utf8", timeout: 5000 });
    return res.status === 0 && res.stdout ? res.stdout.replace(/\n$/, "") : null;
  } catch { return null; }
}

function linuxSet(name, dataDir, value) {
  if (process.platform !== "linux") return false;
  try {
    const res = spawnSync("secret-tool", ["store", `--label=Quasnooze ${name}`, "service", SECRET_STORE_SERVICE, "account", accountFor(name, dataDir)], { input: value, encoding: "utf8", timeout: 5000 });
    return res.status === 0;
  } catch { return false; }
}

function winGet(name, dataDir) {
  // Windows Credential Manager via the same PowerShell helper the desktop
  // shell uses for its state key (desktop/windows.ps1). The secret itself
  // travels stdin->stdout of that helper, never argv. Owners without the
  // helper simply keep the .env posture — resolution falls through.
  if (process.platform !== "win32") return null;
  try {
    const script = join(process.cwd(), "desktop", "windows.ps1");
    const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-SecretGet", "-SecretPath", join(dataDir, ".secrets", `${name}.dpapi`)], { encoding: "utf8", timeout: 8000, windowsHide: true });
    return res.status === 0 && res.stdout ? res.stdout.replace(/\r?\n$/, "") : null;
  } catch { return null; }
}

function winSet(name, dataDir, value) {
  if (process.platform !== "win32") return false;
  try {
    const script = join(process.cwd(), "desktop", "windows.ps1");
    const res = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-SecretSet", "-SecretPath", join(dataDir, ".secrets", `${name}.dpapi`)], { input: value, encoding: "utf8", timeout: 8000, windowsHide: true });
    return res.status === 0;
  } catch { return false; }
}

/** Probe order shared with crypto-store: macOS → Linux → Windows. */
function backendGet(name, dataDir) {
  return macGet(name, dataDir) ?? linuxGet(name, dataDir) ?? winGet(name, dataDir);
}
function backendSet(name, dataDir, value) {
  if (process.platform === "darwin") return macSet(name, dataDir, value) ? "keychain" : null;
  if (process.platform === "linux") return linuxSet(name, dataDir, value) ? "libsecret" : null;
  if (process.platform === "win32") return winSet(name, dataDir, value) ? "credential-manager" : null;
  return null;
}

/**
 * Read one stored secret. Returns null when nothing is stored (callers
 * fall back to env/.env). Never throws, never returns partial values.
 */
export function getStoredSecret(name, { dataDir } = {}) {
  if (!dataDir || !SECRET_NAMES.includes(name)) return null;
  try {
    return backendGet(name, dataDir);
  } catch {
    return null;
  }
}

/**
 * Store one secret. Returns the backend name ("keychain" | "libsecret" |
 * "credential-manager") or null when no backend is available — the value
 * then stays where setup put it (.env), and callers must not claim it
 * was secured.
 */
export function setStoredSecret(name, value, { dataDir } = {}) {
  if (!dataDir || !SECRET_NAMES.includes(name)) return null;
  const clean = String(value ?? "").trim();
  if (!clean) return null;
  try {
    return backendSet(name, dataDir, clean);
  } catch {
    return null;
  }
}

/**
 * Names present in the OS store (values never exposed). Used by
 * `quasnooze secrets status` and doctor so users can SEE which posture
 * each secret is in without printing it.
 */
export function listStoredSecretNames({ dataDir, names = SECRET_NAMES } = {}) {
  if (!dataDir) return [];
  return names.filter((n) => getStoredSecret(n, { dataDir }) != null);
}

/**
 * Resolve the effective value of one secret for config:
 *   env (process) → OS store (if enabled) → .env file value (passed in).
 * When the store is enabled but a backend read fails silently we still
 * honour env/.env — fail-closed here means "never lose a configured
 * secret", and the warning tells the owner something is off.
 */
export function resolveSecret(name, { env = process.env, dataDir, fileValue = "" } = {}) {
  const fromEnv = String(env[name] || "");
  if (fromEnv) return { value: fromEnv, source: "env" };
  if (secretStoreEnabled(env) && dataDir) {
    const stored = getStoredSecret(name, { dataDir });
    if (stored) return { value: stored, source: "keystore" };
    warnOnce(`miss:${name}`, `${name} is not in the OS credential store; falling back to .env. Run \`quasnooze secrets migrate\` to move it.`);
  }
  if (fileValue) return { value: String(fileValue), source: "dotenv" };
  return { value: "", source: "none" };
}

/**
 * The panel key posture (#535): a browser origin cannot reach the OS
 * keystore, so the fix is scope + lifetime — sessionStorage (cleared
 * when the tab closes) instead of localStorage (persistent and readable
 * by any script running on the origin, forever). The server-side auth
 * and pairing flow are unchanged; only client storage moves.
 *
 * This string is the shared client snippet so every panel page uses the
 * identical rule; the static check in the test suite pins that the
 * panel no longer writes the key to localStorage.
 */
export const PANEL_KEY_STORAGE = Object.freeze({
  storage: "sessionStorage",
  legacyKey: "pinch.key",
});

/** Read a .env file's value for a name without importing config (no cycles). */
export function readDotEnvValue(envPath, name) {
  try {
    if (!existsSync(envPath)) return "";
    for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && m[1] === name) return m[2];
    }
  } catch { /* unreadable .env is treated as empty */ }
  return "";
}

export function secretStoreStatus({ env = process.env, dataDir, envPath } = {}) {
  const enabled = secretStoreEnabled(env);
  const rows = SECRET_NAMES.map((name) => {
    const inStore = dataDir ? getStoredSecret(name, { dataDir }) != null : false;
    const inFile = envPath ? Boolean(readDotEnvValue(envPath, name)) : false;
    const inEnv = Boolean(env[name]);
    return {
      name,
      inStore,
      inFile,
      inEnv,
      posture: inStore ? "keystore" : inFile ? "dotenv" : inEnv ? "env" : "unset",
    };
  });
  return { enabled, service: SECRET_STORE_SERVICE, rows };
}

/** The text `quasnooze secrets status` prints. Values are never shown. */
export function secretsStatusReport(status) {
  const lines = [
    "",
    `  Secret store: ${status.enabled ? "ON" : "off"} (${status.service})`,
    status.enabled
      ? "  Stored secrets resolve env → OS keystore → .env. Values are never printed."
      : "  Off by default. QUASNOOZE_SECRET_STORE=on moves resolution to env → OS keystore → .env;",
    "",
  ];
  if (!status.enabled) lines[lines.length - 2] = "  Off by default. QUASNOOZE_SECRET_STORE=on resolves env → OS keystore → .env.";
  for (const r of status.rows) {
    lines.push(`  ${r.name.padEnd(22)} ${r.posture}`);
  }
  lines.push("", "  Migrate: `quasnooze secrets migrate` copies .env values into the keystore (it never edits .env for you).", "");
  return lines.join("\n");
}

