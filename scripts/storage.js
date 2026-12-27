#!/usr/bin/env node
/**
 * scripts/storage.js — a read-only census of what Quasnooze keeps on this machine.
 *
 *   quasnooze storage
 *   quasnooze storage --json
 *
 * `quasnooze export` gives you a blob and `quasnooze retention-plan` describes
 * policy. Neither answers the question people actually ask before trusting a
 * local assistant: *what is in here, how big is it, what is capped, and what
 * has already been archived?* This prints exactly that, and it never writes to
 * a store — every file is opened read-only through the same reader the product
 * uses, so a corrupt store reports as corrupt instead of as empty (issue #319).
 */
import { storageStats, storeLockState, takeStoreNotices, RETENTION } from "../src/store.js";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const sub = args[0] ?? "stats";
if (!["stats", "list"].includes(sub)) {
  console.error(`unknown: storage ${sub}\n  usage: quasnooze storage [stats] [--json]`);
  process.exit(2);
}
const json = process.argv.includes("--json");
const rows = storageStats();
const notices = takeStoreNotices();

const kb = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
const when = (ms) => (ms === null || ms === undefined ? "—" : new Date(ms).toISOString().slice(0, 10));

if (json) {
  console.log(JSON.stringify({
    dataDir: rows[0]?.file ? rows[0].file.replace(/\/[^/]+$/, "") : null,
    lock: storeLockState(),
    retention: Object.fromEntries(Object.entries(RETENTION).map(([k, v]) => [k, { cap: v.cap, reason: v.reason }])),
    stores: rows,
    notices,
  }, null, 2));
  process.exit(0);
}

const total = rows.reduce((sum, r) => sum + r.bytes, 0);
const archived = rows.reduce((sum, r) => sum + r.archived, 0);

console.log("\n✦ Quasnooze storage\n");
const head = ["store", "records", "cap", "on disk", "oldest", "newest", "archived"];
const widths = [16, 8, 5, 9, 11, 11, 9];
const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join(" ").trimEnd();

console.log("  " + line(head));
console.log("  " + line(widths.map((w) => "─".repeat(w))));
for (const r of rows) {
  if (r.records === 0 && r.bytes === 0) continue;
  console.log("  " + line([
    r.readable ? r.store : `${r.store} ⚠`,
    r.records,
    r.cap ?? "—",
    kb(r.bytes),
    when(r.oldest),
    when(r.newest),
    r.archived ? `${r.archived} (${kb(r.archivedBytes)})` : "—",
  ]));
}
console.log("  " + line(widths.map((w) => "─".repeat(w))));
console.log("  " + line(["total", "", "", kb(total), "", "", archived ? String(archived) : "0"]));

const capped = rows.filter((r) => r.cap !== null);
if (capped.length) {
  console.log("\n  Caps are archives, not deletions: a record that falls off the end is written to");
  console.log("  data/archive/<store>.jsonl first, and a save fails rather than lose it.\n");
  for (const r of capped) {
    console.log(`  ${r.store}: ${r.cap} — ${RETENTION[r.store]?.reason ?? ""}`);
  }
} else {
  console.log("");
}

const corrupt = rows.filter((r) => !r.readable);
if (corrupt.length) {
  console.log("\n  ⚠ unreadable: " + corrupt.map((r) => r.store).join(", ") + " — the original bytes were kept as *.corrupt-<timestamp>\n");
}

const lock = storeLockState();
if (lock.held) {
  console.log(`\n  Writer lock: held by pid ${lock.holder.pid}${lock.holder.stale ? " (that process is gone; the next write reclaims it)" : ""} — a second writer waits, it does not overwrite.\n`);
}

if (notices.length) {
  console.log("\n  Since this process started:");
  for (const n of notices) {
    if (n.kind === "evicted") console.log(`   • ${n.store}: ${n.count} record(s) archived at the ${n.cap} cap → ${n.archive}`);
    if (n.kind === "lock-reclaimed") console.log(`   • reclaimed a lock left by pid ${n.holder ? n.holder.pid : "?"}: ${n.reason}`);
    if (n.kind === "corrupt") console.log(`   • ${n.path}: unreadable (${n.error})${n.savedAs ? `; preserved as ${n.savedAs}` : "; could not be preserved"}`);
  }
  console.log("");
}

process.exit(0);
