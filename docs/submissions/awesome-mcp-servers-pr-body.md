Adds **Quasynvo/Quasnooze** to *Developer Tools* (alphabetical, after Quantum3-Labs/ARBuilder).

The submittable server in that repository is its standalone verification
server, not the assistant itself:

- **Run:** `quasnooze verify-mcp` (stdio, JSON-RPC; also
  `node bin/verify-mcp.js` from a checkout). Any MCP host can spawn it.
- **Tools (read-only):** `verify_file_write`, `verify_calculation`,
  `verify_task_exists`, `verify_reminder`, `verify_fact`, `verify_status`.
- **Behaviour:** each tool independently read-backs the claimed effect and
  returns `verified` / `contradicted` / `unverified` with evidence; a
  verifier that cannot check returns `unverified`, never `verified`.
  Zero runtime dependencies, Node.js 22+, MIT.

I sanity-checked it against the MCP lifecycle before submitting:
`initialize` answers `quasnooze-verifier@1.0.0` (protocol `2025-06-18`) and
`tools/list` returns exactly the six tools above.

Glama backlink: [MAINTAINER — paste the README section link here once the
Glama listing below exists; the awesome-mcp CONTRIBUTING checks it before
merging. Listing: https://glama.ai/mcp/servers/Quasynvo/Quasnooze ]

Affiliation: I maintain Quasnooze.
