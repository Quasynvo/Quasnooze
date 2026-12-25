#!/usr/bin/env node
/**
 * scripts/evaluate-coverage.js — Reports exact Phase 6.5 assertion & evaluation coverage.
 * Usage: npm run evaluate:coverage
 */
import { readFileSync } from "node:fs";
import { validateDataset } from "./ai-eval-assertions.js";

const DATASET = "test-fixtures/ai-eval/v1/scenarios.json";
const ds = JSON.parse(readFileSync(DATASET, "utf8"));
const report = validateDataset(ds);

console.log(JSON.stringify({
  dataset: DATASET,
  datasetVersion: ds.datasetVersion,
  ...report,
}, null, 2));

if (!report.valid) {
  console.error(`Dataset validation FAILED with ${report.errors.length} error(s).`);
  process.exitCode = 1;
}
