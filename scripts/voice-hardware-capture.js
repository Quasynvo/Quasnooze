#!/usr/bin/env node
/**
 * voice-hardware-capture.js — launch the physical-microphone acceptance
 * capture on Windows (issue #161). The capture itself lives in
 * desktop/VoiceHardware.cs and runs through desktop/windows.ps1; this wrapper
 * only checks the platform, resolves paths, and passes the session options.
 *
 *   npm run desktop:voice-hardware -- --room quiet
 *   npm run desktop:voice-hardware -- --room kitchen-noise --wake 60
 *   npm run desktop:voice-hardware -- --room quiet --limit 8     # partial run
 *
 * Options:
 *   --room quiet|kitchen-noise   required — which room condition is being spoken
 *   --wake MINUTES               ambient wake-word false-accept monitor (default 0 = off)
 *   --limit N                    speak only the first N corpus utterances (default 0 = all)
 *   --out FILE                   results file (default test-fixtures/voice-hardware/v1/results.json)
 *
 * After a run, score it with `node scripts/evaluate-voice-hardware.js`, which
 * regenerates docs/VOICE-HARDWARE-V1.md and withholds anything under the
 * sample minimum. Nothing here opens a microphone on non-Windows platforms.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

if (process.platform !== "win32") {
  console.error("Quasnooze voice-hardware capture requires Windows. No microphone was opened.");
  process.exitCode = 1;
} else {
  const args = process.argv.slice(2);
  const valueAfter = (flag, fallback = null) => {
    const index = args.indexOf(flag);
    return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
  };
  const known = new Set(["--room", "--wake", "--limit", "--out"]);
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--") && !known.has(args[i])) throw new Error(`Unknown option ${args[i]} (expected --room, --wake, --limit or --out)`);
    if (known.has(args[i]) && !args[i + 1]) throw new Error(`${args[i]} needs a value`);
  }

  const room = valueAfter("--room");
  if (room !== "quiet" && room !== "kitchen-noise") throw new Error("--room must be quiet or kitchen-noise");
  const wake = Number(valueAfter("--wake", "0"));
  const limit = Number(valueAfter("--limit", "0"));
  if (!Number.isFinite(wake) || wake < 0) throw new Error("--wake must be a number of minutes (0 disables the ambient monitor)");
  if (!Number.isFinite(limit) || limit < 0) throw new Error("--limit must be a number of utterances (0 speaks the whole corpus)");

  const root = fileURLToPath(new URL("../", import.meta.url));
  const corpus = join(root, "test-fixtures", "speech", "v1", "corpus.json");
  const out = resolve(root, valueAfter("--out", join("test-fixtures", "voice-hardware", "v1", "results.json")));
  if (!existsSync(corpus)) throw new Error(`speech corpus not found at ${corpus}`);

  // Same minimal environment as scripts/desktop-doctor.js: the PowerShell host
  // gets system paths only — never the Node process's secrets.
  const env = {};
  for (const k of ["SystemRoot", "WINDIR", "SystemDrive", "ProgramData", "ComSpec", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) {
    if (process.env[k]) env[k] = process.env[k];
  }
  const result = spawnSync(
    join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-STA",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      fileURLToPath(new URL("../desktop/windows.ps1", import.meta.url)),
      "-VoiceHardware",
      "-Corpus",
      corpus,
      "-Out",
      out,
      "-Room",
      room,
      "-WakeMinutes",
      String(Math.round(wake)),
      "-Limit",
      String(Math.round(limit)),
      "-NodeVersion",
      process.version,
    ],
    // 90 minutes for a slow tester speaking the whole corpus, plus the wake
    // monitor's own duration — the capture is interactive, not quick.
    { env, shell: false, windowsHide: false, stdio: "inherit", timeout: wake * 60 * 1000 + 90 * 60 * 1000 },
  );
  if (result.error) console.error("Voice-hardware capture could not complete:", result.error.message);
  process.exitCode = result.status ?? 1;
}
