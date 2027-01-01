# Security scanners — what runs, what gates, what is report-first

All scanners run in `.github/workflows/scanners.yml` (plus CodeQL for
actions/C#/Python in `codeql.yml`; JavaScript CodeQL lives in
`security.yml`). Every third-party action is pinned to a commit SHA —
`test/roadmap.test.js` enforces that — and every scanner that produces
SARIF publishes it to the repository Security tab.

| Scanner | Covers | Mode | Why |
|---|---|---|---|
| CodeQL (`security-and-quality`) | JavaScript/TypeScript; actions, C#, Python | **Gating** (existing) | Already shipping; `codeql.yml` adds the non-JS languages without duplicating JS, and `.github/codeql/codeql-config.yml` excludes `cs/unmanaged-code`, `cs/calls-to-unmanaged-code` and `cs/call-to-unmanaged-code` for the reviewed Win32 P/Invoke host in `desktop/Companion.cs`, plus `cs/catch-of-all-exceptions`/`cs/empty-catch-block` (resident-host teardown must never throw) and `cs/local-not-disposed` (parented WinForms controls) — each with its rationale in the config, reviewed 2027-01-01 after a full enumeration of open alerts |
| Semgrep 1.188.0 (`p/security-audit`, `p/secrets`) | `src scripts bin public desktop` | **Gating** | Hash-pinned full closure in `.github/scanners/semgrep-requirements.txt`, installed `--no-deps`: `mcp` 1.30.0 and `wcmatch` 11.2 override semgrep's own vulnerable pins (Dependabot alerts #1–#8) until upstream catches up; OpenTelemetry 1.45.2 ships with semgrep 1.188.0. Bump verified locally: scan findings identical to the previous pin |
| Gitleaks 8.30.1 (checksum-verified binary) | Full git history, redacted | **Gating** | Verified locally over 163 commits; the only hits were canary fixtures in two test files, allowlisted by rule+path in `.gitleaks.toml` |
| OSV-Scanner v2.7.0 (checksum-verified binary) | Dependency vulnerabilities (`.github/scanners/package-lock.json`; root `package-lock.json` stays gitignored) | Report-first | First report needs triage before it may block merges |
| Trivy v0.76.2 (checksum-verified binary; fs: vuln+secret+misconfig, HIGH/CRITICAL) | Whole tree | Report-first (`--exit-code 0`) | Same reason; SARIF still lands in the Security tab |
| zizmor 1.32.0 (PyPI, hash-pinned in `.github/scanners/zizmor-requirements.txt`; the zizmor GitHub Action is refused by the org Actions policy) | The workflow files themselves | **Gating**, one reviewed suppression | `zizmor.yml` suppresses `dangerous-triggers` for `welcome.yml` and `roadmap-status-bot.yml` only — reviewed 2026-11-06: neither checks out or executes untrusted trees (see zizmor.yml) |

## Promotion rule

A report-first scanner becomes gating only in a PR that links its first
triage: findings fixed, or explicitly accepted with a reason in this file.
Never flip a scanner to gating unread — a red X nobody trusts gets ignored,
which is worse than a report everybody reads.

## MCP-specific security tests

`test/mcp-security.test.js` is the adversarial half of the MCP adapter
(the protocol half is `test/mcp.test.js`). It proves, against a real
server process: a server tool named `shell` can never shadow the builtin
(namespaced `mcp__<server>__<tool>`); untrusted tools are `dangerous` and
trust attaches to the exact server name only; server names are sanitised
before becoming tool names; tool output cannot break out of the
`<untrusted-source>` wrapper (closing tags inside output are neutralised —
this test caught and fixed a real escape); and the server process cannot
see our secrets (`childEnv` scrub, canary-verified).

Run them: `node --test test/mcp-security.test.js`
