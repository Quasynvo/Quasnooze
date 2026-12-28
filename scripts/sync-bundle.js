#!/usr/bin/env node
/**
 * sync-bundle.js — Zero-dependency CLI wrapper for encrypted user-owned
 * cross-device sync bundles (issue #369).
 *
 * Passphrase is supplied via QUASNOOZE_SYNC_PASSPHRASE (never logged).
 *
 * Usage:
 *   node scripts/sync-bundle.js export --in <data.json> --out <bundle.json> [--device <id>]
 *   node scripts/sync-bundle.js inspect --bundle <bundle.json>
 *   node scripts/sync-bundle.js preview-merge --local <local.json> --bundle <bundle.json>
 *   node scripts/sync-bundle.js --help
 */
import { readFileSync, writeFileSync } from "node:fs";
import { exportSyncBundle, inspectSyncBundle, previewSyncMerge } from "../src/sync-bundle.js";

function parseArgs(argv) {
  const opts = { cmd: argv[0] || "", flags: {} };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.flags.help = true;
    else if (a.startsWith("--") && argv[i + 1] && !argv[i + 1].startsWith("--")) {
      opts.flags[a.slice(2)] = argv[++i];
    }
  }
  return opts;
}

function usage() {
  console.log([
    "Quasnooze Encrypted Sync Bundle CLI (#369)",
    "Set QUASNOOZE_SYNC_PASSPHRASE in the environment (never printed).",
    "",
    "Commands:",
    "  export --in <data.json> --out <bundle.json> [--device <id>]",
    "  inspect --bundle <bundle.json>",
    "  preview-merge --local <local-records.json> --bundle <bundle.json>",
  ].join("\n"));
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.cmd || opts.cmd === "--help" || opts.cmd === "-h" || opts.flags.help) {
  usage();
  process.exit(0);
}

const passphrase = process.env.QUASNOOZE_SYNC_PASSPHRASE || "";
if (!passphrase) {
  console.error("ERROR: QUASNOOZE_SYNC_PASSPHRASE environment variable is required.");
  process.exit(1);
}

if (opts.cmd === "export") {
  if (!opts.flags.in || !opts.flags.out) {
    console.error("ERROR: export requires --in <data.json> and --out <bundle.json>.");
    process.exit(1);
  }
  const data = JSON.parse(readFileSync(opts.flags.in, "utf8"));
  const bundle = exportSyncBundle({
    data,
    deviceId: opts.flags.device || "device-local",
    passphrase,
  });
  writeFileSync(opts.flags.out, bundle, "utf8");
  console.log(JSON.stringify({ ok: true, out: opts.flags.out, bytes: Buffer.byteLength(bundle, "utf8") }));
} else if (opts.cmd === "inspect") {
  if (!opts.flags.bundle) {
    console.error("ERROR: inspect requires --bundle <bundle.json>.");
    process.exit(1);
  }
  const inspected = inspectSyncBundle({
    bundleText: readFileSync(opts.flags.bundle, "utf8"),
    passphrase,
  });
  console.log(JSON.stringify({
    deviceId: inspected.deviceId,
    createdAt: inspected.createdAt,
    keys: Object.keys(inspected.data || {}),
    hasPendingApprovals: "pendingApprovals" in (inspected.data || {}),
  }, null, 2));
} else if (opts.cmd === "preview-merge") {
  if (!opts.flags.local || !opts.flags.bundle) {
    console.error("ERROR: preview-merge requires --local <local.json> and --bundle <bundle.json>.");
    process.exit(1);
  }
  const localRecords = JSON.parse(readFileSync(opts.flags.local, "utf8"));
  const inspected = inspectSyncBundle({
    bundleText: readFileSync(opts.flags.bundle, "utf8"),
    passphrase,
  });
  const incoming = Array.isArray(inspected.data?.memories) ? inspected.data.memories : [];
  const merge = previewSyncMerge(Array.isArray(localRecords) ? localRecords : [], incoming);
  console.log(JSON.stringify({ dryRun: true, ...merge }, null, 2));
} else {
  console.error(`ERROR: unknown command "${opts.cmd}". Use --help.`);
  process.exit(1);
}
