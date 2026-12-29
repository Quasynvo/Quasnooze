# Awesome-list submissions — prebuilt patches

Ready-to-apply pull requests for the three lists in
[AWESOME-LISTS.md](../AWESOME-LISTS.md). Each patch was generated against a
fresh clone on 2026-12-25 and contains exactly one added entry line (the
Awesome-Ollama patch additionally passes that list's own `lint.py`:
9 sections, 116 entries, 0 errors). Nothing here has been submitted yet —
submitting needs an account that can fork the target repository (the
automation token is scoped to Quasynvo repos only).

| # | List | Base commit | Patch | PR body | PR title |
|---|---|---|---|---|---|
| 1 | `EndoTheDev/Awesome-Ollama` | `7dc8603` | [awesome-ollama.patch](awesome-ollama.patch) | [awesome-ollama-pr-body.md](awesome-ollama-pr-body.md) | `Add Quasnooze to Assistants` |
| 2 | `alantriesagain/awesome-local-first` | `e9208c4` | [awesome-local-first-alantries.patch](awesome-local-first-alantries.patch) | [awesome-local-first-alantries-pr-body.md](awesome-local-first-alantries-pr-body.md) | `Add Quasnooze` |
| 3 | `alexanderop/awesome-local-first` | `3c8eb62` | [awesome-local-first-alexanderop.patch](awesome-local-first-alexanderop.patch) | [awesome-local-first-alexanderop-pr-body.md](awesome-local-first-alexanderop-pr-body.md) | `Add Quasnooze to Productivity & Collaboration` |

Notes:

- **Order and spacing matter.** Submit in the numbered order, days apart —
  the lists share maintainers and readers (see AWESOME-LISTS.md).
- **List 2 changed hands.** `royalpinto007/awesome-local-first`
  (the target this document originally named) now returns 404; the live,
  actively maintained successor with the same structure is
  `alantriesagain/awesome-local-first`. The patch follows its current
  CONTRIBUTING.md format (`- [**Name**](url) - description`, alphabetical,
  license noted) in *Productivity & Knowledge Management*, after Orkas.
- Before pushing, confirm the fork is current with upstream `main`; if the
  patch no longer applies cleanly, re-apply the one-line entry by hand
  (the placement notes are in AWESOME-LISTS.md) and, for list 1, re-run
  `python3 scripts/lint.py README.md --fix`.
- Star the list repo first where its CONTRIBUTING asks for it (list 2 does).

[mcp-directory-listing.md](mcp-directory-listing.md) is the packet for MCP
directories (Glama → README backlink → awesome-mcp PR, in that order — the
list checks the backlink before merging). Patch #4 is **gated** on the Glama
listing existing; do not submit it before steps 1–2 of the packet are done.

Also here: [creator-outreach.md](creator-outreach.md) (tracked creator
targets with sourced sizes) and [alternatives-page-draft.md](alternatives-page-draft.md)
(Quasnooze vs Hermes Agent vs OpenClaw comparison draft — re-verify
competitor claims on publication day), plus
[demo-recording-script.md](demo-recording-script.md) — the timed
\sexecution sheet for the live demo take (issue #497, shot list in
[DEMO-SHOTLIST.md](../DEMO-SHOTLIST.md)).

