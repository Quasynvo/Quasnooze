/**
 * update-notice.js — opt-in (default-off) new-version notice (#541).
 *
 * Consent-first, coucou-style: the registry is consulted only after the
 * user explicitly opts in (`quasnooze update --notice on`), at most once
 * per interval, and a dismissed version is never nagged about again.
 * Declining — or never asking — keeps Quasnooze strictly manual:
 * `quasnooze update` remains the only registry call.
 *
 * State is one small JSON file in the data dir:
 *   { consent: true|false|null, lastCheckAt: ISO|null, snoozedVersion: string|null }
 * `null` consent means "never asked" and behaves exactly like off.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export const UPDATE_NOTICE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const STATE_FILE = "update-notice.json";

export function noticeStatePath(dataDir) {
  return join(dataDir, STATE_FILE);
}

export function loadNoticeState(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(noticeStatePath(dataDir), "utf8"));
    return {
      consent: raw.consent === true ? true : raw.consent === false ? false : null,
      lastCheckAt: typeof raw.lastCheckAt === "string" ? raw.lastCheckAt : null,
      snoozedVersion: typeof raw.snoozedVersion === "string" ? raw.snoozedVersion : null,
    };
  } catch {
    return { consent: null, lastCheckAt: null, snoozedVersion: null };
  }
}

export function saveNoticeState(dataDir, state) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(noticeStatePath(dataDir), JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  return state;
}

/**
 * Should boot consult the registry now? Pure function of state + clock so
 * the cadence/consent rules are testable without timers or network.
 */
export function shouldCheckNow(state, now = Date.now(), intervalMs = UPDATE_NOTICE_INTERVAL_MS) {
  if (!state || state.consent !== true) return false;
  if (!state.lastCheckAt) return true;
  const last = Date.parse(state.lastCheckAt);
  if (!Number.isFinite(last)) return true;
  return now - last >= intervalMs;
}

export function recordCheck(state, now = Date.now()) {
  return { ...state, lastCheckAt: new Date(now).toISOString() };
}

export function snoozeVersion(state, version) {
  return { ...state, snoozedVersion: version };
}

export function setConsent(state, consent) {
  // Turning consent off forgets the snooze too: re-opting-in later should
  // get one fresh notice, not inherit yesterday's dismissal.
  return consent === true
    ? { ...state, consent: true }
    : { consent: false, lastCheckAt: state?.lastCheckAt ?? null, snoozedVersion: null };
}

/** The one-line boot notice, or null when this verdict must stay silent. */
export function formatUpdateNotice(result, state) {
  if (!result || result.status !== "update-available") return null;
  if (state?.snoozedVersion && state.snoozedVersion === result.latest) return null;
  return `Update available: ${result.installed} → ${result.latest}. Upgrade with: ${result.upgradeCommand}  (quasnooze update --notice off to turn these off)`;
}

/**
 * The boot-time check, fire-and-forget friendly: resolves to the notice
 * line or null, never throws, and records the attempt time either way so a
 * dead registry can't make every boot pay the timeout.
 */
export async function maybeUpdateNotice({ dataDir, checkForUpdate, now = Date.now() }) {
  const state = loadNoticeState(dataDir);
  if (!shouldCheckNow(state, now)) return null;
  const checked = recordCheck(state, now);
  saveNoticeState(dataDir, checked);
  let result;
  try {
    result = await checkForUpdate();
  } catch {
    return null;
  }
  const line = formatUpdateNotice(result, checked);
  // Showing the notice snoozes that version: boot has no dismiss button, so
  // "shown once per version" is the anti-nag guarantee (issue #541).
  if (line) saveNoticeState(dataDir, snoozeVersion(checked, result.latest));
  return line ? { line, latest: result.latest } : null;
}
