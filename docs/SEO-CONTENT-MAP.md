# SEO content map — long-tail queries → pages that answer them

Implements issue #446's map. Rule for every row: the landing page must
prove the claim with a rerunnable command or a linked measured result
([RESULTS.md](RESULTS.md)); a query we cannot answer honestly is marked
*planned* with its tracking issue, never stubbed with marketing copy.

## Map

| Long-tail query | Intent | Landing page (exists today) | Status |
|---|---|---|---|
| local-first AI assistant nodejs | find a self-hosted/local assistant | README hero + [OVERVIEW.md](OVERVIEW.md) | ✅ exists |
| ollama assistant no api key | run an assistant against local Ollama | README *Quick start* + [PROVIDERS.md](PROVIDERS.md) | ✅ exists |
| ai agent verifies tool results read-back | check an agent's work actually happened | README *Why Quasnooze* + [VERIFIED-EXECUTION.md](VERIFIED-EXECUTION.md); proof: `quasnooze verify` | ✅ exists |
| mcp server verify agent actions | give any MCP host a verification tool | `quasnooze verify-mcp` (`src/verifier-mcp.js`); listing packet: [submissions/mcp-directory-listing.md](submissions/mcp-directory-listing.md) | 🟡 server exists; directory listings pending (owner session) |
| zero dependency mcp server node | stdio MCP server with no installs | same as above | 🟡 pending listings |
| local voice assistant windows privacy | on-device speech, starts muted | README *Voice and microphone setup* + [DESKTOP.md](DESKTOP.md) | ✅ exists (hardware numbers withheld — say so) |
| tamil / hinglish / tanglish voice commands | regional-language voice control | speech bench methodology in [RESULTS.md](RESULTS.md) | 🟡 synthetic-speech numbers only; physical-mic page planned with hardware runs — do not publish claims ahead of them |
| document search with citations local | ask your files, get quoted answers | README *Features* (Memory, tasks, documents) + [MEMORY.md](MEMORY.md) | ✅ exists |
| ai assistant that asks before changing files | approval-gated agent actions | README *Why Quasnooze* / *How it works* diagram | ✅ exists |
| hermes agent alternative local-first | compare local-first assistants | — | 📋 planned: comparison page fed by `scripts/market.js` + [CAPABILITIES.json](CAPABILITIES.json) evidence rules; competitor claims only from their own docs |
| openclaw alternative privacy | migrate off a cloud-tied assistant | — | 📋 planned with the importer (issue #494): "Migrating" guide, preview-first, no competitor disparagement |
| google workspace ai assistant local | Gmail/Calendar/Drive via a local assistant | — | 📋 planned with issue #489; do not rank-bait before it exists |
| home assistant voice control local | local assistant ↔ Home Assistant | — | 📋 planned with issue #491 |
| spotify control from ai assistant | playback + now-playing context | — | 📋 planned with issue #492 |

## Rules

- **One query intent per page.** Two pages targeting the same query
  split ranking and read as doorway spam.
- **Numbers need rerun commands.** Any metric on a landing page links
  to its reproduce command in RESULTS.md; unreproducible numbers are
  removed, per the Discussions house rule in
  [LAUNCH-POSTS.md](LAUNCH-POSTS.md).
- **Planned rows stay planned.** No placeholder pages, no "coming soon"
  keyword stuffing. A row graduates only when the feature ships and its
  evidence file exists.
- **Site vs repo:** the GitHub Pages site mirrors repo docs; new pages
  land in `docs/` first (single source), then surface on the site via
  the existing site-data sync.
