# Good-first-issue review template

Maintainers use this before applying `good first issue`. It is deliberately
stricter than a normal feature issue: a beginner should be able to finish in one
sitting without guessing what “done” means.

## Required fields

- [ ] **Descriptive title** — names the change, not the ambition.
- [ ] **User impact** — one or two sentences a non-maintainer can repeat.
- [ ] **Current behavior** — observed in the checkout, with the file or command.
- [ ] **Expected behavior** — specific enough to test.
- [ ] **Files and functions** — exact paths; no “somewhere in `src/`”.
- [ ] **Required knowledge** — HTML/CSS, vanilla JS, Node test runner, docs, C#.
- [ ] **Effort** — 15–60 minutes for `good first issue`; if it is larger, do not
      use that label.
- [ ] **Setup** — no install, or the exact install command.
- [ ] **Environment** — explicitly state whether an AI model, Ollama, an API
      key, a Windows machine or a physical microphone is needed.
- [ ] **Hints** — point at the pattern or test helper; do not paste the answer.
- [ ] **One focused test command** — runs on a clean checkout and is relevant.
- [ ] **Acceptance checklist** — observable outcomes, not “looks good”.
- [ ] **Exclusions** — what not to change, especially security and CI policy.
- [ ] **Claiming instructions** — a one-line comment is enough; assignment is
      not a prerequisite.

## Refuse these

- A duplicate of a closed issue with the same body and no new evidence.
- A task whose only acceptance criterion is “improve” or “make it better”.
- A task that requires a maintainer’s private key, account, hardware or an
  external service the contributor cannot access.
- A task that asks a contributor to weaken CI, auto-approve a workflow, or add
  a runtime dependency for convenience.
- A task whose “test” is the entire suite with no narrower signal.
- A task that claims a feature is missing without checking the current code.

## Close-and-refile rule

Do not close an issue and open an identical copy to move it up a list. If scope
changed, edit the body and say what changed. If the issue is complete, close it
with the evidence (file, test, merged PR). If it is stale but still valid, say
which part is stale and narrow it.

## Labels

Use the existing taxonomy:

- `good first issue` — small, verified, independently achievable.
- `help wanted` — community help welcome; not a size claim.
- `difficulty/easy` — roughly 1–3 hours, clear acceptance criteria.
- `difficulty/medium` — roughly 1–3 days, step-by-step guidance.
- `difficulty/hard` — multi-day, architectural, needs design review.
- `up-for-grabs` — medium, heavily guided; never a substitute for
  `good first issue`.
- `frontend`, `testing`, `documentation`, `accessibility`, `area/*` — the
  area of the change.

Do not add a new label when an existing one says the same thing. Put
environment requirements (Windows, microphone, model) in the issue body; a
label cannot express “no model required” cleanly and a parallel taxonomy makes
the queue harder to scan.
