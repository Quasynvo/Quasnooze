#!/usr/bin/env node
/**
 * scripts/demo.js — boot Quasnooze with the mock brain.
 *
 * No model, no keys, no network: proves the panel, the tool loop and the
 * permission flow all work on any machine in ~2 seconds.
 *   npm run demo   →  http://localhost:7777
 */
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_PORT = process.env.PINCH_PORT || "7777";
process.env.QUASNOOZE_KEY = "";
process.env.PINCH_KEY = ""; // demo only — never leave the panel open on a real LAN
process.env.PINCH_WORKSPACE = process.env.PINCH_WORKSPACE || process.cwd();

console.log(`
  ┌─ CANNED DEMO ───────────────────────────────────────────────┐
  │ The brain is a script, not a model — replies are pre-written │
  │ so you can check the panel and permission flow anywhere.     │
  │ For a first real local answer:  npm run first-answer         │
  └──────────────────────────────────────────────────────────────┘
`);

await import("../src/index.js");
