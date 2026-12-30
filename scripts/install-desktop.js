#!/usr/bin/env node
/**
 * scripts/install-desktop.js — one-command Windows install for the resident
 * assistant: dependencies, a warm stable compile of the native host, and
 * shortcuts (Desktop + Start Menu; sign-in autostart only with --autostart,
 * matching the packaged installer's unchecked-by-default startup task).
 * is native WinForms; the browser panel stays an optional control surface.
 *
 *   quasnooze install [--no-autostart] [--no-launch] [--uninstall]
 */
import { spawnSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const uninstall = args.includes("--uninstall");
const noAutostart = !args.includes("--autostart") || uninstall;
const noLaunch = args.includes("--no-launch") || uninstall;

function fail(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

if (process.platform !== "win32") {
  fail("The resident desktop assistant installs on Windows 10/11. On this machine use `quasnooze setup` + `quasnooze` for the web/chat assistant.");
}
if (Number(process.versions.node.split(".")[0]) < 22) {
  fail("Quasnooze desktop needs Node.js 22+. Install it from https://nodejs.org, then run `quasnooze install` again.");
}

const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const startupPs1 = join(root, "desktop", "startup.ps1");
const nodeExe = process.execPath;
const launcher = join(root, "scripts", "desktop.js");
const icon = join(root, "desktop", "quasnooze.ico");

function runPowershell(scriptArgs, label) {
  console.log(`• ${label}`);
  const res = spawnSync(powershell, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", startupPs1,
    "-NodePath", nodeExe,
    "-Launcher", launcher,
    "-IconPath", icon,
    ...scriptArgs,
  ], { stdio: "inherit", cwd: root });
  if (res.status !== 0) {
    fail(`${label} failed (exit ${res.status ?? "spawn error"}). Fix the error above and re-run \`quasnooze install\` — it is safe to run again.`);
  }
}

if (!existsSync(join(root, "node_modules"))) {
  console.log("• Installing dependencies (first run only)…");
  const npm = spawnSync("npm.cmd", ["install"], { stdio: "inherit", cwd: root });
  if (npm.status !== 0) {
    fail("`npm install` failed. Check your connection and run it manually, then re-run `quasnooze install`.");
  }
}

if (uninstall) {
  for (const dir of ["Desktop", "StartMenu", "Startup"]) {
    runPowershell(["-ShortcutDir", dir, "-Remove"], `Removing the ${dir} shortcut`);
  }
  console.log("\n✓ Quasnooze shortcuts removed. Your settings, .env and data are untouched.\n");
  process.exit(0);
}

// Warm the stable compile cache so the first launch is instant and any
// compile problem surfaces now, at install time, instead of on first summon.
{
  console.log("• Compiling the native host once (cached for future launches)…");
  const res = spawnSync(powershell, [
    "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass",
    "-File", join(root, "desktop", "windows.ps1"),
    "-Stable", "-CheckOnly",
  ], { stdio: "inherit", cwd: root });
  if (res.status !== 0) {
    fail("The native host did not compile on this machine (Windows 10/11 + PowerShell 5.1 + .NET Framework 4.8 are required). See the compiler output above.");
  }
}

runPowershell(["-ShortcutDir", "Desktop"], "Creating the Desktop shortcut");
runPowershell(["-ShortcutDir", "StartMenu"], "Creating the Start Menu shortcut");
if (!noAutostart) {
  runPowershell(["-ShortcutDir", "Startup"], "Starting Quasnooze at sign-in (microphone still starts muted)");
}

if (noAutostart && !uninstall) {
  console.log("• Autostart is off by default (explicit opt-in): re-run with --autostart to start Quasnooze at sign-in.");
}

if (!existsSync(join(root, ".env"))) {
  console.log("\n• No .env yet — run `quasnooze setup` once to pick your brain (e.g. Ollama) and access key.\n");
}

if (!noLaunch) {
  const child = spawn(nodeExe, [launcher], { cwd: root, detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  console.log("• Quasnooze is starting…");
}

console.log(`
✓ Installed. From now on:
  • The dim pill at the top-center of your screen is Quasnooze, silently waiting.
  • Press Ctrl+Alt+P to summon it anywhere; click the pill or the tray icon too.
  • Type a command in its box (Enter) — works with no microphone — or press Talk.
  • The web panel is optional; the assistant itself never needs a browser.

  Shortcuts: Desktop + Start Menu${noAutostart ? "" : " · starts at sign-in"}
  Remove anytime: quasnooze install --uninstall
`);
