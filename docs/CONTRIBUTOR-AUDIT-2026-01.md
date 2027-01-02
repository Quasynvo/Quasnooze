# Contributor queue audit — 2026-01-01

This report records what was verified, what changed in the tracker, and what is
still open. It is intentionally separate from the code/documentation pull
request: issue and label changes are not code, and they should be reviewable on
their own.

Base commit: `a58f64d` (the merge of #565 onto `main`). Node `22.22.3`.
No dependency install was required for any verification below.

## 1. What was found

All 17 open `good first issue` items were re-files of an earlier closed issue
with the same title and, for 16 of 17 pairs, a byte-identical body (SHA-256).
The exception is `#454` ↔ `#403`, whose bodies differ even though the scope is
the same.

The closes and re-files were performed by **RANJITHROSAN17**, a repository owner
listed in `.github/CODEOWNERS`, on **2026-12-29 between 18:13:22 and
18:15:21Z**. Replacements were created in the same two-minute window. Every
closed twin carries the same one-line comment:

> Recreated as #NNN with identical scope, to refresh its position for
> contributors. Closing this original.

This report does not infer who was at the keyboard, and it does not treat the
account as a person. It records the observable actions.

The close reason `completed` is not supported by the tree for most twins. Two
examples matter:

- `#410` documented that its negation fix was **not** actually implemented at
  the time (it was fixed later by PR #411) and left physical-microphone
  validation open.
- `#403` documented that installer fixes landed in #419 but left signing,
  clean-machine acceptance, minimum hardware and physical microphone open.

The roadmap bot could not have produced this cycle: it searches `--state all`
for its `<!-- roadmap:ID -->` marker and refuses to re-file a closed marker.

## 2. Duplicate map

| Open (re-file) | Closed original | Body SHA-256 identical? | Current verdict |
|---:|---:|---|---|
| #442 | #440 | yes | Real gap; medium; active |
| #443 | #437 | yes | Partial; medium; active |
| #445 | #434 (earlier #424) | yes | Real gap; medium; active |
| #446 | #425 | yes | Map shipped; remaining work split to #569 |
| #447 | #423 | yes | Real gap; medium; active |
| #448 | #422 | yes | Real gap; medium; active |
| #449 | #410 | yes | Hardware-only; medium; active |
| #450 | #408 | yes | Real gap; large; active |
| #451 | #407 | yes | Real gap; large; active |
| #453 | #404 | yes | Partial; medium; active |
| #454 | #403 | **no** | Assets shipped; acceptance outstanding |
| #457 | #365 | yes | Mostly implemented; maintainer decision |
| #458 | #354 | yes | **Complete** |
| #459 | #350 | yes | **Complete** |
| #460 | #346 | yes | Protocol only; research task |
| #461 | #342 | yes | **Complete** |
| #462 | #340 | yes | Hardware-only; medium; active |

## 3. Verdict table

| Issue | Verdict | Evidence on `a58f64d` |
|---:|---|---|
| #458 | **Closed completed** | `printHelp()` handles `--help`/`-h` in `scripts/evaluate-voice-hardware.js`; `test/voice-hardware.test.js` ~424–443 runs both flags in subprocesses. |
| #461 | **Closed completed** | `public/verify.html`, `site/verify/index.html`, `public/verify-core.js` (F01–F20, C01–C04); replay asserted in `scripts/check-desktop-e2e.cjs` ~1075–1120. |
| #459 | **Closed completed** | `docs/TRUST-ASSURANCE.md` has the control map, residency/lifecycle matrix, injection/spoken-consent boundary, DPA outline and dated quarterly checklist; all four acceptance criteria are met. |
| #446 | **Closed not planned** | `docs/SEO-CONTENT-MAP.md` shipped; measurement plan and title/H1 wording were missing, so the remainder is #569 rather than a false `completed`. |
| #442 | Open, medium | `RibbonLogic.AccentFor` only; no `SystemInformation.HighContrast` or `UserPreferenceChanged`. |
| #448 | Open, medium | `ApplyBounds` always centres on the cursor monitor; no persistence/reset/clamp tests. |
| #445 | Open, medium | Palette is static navigation + theme/motion + `/api/sessions`; no apps/files/settings/skills/workflows/recent actions. |
| #447 | Open, medium | Speaking animation is sine/cosine; no `tts-output` contract. |
| #450 | Open, large | No proactive/quiet-hours code; only the scheduler and `tpl-daily-briefing`. |
| #451 | Open, large | Only reduced-motion exists; no `forced-colors`/`prefers-contrast` in `public/`. |
| #443 | Open, medium | Engine/API/UI happy path exists; missing discard, “not capturable” list, redaction test, announced recording indicator. |
| #453 | Open, medium | Provenance not shown in drawer; retention/expiry/categories unresolved. Split display half to #573. |
| #449 | Open, hardware | `src/voice/disambiguate.js` implemented and unit-tested; physical Windows microphone runs remain. |
| #462 | Open, hardware | `test/voice-hardware.test.js` asserts docs read “withheld — not yet run on hardware”. |
| #454 | Open, acceptance | Installer/portable/checksums/manifest shipped; signing, clean-machine, minimum hardware and physical mic remain. |
| #457 | Open, decision | Hardware profile and adaptive budget exist; `effectiveNumCtx` stays 8192 unless `PINCH_NUM_CTX`; the issue’s 4096 criterion conflicts with the tool-schema floor. |
| #460 | Open, research | `docs/REBRANDING.md` records “Evaluation protocol defined; volunteer study NOT yet run”. |

Net: **4 closed** (#458, #461, #459 completed; #446 not planned with a focused
successor), **6 genuine open feature gaps**, **2 hardware-only**, **2 partial**,
**1 release acceptance**, **1 maintainer decision**, **1 research task**.

The six closed originals `#440`, `#422`, `#410`, `#340`, `#403` and `#346` each
received a record-correction comment. They were **not reopened**, so there is no
second open copy of the same work.

## 4. New starter issues

Ten focused tasks were created. Each body contains: user impact, current vs
expected behaviour, files/functions, required knowledge, effort, setup, hints,
one exact focused test command, an acceptance checklist, exclusions, claiming
instructions, and an explicit environment table (OS / model / key / mic).

| Issue | Title | Labels |
|---:|---|---|
| #566 | `docs(voice): add a no-model command table with Tamil and Hindi examples` | good first issue, difficulty/easy, help wanted, documentation, area/docs, area/voice |
| #567 | `docs: add a keyboard shortcut reference and coverage test` | good first issue, difficulty/easy, help wanted, documentation, area/docs, frontend |
| #568 | `docs(providers): add an Ollama troubleshooting table` | good first issue, difficulty/easy, help wanted, documentation, area/docs, area/cli |
| #569 | `docs(seo): add a measurement plan and page title/H1 guidance` | good first issue, difficulty/easy, help wanted, documentation, area/docs |
| #570 | `docs(release): add a download verification guide` | good first issue, difficulty/easy, help wanted, documentation, area/docs, area/cli |
| #571 | `feat(workflows): give the studio controls accessible names and announce teaching status` | good first issue, difficulty/easy, help wanted, accessibility, frontend, testing |
| #572 | `test(workflows): cover teaching-mode refusals and discard` | good first issue, difficulty/easy, help wanted, testing, area/security |
| #573 | `feat(memory): show provenance and saved date in the memory drawer` | good first issue, difficulty/easy, help wanted, frontend, area/memory |
| #574 | `test(memory): cover malformed owner-memory requests` | good first issue, difficulty/easy, help wanted, testing, area/memory, area/security |
| #575 | `docs(workflows): document what teaching mode does and does not capture` | good first issue, difficulty/easy, help wanted, documentation, area/docs |

No new label taxonomy was created. The issues reuse `good first issue`,
`help wanted`, `difficulty/easy`, `documentation`, `testing`, `frontend`,
`accessibility`, `area/docs`, `area/voice`, `area/cli`, `area/memory` and
`area/security`.

## 5. Label changes

`good first issue` was removed from:

- hardware/owner-only: #449, #454, #462;
- large or design-heavy work: #442, #443, #445, #447, #448, #450, #451, #453,
  #457;
- research/protocol work: #460.

`up-for-grabs` was removed from #442, #448, #449, #454, #457, #460 and #462,
because those are not medium guided tasks a newcomer can pick up without
hardware, a maintainer decision or an owner decision.

`difficulty/easy` was removed from #442, #448 and #449; `difficulty/medium` was
added to #442, #448 and #449. `frontend` was added to #442.

No labels were deleted, renamed, or duplicated. `help wanted` was left on every
issue where community help is genuinely welcome; it is not a size claim.

## 6. Verification performed

From a clean clone at `a58f64d`, with **no** `npm install`:

| Command | Result |
|---|---|
| `node --test test/docs.test.js` | 7/7 pass |
| `node --test test/fast-path.test.js test/indic-fast-path.test.js` | 14/14 pass |
| `node --test test/workflows.test.js` | 7/7 pass |
| `node --test test/desktop-http.test.js` | 6/6 pass |
| `node --test test/phase2-product.test.js` | 7/7 pass |
| `node --test test/palette-sessions.test.js` | 3/3 pass |
| `node --test test/providers.test.js test/desktop-ui.test.js` | 21/21 pass |

`npm ci` is not a valid command in this repository: there is no lockfile and no
required runtime dependency. The new guide and every starter issue therefore say
“clone only; no install”, with `npm install` reserved for the optional WhatsApp
bridge.

## 7. What deliberately did not change

- No starter task was implemented.
- No external post, message, DM or recruitment draft was published.
- No auto-assignment, auto-approval, CI weakening, or new write permission.
- No response-time or mentoring promise was added.
- No new runtime dependency or label family was introduced.
- No closed original was reopened into a second open duplicate.
- The six closed originals received corrective comments; their history remains
  intact.

## 8. First-time-contributor simulation

Performed on a clean clone at `a58f64d` (Node `22.22.3`), with no install and no
model:

1. **#566 (voice docs).** Created `docs/first-contributor-simulation`, appended a
   table to `docs/VOICE.md`, ran the two focused suites, and reverted the
   scratch edit. The path works. Friction: `docs/VOICE.md` is long and has no
   “commands” heading, so the issue should name the section the contributor
   should create; the issue body does.
2. **#574 (memory API tests).** Started the mock server with `PINCH_PORT`,
   `PINCH_KEY` and a temporary `PINCH_DATA`, then issued the six malformed
   requests from the issue. The contract in the issue matches the runtime:
   `{}` → 400 `nothing to do`; `{fact:""}` → 400; `{correct:{}}` → 400
   `Active fact not found in this scope.`; `{forget:"   "}` → 200 `removed: 0`;
   `PUT` → 405; invalid JSON → 400. No surprise.
3. **#571 (workflow labels).** Confirmed the four controls (`#wfFilter`,
   `#teachName`, `#teachActionSelect`, `#addStepSelect`) and `#teachLog` exist in
   `public/workflows.html`; the existing test file already reads that HTML. The
   only friction is that a visual screen-reader check is not possible in this
   environment, which the issue marks as optional.

Remaining friction found and fixed in this change:

- `docs/contributing-queue.md` still said the bot cap was **three** and the
  workflow ran **weekly**; the manifest and workflow use **six** and **hourly**.
  Corrected.
- The old onboarding path implied an install; there is no lockfile and `npm ci`
  fails. `docs/FIRST-CONTRIBUTION.md` now says “clone only; no install” and
  reserves `npm install` for the optional WhatsApp bridge.
- `docs/RELEASE.md` still described npm publishing via `NPM_TOKEN`; the release
  workflow uses trusted publishing (OIDC) gated by `NPM_PUBLISH`. Corrected.
- The first-time welcome workflow promised a reply “within a day or two”. It now
  points at the guide and says the queue records a target, not a guarantee.
- The pull request template demanded a metrics table for every change, including
  a one-line docs fix. It now asks only for what changed, verification, what was
  not verified, and a guardrail check when relevant.
