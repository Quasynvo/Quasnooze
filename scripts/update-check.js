#!/usr/bin/env node
/**
 * update-check.js — "quasnooze update": is a newer Quasnooze published?
 *
 * Deliberately manual. Nothing here runs at boot unless the user has
 * opted in to the weekly notice (see src/update-notice.js), and nothing
 * here installs anything.
 *
 *   node scripts/update-check.js            human report
 *   node scripts/update-check.js --json     machine-readable verdict
 *   node scripts/update-check.js --notice on|off|status
 *                                           manage the opt-in boot notice
 *
 * Exit codes: 0 = check completed (either verdict) / notice flag handled,
 * 1 = could not check (offline, registry error, malformed response).
 */
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveStatePaths } from "../src/state-paths.js";
import {
  checkForUpdate, compareVersions, upgradeCommandFor, installedVersion, REGISTRY_LATEST_URL,
} from "../src/update-check.js";
import {
  loadNoticeState, saveNoticeState, setConsent, snoozeVersion,
} from "../src/update-notice.js";

export { checkForUpdate, compareVersions, upgradeCommandFor, installedVersion, REGISTRY_LATEST_URL };

const DATA_DIR = resolveStatePaths({ root: join(dirname(fileURLToPath(import.meta.url)), "..") }).dataDir;

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("update-check.js");
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const noticeAt = args.indexOf("--notice");
  if (noticeAt >= 0) {
    const mode = args[noticeAt + 1];
    const state = loadNoticeState(DATA_DIR);
    if (mode === "on" || mode === "off") {
      saveNoticeState(DATA_DIR, setConsent(state, mode === "on"));
      console.log(mode === "on"
        ? "\n  ✓ Update notices on: Quasnooze will check npm at most once a week at boot and show one line when a newer version exists. `quasnooze update --notice off` turns it off.\n"
        : "\n  ✓ Update notices off. `quasnooze update` still works manually whenever you run it.\n");
      process.exit(0);
    }
    if (mode === "snooze") {
      const latest = installedVersion();
      saveNoticeState(DATA_DIR, snoozeVersion(state, latest));
      console.log(`\n  ✓ Snoozed update notices about the installed version (${latest}).\n`);
      process.exit(0);
    }
    console.log(`\n  Update notices: ${state.consent === true ? "on" : state.consent === false ? "off (declined)" : "off (never asked — manual only)"}`
      + `${state.lastCheckAt ? ` · last checked ${state.lastCheckAt}` : ""}`
      + `${state.snoozedVersion ? ` · snoozed for ${state.snoozedVersion}` : ""}\n`);
    process.exit(0);
  }
  const result = await checkForUpdate();
  if (args.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.status === "update-available") {
    console.log(`\n  ✦ Update available: ${result.installed} → ${result.latest}\n    Upgrade with: ${result.upgradeCommand}\n`);
  } else if (result.status === "up-to-date") {
    console.log(`\n  ✓ Quasnooze ${result.installed} is up to date (latest published: ${result.latest}).\n`);
  } else {
    console.log(`\n  ▲ Could not check for updates (${result.reason}).\n    Installed: ${result.installed ?? "unknown"} · manual path: ${result.upgradeCommand}\n`);
  }
  process.exit(result.status === "up-to-date" || result.status === "update-available" ? 0 : 1);
}
