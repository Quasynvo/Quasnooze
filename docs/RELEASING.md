# Releasing Quasnooze

How a `v*` tag becomes a GitHub release and (once enabled) an npm package
published with provenance. The machinery is `.github/workflows/release.yml`;
this page is the maintainer checklist around it.

## Status

- **npm:** `@quasynvo/quasnooze` is **not published yet** (registry returned
  404 on 2026-12-28). `package.json` is at `1.0.0`, `publishConfig.access`
  is `public`, and `npm publish --dry-run` succeeds: 210 files, ~1.0 MB
  tarball, no warnings beyond the expected dry-run login notice.
- The tarball budget guard in `test/cli.test.js` is 1 MiB (1,048,576
  bytes). `main` alone packed at 995,089 bytes before the verifier-MCP /
  Indic fast-path additions; keep the packed size honest when adding files
  under `bin/`, `src/`, `public/` or the `files` allowlist.

## Maintainer checklist (first publish)

1. **Create the npm automation token** (or use a granular token) for the
   `@quasynvo` scope and store it as the `NPM_TOKEN` repository secret.
   The workflow publishes with `npm publish --access public --provenance`;
   provenance needs the job's `id-token: write` permission, already scoped
   to the `npm` job in `release.yml`.
2. **Enable the npm job:** set the repository variable `NPM_PUBLISH=on`.
   Until then, tag pushes run the `verify` and GitHub-release jobs only.
3. **Bump `package.json` `version`** to the release version, and keep it
   in sync with the tag: the workflow refuses to publish when the tag is
   not exactly `v<version>`.
4. **Push the tag** (`v1.0.0`, …) from `main`. The `verify` job must pass
   first — full test suite, `scripts/audit.js`, bench freshness
   (`scripts/bench.js --check`), and a mock-brain boot smoke — before the
   release or npm jobs run.
5. **After the first publish,** verify from a clean directory:

   ```bash
   npm install -g @quasynvo/quasnooze   # or: npx @quasynvo/quasnooze ...
   quasnooze verify        # 20/20 fault-injection proof, no model needed
   quasnooze verify-mcp    # standalone verifier MCP server (stdio)
   ```

   Then update the README distribution note, which currently (honestly)
   says the package name alone does not confirm a published release.

## Manual publish (discouraged)

`npm publish` locally still works for a maintainer, and `prepublishOnly`
runs the audit and the no-suite bench check first. Prefer the tagged
workflow: it adds provenance, the version/tag sync check, and the full
verify gate in CI.

## What the tarball must contain

Test-enforced (`test/cli.test.js`): every `run("…")` target dispatched by
`bin/quasnooze.js`, both bin shims, `src/config.js`, `public/index.html`,
the Windows companion sources, `LICENSE` and `README.md` — and no `.env`,
`data/`, `test/` or `.github/` paths, even when such files exist next to
the sources being packed. The seeded-pack test extracts the real tarball
and runs `--version`, `ask`, `verify` and the verifier-MCP handshake
offline from the extracted tree.
