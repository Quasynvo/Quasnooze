#!/usr/bin/env node
/**
 * capabilities.js — Print Quasnooze's honest local capability inventory.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { capabilitySummary, listCapabilities } from "../src/capabilities.js";

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scripts/capabilities.js [--json] [--help]\nPrints implemented local modules and honest readiness status (never claims hardware validation).");
    process.exit(0);
  }
  const summary = capabilitySummary();
  const items = listCapabilities();
  if (args.includes("--json")) {
    console.log(JSON.stringify({ summary, capabilities: items }, null, 2));
    return;
  }
  console.log(`Quasnooze capabilities — maturity=${summary.maturity}, productionReady=${summary.productionReady}, total=${summary.total}`);
  console.log(`hardwareValidated=${summary.hardwareValidatedCount}/${summary.total}, defaultCloudEgress=${summary.defaultCloudEgressCount}`);
  for (const c of items) {
    console.log(`- [${c.status}] ${c.id} (${c.issue}) -> ${c.module}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
