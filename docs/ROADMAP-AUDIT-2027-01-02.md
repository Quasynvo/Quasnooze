# Roadmap audit — 2027-01-02

Audit of `.github/roadmap.json` (108 items) against the code and the issue
tracker on `main`. The manifest validated (`scripts/validate-roadmap.js`
passed), but validation only checks shape — it cannot tell that an item
marked `backlog` is already implemented, or that a `ready` item shipped
months ago. This note records what was wrong and what changed.

## Method

1. Ran the project's own reconciler against the full tracker
   (`node scripts/reconcile-roadmap.js --issues-json …`): a closed non-PR
   issue carrying `<!-- roadmap:<id> -->` is the project's definition of
   "shipped".
2. For every candidate flip with no closed marker issue, required code plus
   a dedicated test file in `main`, and ran that test before flipping.
3. Recomputed dependency violations, eligible-now items, and missing
   `files`/`verify` references after every change.

XERJ was attempted as a reference source (`xerj ask --help`); the hub is
unreachable from the audit sandbox (egress to `xerj.org` is blocked), so no
hub passages are cited. Every correction below rests on in-repo evidence:
the reconciler, the code, and passing tests.

## Counts

|                | Before | After |
| -------------- | -----: | ----: |
| shipped        |     33 |    67 |
| ready          |      5 |     0 |
| backlog        |     70 |    41 |
| validator warnings | 28 |     0 |

`meta.latest_release` was `""`, which made the queue bot refuse to close
anything it filed. It is now `v1.1.1` (the latest GitHub release, matching
`package.json`).

## What was wrong

### 1. Thirty-one shipped items still said `backlog` or `ready`

The five `ready` items (`laptop-01`…`laptop-05`) and 26 others had closed
tracker issues and passing tests but stale statuses. The queue's
closed-evidence rule kept dependents unblocked, but the manifest — the
human-readable source of truth — said the work was still open, and the
dashboard understated progress by 31 items. Reconciled via
`scripts/reconcile-roadmap.js` (also backfilled `issue`/`shipped_at` for
already-shipped items with markers and corrected `agentic-05-skills`'
date to its issue's close date, 2026-12-02).

Additionally, five items were implemented and merged while their issues
stayed open — `agentic-04-tdd` (#237), `agentic-06-worker` (#245),
`agentic-09-debug` (#247), `harness-15-visualizer` (#199, merged in
PR #606), `harness-03-skill-evals` (#255). Their dedicated tests pass
(`tdd-engine`, `agent-worker`, `agent-debug`, `voice-visualizer`,
`skills-loader` fixture coverage); the issues were closed as completed
with evidence comments and the items flipped to shipped.

### 2. Three shipped items had no marker issue, so the reconciler could never see them

Flipped on code + dedicated-test evidence, with outcome notes appended to
their bodies:

- `skill-01-conversation-skill-compiler` → `src/skills/compiler.js`,
  `src/skills/replay.js`, `src/agent/compile-offer.js`; tests
  `test/skill-compiler.test.js`, `test/skill-compile-offer.test.js`
  (shipped as unbeatable-f07, #207).
- `skill-03-drift-repair` → `src/skills/drift.js`; test
  `test/skill-drift.test.js` (unbeatable-f08, #208). This also resolves
  the one shipped-before-dependency violation in the file
  (`skill-02-verified-execution` depended on unshipped `skill-01`).
- `pinch-017-validated-restore` → `src/backup.js`
  (`previewRestore`/`restoreBackup` with every acceptance property);
  test `test/backup-restore.test.js` (unbeatable-f11, #211). `files` and
  `verify` corrected to the module that actually shipped.

### 3. One closed issue was a phantom — reopened

`harness-07-mcp-scope` (#156) was closed 2026-11-23 with no implementation:
planned `src/mcp/router.js` / `test/mcp-router.test.js` do not exist and
`src/mcp.js` has no task-scoped view. Following the reconciler blindly
would have marked unbuilt work shipped. The issue was reopened with the
evidence and the item stays `backlog`.

### 4. Date gates smuggled into bodies

The field `not_before` is refused by the validator, but 28 bodies
(`agentic-*`, `harness-*`) still carried "Week N; not before <date> UTC"
under a "Dependencies and release window" heading — a schedule the queue
does not read, which the manifest's own notes call worse than no
schedule. Removed from bodies and from the mirrored
`docs/FOUR-REPOSITORY-AGENT-AUDIT.md`; ordering remains `depends_on` only.

### 5. Wrong file/verify references on shipped items

- `laptop-06-screen-grounding`: verify pointed at nonexistent
  `test/scan.test.js`; the feature lives in `src/tools.js` (`find_on_screen`)
  + `desktop/Companion.cs` (UI Automation) with `test/screen-grounding.test.js`.
- `harness-03-skill-evals`: planned `src/skills/evaluate.js` never existed;
  the fixture runner shipped as `src/skills/fixtures.js`, covered by
  `test/skills-loader.test.js`.
- `agentic-04-tdd`: planned path `src/eval/tdd.js`; shipped as
  `src/agent/tdd-engine.js`.
- `pinch-015-…` / `pinch-026-…`: added the modules that now exist
  (`src/tool-router.js`, `src/retrieval.js`) to `files`.

### 6. Missing contributor labels

All 28 `agentic-*`/`harness-*` items lacked `good first issue` /
`help wanted`, producing 28 validator warnings. They now carry
`help wanted` (never `good first issue` — all 28 are `hard`).

### 7. Stale frontier baselines

`mind-02`, `mind-03`, `mind-04`, `mind-06` and `lead-02` claimed
"not implemented" for work that partially exists (`budget.fit`,
`model-routing.js` #452, `prompt-cache.js` stable prefix, parallel
read batches in `src/agent.js`, `laptop-06`'s accessibility tree).
Baselines rewritten as factual `partial — …` statements naming the
remaining gap (measurements, caps, benches). Their acceptance targets are
unchanged and still unmet, so they stay `backlog`.

## Deliberately not flipped

Checked and left `backlog`, because the acceptance criteria are not met
in code today:

- `pinch-015` (tool routing exists in `src/tool-router.js`, but the
  baseline-vs-holdout evaluation it specifies was not found), `pinch-016`,
  `pinch-018` — maintainer-gated (`auto_file: false`).
- `pinch-026` — hybrid retrieval (`src/retrieval.js`) exists, but
  `docs/RETRIEVAL-EVALUATION.md` evaluates BM25 only; the adoption gate
  it promises is not recorded.
- `pinch-027` — no abstain/unsupported-claim check in `src/citations.js`.
- `pinch-030` — prompt cache still not wired into `src/brain.js`.
- `pinch-031` — no `/api/killswitch` route or `freeze`/`thaw` CLI.
- `pinch-033` — `filterHits` exists in `src/control/acl.js` but
  `searchDocuments` does not call it.
- `agentic-07/08/10/11/12`, `harness-04/06/08/16` — planned modules/tests
  (`review.js`, `finish.js`, `resume.js`, `panel.js`, …) do not exist.
- `duplex-02`, `ear-03`, `ear-04`, `mind-05`, `mind-07`, `lead-01/04/06/07/08`
  — no implementing code found.

## Verify before the bot files these

Now eligible (dependencies shipped, ungated), but partly implemented under
other shapes — a maintainer should confirm scope before the queue files
duplicates: `lead-05-teach-and-correct-skills` (teaching sessions exist in
`src/workflows.js`), `lead-09-portable-skill-format` (signing in
`src/skills/sign.js`, but no `scripts/skill.js verify`), and the
`mind-02/03/04/06` measurement remainders noted above.

Also note: tracker markers `unbeatable-f01…f11` exist on GitHub issues but
have no roadmap items; f07/f08/f11 are the `skill-01`/`skill-03`/`pinch-017`
flips above. Decide whether the F-series belongs in this manifest or stays
a growth-doc queue — `unbeatable-f10-quasnooze-bench` (#210) and the open
f01/f03–f06 issues are currently invisible to the roadmap dashboard.

## Test that pinned the old state

`test/four-repository-roadmap.test.js` isolated `harness-02-config-scan`
as its backlog fixture; with that item correctly shipped, `selectQueue`
rightly never picks it. The test now isolates `harness-06-compression-eval`
(still backlog, single prerequisite) — same gate coverage, no longer
dependent on a task never shipping.

## Re-running this audit

```bash
gh api --paginate "repos/RANJITHROSAN17/Quasnooze/issues?state=all&per_page=100" # -> history JSON
node scripts/reconcile-roadmap.js --issues-json <history> --check
node scripts/validate-roadmap.js
node --test test/roadmap.test.js test/frontier-roadmap.test.js \
  test/four-repository-roadmap.test.js test/voice-control-roadmap.test.js \
  test/roadmap-reconcile.test.js
```
