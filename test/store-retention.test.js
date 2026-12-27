/**
 * store-retention.test.js — the caps are archives, not deletions.
 *
 * Written for #319. The old code dropped the 101st task with no warning, no
 * archive and no way to notice, and `readJson` turned an unparseable store into
 * an empty one — so the next save wrote that emptiness to disk. These tests hold
 * the two promises that replaced it: a record that falls off the end is
 * preserved first, and a store that cannot be parsed is kept, not overwritten.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

// config.js reads the data dir at import time, so this has to happen first.
const data = mkdtempSync(join(os.tmpdir(), "quasnooze-retention-"));
process.env.PINCH_DATA = data;
process.env.QUASNOOZE_DATA = data;

const store = await import("../src/store.js");

const tasksFile = () => join(data, "tasks.json");
const remindersFile = () => join(data, "reminders.json");
const archiveFile = (name) => join(data, "archive", `${name}.jsonl`);
const archiveLines = (name) =>
  existsSync(archiveFile(name))
    ? readFileSync(archiveFile(name), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l))
    : [];

const task = (n) => ({ id: `t${n}`, title: `task ${n}`, createdAt: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString() });

test("an absent store is normal and produces no corruption notice", () => {
  store.takeStoreNotices();
  const rows = store.storageStats(); // reads every store, most of which do not exist
  assert.ok(rows.length >= 8, "the census covers the stores it declares");
  const notices = store.takeStoreNotices();
  assert.equal(
    notices.filter((n) => n.kind === "corrupt").length,
    0,
    "a store that was never written is not corruption"
  );
});

test("the 101st task is archived, not dropped", () => {
  for (let i = 1; i <= 101; i++) store.saveTask(task(i));

  const stored = JSON.parse(readFileSync(tasksFile(), "utf8"));
  assert.equal(stored.length, 100, "the live queue keeps its cap");
  assert.equal(stored[0].id, "t101", "the newest task is kept");

  const archived = archiveLines("tasks");
  assert.equal(archived.length, 1, "exactly one record left the live queue");
  assert.equal(archived[0].record.id, "t1", "the oldest task is the one archived");
  assert.ok(archived[0].archivedAt, "an archived record is dated");
});

test("the eviction is announced once, with the count and the destination", () => {
  store.takeStoreNotices(); // drain anything from the previous test
  for (let i = 102; i <= 105; i++) store.saveTask(task(i));
  const evictions = store.takeStoreNotices().filter((n) => n.kind === "evicted");
  assert.equal(evictions.length, 1, "one notice for the batch, not one per record");
  assert.equal(evictions[0].store, "tasks");
  assert.equal(evictions[0].cap, 100);
  assert.ok(evictions[0].count >= 1);
  assert.match(evictions[0].archive, /archive[\\/]tasks\.jsonl$/);
});

test("an archive that cannot be written refuses the save and keeps every record", () => {
  // Keep the existing archive, then replace the directory with a file of the
  // same name so the append cannot succeed.
  const archiveDir = join(data, "archive");
  const spareDir = mkdtempSync(join(os.tmpdir(), "quasnooze-archive-spare-"));
  const kept = join(spareDir, "tasks.jsonl");
  writeFileSync(kept, readFileSync(archiveFile("tasks")));
  const before = JSON.parse(readFileSync(tasksFile(), "utf8"));

  rmSync(archiveDir, { recursive: true, force: true });
  writeFileSync(archiveDir, "not a directory");

  assert.throws(
    () => store.saveTask(task(200)),
    /EEXIST|ENOTDIR|not a directory|EEXIST/i,
    "the save fails rather than silently dropping records"
  );

  const after = JSON.parse(readFileSync(tasksFile(), "utf8"));
  assert.deepEqual(after, before, "the store is unchanged when the archive failed");

  rmSync(archiveDir, { force: true });
  mkdirSync(archiveDir, { recursive: true });
  writeFileSync(archiveFile("tasks"), readFileSync(kept));
});

test("a corrupt store is preserved and reported, never read back as empty-and-overwritten", () => {
  const spare = mkdtempSync(join(os.tmpdir(), "quasnooze-corrupt-"));
  writeFileSync(tasksFile(), '{"this is": not json');
  store.takeStoreNotices();

  assert.deepEqual(store.loadTasks(), [], "callers still get a usable fallback");

  const notices = store.takeStoreNotices();
  const corrupt = notices.find((n) => n.kind === "corrupt");
  assert.ok(corrupt, "the corruption is reported, not swallowed");
  assert.equal(corrupt.preserved, true);
  assert.match(corrupt.savedAs, /tasks\.json\.corrupt-/);

  // The original is untouched and a dated copy sits beside it: nothing was
  // renamed out from under a store that might refuse to be overwritten.
  assert.equal(readFileSync(tasksFile(), "utf8"), '{"this is": not json');
  assert.ok(existsSync(corrupt.savedAs));
  assert.equal(readFileSync(corrupt.savedAs, "utf8"), '{"this is": not json');

  // Leave a valid store behind for the census below, as a user would after
  // repairing it.
  writeFileSync(tasksFile(), JSON.stringify([task(1), task(2)]));
  assert.ok(spare);
});

test("reminders past the cap are archived too, and the newest survive", () => {
  for (let i = 1; i <= 502; i++) {
    store.addReminder({ id: `r${i}`, text: `reminder ${i}`, at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() });
  }
  const stored = JSON.parse(readFileSync(remindersFile(), "utf8"));
  assert.equal(stored.length, 500);
  assert.equal(stored.at(-1).id, "r502", "the newest reminder is kept");
  const archived = archiveLines("reminders");
  assert.ok(archived.length >= 2, "the overflow is archived");
  assert.equal(archived[0].record.id, "r1", "the oldest reminder is the one archived");
});

test("storage stats reports records, caps, bytes and the archive", () => {
  const rows = store.storageStats();
  const tasks = rows.find((r) => r.store === "tasks");
  const reminders = rows.find((r) => r.store === "reminders");

  assert.ok(tasks, "tasks appears in the census");
  assert.equal(tasks.cap, 100);
  assert.equal(typeof tasks.bytes, "number");
  assert.ok(tasks.archived >= 1, "the archive is counted, not hidden");
  assert.equal(tasks.readable, true, "a readable store is not reported as corrupt");

  assert.equal(reminders.cap, 500);
  assert.equal(reminders.records, 500);
  assert.ok(reminders.oldest !== null && reminders.newest !== null, "the census dates the store");

  const sessions = rows.find((r) => r.store === "sessions");
  assert.ok(sessions, "conversation history is counted as its own row");
  assert.equal(sessions.cap, null);
});

test("every capped store declares a cap and a reason a user could read", () => {
  for (const [name, policy] of Object.entries(store.RETENTION)) {
    assert.equal(typeof policy.cap, "number", `${name} has a numeric cap`);
    assert.ok(policy.cap > 0, `${name} cap is positive`);
    assert.ok(policy.reason && policy.reason.length > 20, `${name} explains itself`);
    assert.ok(store.STORAGE_STORES[name], `${name} is in the census`);
  }
});
