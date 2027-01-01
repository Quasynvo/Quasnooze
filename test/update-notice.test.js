/**
 * Issue #541: the update notice is opt-in (default-off), consent-first,
 * throttled to an interval, and never nags twice about the same version.
 * The load-bearing property is the first one: with consent null/false the
 * registry is never consulted — asserted by counting stub calls.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadNoticeState, saveNoticeState, shouldCheckNow, setConsent, snoozeVersion,
  formatUpdateNotice, maybeUpdateNotice, UPDATE_NOTICE_INTERVAL_MS,
} from "../src/update-notice.js";

const NOW = Date.parse("2026-12-31T00:00:00Z");

test("default state is never-asked, which behaves exactly like off", () => {
  assert.deepEqual(loadNoticeState("/nonexistent-dir-xyz"), { consent: null, lastCheckAt: null, snoozedVersion: null });
  assert.equal(shouldCheckNow({ consent: null }, NOW), false);
  assert.equal(shouldCheckNow({ consent: false, lastCheckAt: null }, NOW), false);
  assert.equal(shouldCheckNow(null, NOW), false);
});

test("the weekly cadence gates re-checks, and a corrupt timestamp re-checks", () => {
  assert.equal(shouldCheckNow({ consent: true, lastCheckAt: null }, NOW), true);
  const recent = new Date(NOW - 1000).toISOString();
  assert.equal(shouldCheckNow({ consent: true, lastCheckAt: recent }, NOW), false);
  const stale = new Date(NOW - UPDATE_NOTICE_INTERVAL_MS - 1).toISOString();
  assert.equal(shouldCheckNow({ consent: true, lastCheckAt: stale }, NOW), true);
  assert.equal(shouldCheckNow({ consent: true, lastCheckAt: "not-a-date" }, NOW), true);
});

test("turning consent off forgets the snooze; state round-trips through disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-notice-"));
  try {
    let state = { consent: true, lastCheckAt: new Date(NOW).toISOString(), snoozedVersion: "1.2.0" };
    state = setConsent(state, false);
    assert.deepEqual(state.consent, false);
    assert.equal(state.snoozedVersion, null);
    saveNoticeState(dir, snoozeVersion(setConsent(state, true), "1.3.0"));
    assert.deepEqual(loadNoticeState(dir), {
      consent: true,
      lastCheckAt: state.lastCheckAt,
      snoozedVersion: "1.3.0",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a snoozed version is never shown again; other verdicts stay silent", () => {
  const result = { status: "update-available", installed: "1.0.0", latest: "1.1.0", upgradeCommand: "npm i -g x" };
  assert.match(formatUpdateNotice(result, { snoozedVersion: null }), /1\.0\.0 → 1\.1\.0/);
  assert.equal(formatUpdateNotice(result, { snoozedVersion: "1.1.0" }), null);
  assert.equal(formatUpdateNotice({ ...result, status: "up-to-date" }, { snoozedVersion: null }), null);
  assert.equal(formatUpdateNotice(null, {}), null);
});

test("maybeUpdateNotice never calls the registry without consent, and snoozes what it shows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-notice-boot-"));
  try {
    let calls = 0;
    const stub = async () => {
      calls += 1;
      return { status: "update-available", installed: "1.0.0", latest: "1.1.0", upgradeCommand: "npm i -g x" };
    };
    // Never asked → no call, no state file written.
    assert.equal(await maybeUpdateNotice({ dataDir: dir, checkForUpdate: stub, now: NOW }), null);
    assert.equal(calls, 0);

    saveNoticeState(dir, { consent: true, lastCheckAt: null, snoozedVersion: null });
    const hit = await maybeUpdateNotice({ dataDir: dir, checkForUpdate: stub, now: NOW });
    assert.equal(calls, 1);
    assert.match(hit.line, /1\.1\.0/);
    assert.equal(hit.latest, "1.1.0");
    const after = loadNoticeState(dir);
    assert.equal(after.snoozedVersion, "1.1.0", "shown once, then snoozed for that version");
    assert.equal(after.lastCheckAt, new Date(NOW).toISOString());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
