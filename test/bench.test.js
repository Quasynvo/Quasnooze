/**
 * bench.test.js — the freshness guard behind `skill-03` for the numbers
 * themselves (roadmap F10, issue #210).
 *
 * The repo's rule is that a published number must be the runner's own output,
 * not prose someone typed. This suite enforces it from both directions:
 *
 *   1. the published tables (README.md, docs/RESULTS.md) must match the
 *      committed bench baseline — edit a number without re-measuring and the
 *      build fails;
 *   2. the committed baseline must still be what the shipped evaluators
 *      produce — change behaviour without re-measuring and the build fails;
 *   3. README.md and docs/RESULTS.md must never disagree with each other on
 *      the claims both publish (timing included).
 *
 * The full test-suite counts are re-measured by `npm run bench:check` (which
 * runs `node --test` outside the suite — re-running it in here would be
 * recursion). Everything else is re-measured live below, in about a second.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  BASELINE_PATH,
  measureBench,
  parseTapSummary,
  readDocs,
  checkDocs,
  checkCrossDoc,
  diffBaseline,
  countTestFiles,
  voiceHardwareDrift,
} from "../scripts/bench.js";
import { BENCHMARK_SVG_PATHS, renderBenchmarksSvg } from "../scripts/benchmarks-svg.js";

const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));

test("every number published in README.md and docs/RESULTS.md matches the committed bench baseline", () => {
  const drift = checkDocs(readDocs(), baseline);
  assert.deepEqual(drift, [], `the prose and the measured baseline disagree:\n  ${drift.join("\n  ")}`);
});

test("the committed baseline is fresh — the shipped evaluators still measure it", async () => {
  // suite: false — the suite cannot benchmark itself; `npm run bench:check`
  // covers the suite counts by running the tests outside this process.
  const live = await measureBench({ suite: false });
  const drift = diffBaseline(baseline, live);
  assert.deepEqual(drift, [], `the baseline is stale — re-run \`npm run bench\` and update the published numbers:\n  ${drift.join("\n  ")}`);
});

test("README.md and docs/RESULTS.md cannot disagree on a shared claim", () => {
  const drift = checkCrossDoc(readDocs());
  assert.deepEqual(drift, [], `the two documents disagree:\n  ${drift.join("\n  ")}`);
});

test("bench:check drift covers the voice-hardware report (#462)", () => {
  assert.deepEqual(voiceHardwareDrift({ baseline: "current" }), []);
  assert.match(voiceHardwareDrift({ baseline: "stale" }).join("\n"), /VOICE-HARDWARE-V1\.md/);
  assert.match(voiceHardwareDrift({ baseline: "missing" }).join("\n"), /VOICE-HARDWARE-V1\.md/);
  assert.match(voiceHardwareDrift(null).join("\n"), /voice-hardware/i);
});

test("the bench baseline describes a suite that exists", () => {
  assert.equal(baseline.kind, "quasnooze-bench");
  assert.equal(baseline.schema_version, 1);
  assert.ok(baseline.suite, "the committed baseline is missing its suite section — run `npm run bench`");
  assert.equal(typeof baseline.suite.fail, "number");
  assert.equal(typeof baseline.suite.skipped, "number");
  assert.equal(baseline.suite.files, countTestFiles(), "the baseline's file count no longer matches the tree — re-run `npm run bench`");
});

test("parseTapSummary handles green, failing, truncated, and silent non-zero exits distinctly (#352)", () => {
  const green = parseTapSummary("1..3\n# tests 3\n# pass 3\n# fail 0\n# skipped 0\n", 0);
  assert.deepEqual(green, { tests: 3, pass: 3, fail: 0, skipped: 0 });

  const withSkips = parseTapSummary("1..3\n# tests 3\n# pass 2\n# fail 0\n# skipped 1\n", 0);
  assert.deepEqual(withSkips, { tests: 3, pass: 2, fail: 0, skipped: 1 });

  const red = parseTapSummary("1..3\n# tests 3\n# pass 2\n# fail 1\n# skipped 0\n", 1);
  assert.deepEqual(red, { tests: 3, pass: 2, fail: 1, skipped: 0 });

  // Truncated / non-TAP output (e.g. Node 24 spec reporter) must throw explicitly.
  assert.throws(() => parseTapSummary("ℹ tests 1589\nℹ pass 1589\nℹ fail 0\n", 0), /no "# tests" line/);
  assert.throws(() => parseTapSummary("# tests 10\n# pass 10\n", 0), /no "# fail" line/);

  // Non-zero exit with fail=0 must never be recorded as a passing summary.
  assert.throws(() => parseTapSummary("# tests 10\n# pass 10\n# fail 0\n", 1), /exited 1 with fail=0/);
});

test("benchmark SVG cards match the committed baseline — regenerate with `npm run benchmarks:svg`", () => {
  for (const [theme, path] of Object.entries(BENCHMARK_SVG_PATHS)) {
    const committed = readFileSync(path, "utf8");
    assert.equal(
      committed,
      renderBenchmarksSvg(theme, baseline),
      `assets/benchmarks-${theme}.svg is stale relative to test-fixtures/bench/v1/baseline.json — run \`npm run benchmarks:svg\``,
    );
  }
});
