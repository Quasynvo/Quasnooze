# Local configuration preflight

This opt-in, read-only heuristic checks **only explicitly selected files** in
allowed workspace roots. It does not discover manifests, run them, install
anything, contact a network, auto-fix files, or grant permission. It can miss
risks and produce false positives; even a complete clean scan is **not proof
of safety**. Review the selected agent, MCP and hook configuration yourself.

## Inspect files

```sh
QUASNOOZE_WORKSPACE=/path/to/workspace node src/cli.js config-scan .mcp.json agent.json
```

Output is JSON with per-file status, findings (relative path, 1-based line,
severity, fixed rule and description) and a completeness flag. No matched lines,
values, commands, URLs, or filesystem error messages are returned. Filenames
are owner-supplied metadata; do not put secrets in filenames. The CLI exits 0
only for a complete scan without findings; 1 means findings or incomplete.
Selection is explicit: no glob expansion or recursive directory walk.

## Opt in to preflight during agent turns

In `.env`, choose both the files and exact tool names to guard:

```dotenv
QUASNOOZE_HARNESS_EVENTS=standard
QUASNOOZE_CONFIG_SCAN_PATHS=.mcp.json,agent.json
QUASNOOZE_CONFIG_SCAN_TOOLS=shell,write_file
```

These are comma-separated lists (no commas inside paths); relative paths use
the first workspace root. Files may instead be absolute paths inside an allowed
root. The owner selects tools explicitly: other tools, including MCP tools,
are **not** covered unless their exact registered names are listed. This is
not an MCP startup gate or a system-wide monitor. A configured scanner with
harness mode off, missing lists, or malformed settings refuses configuration.

On each selected `beforeTool`, incomplete scan (including timeout, unreadable,
unsupported, limits, or invalid text) denies the action and reports why. A
high-confidence finding denies it; a medium finding asks for review. A clean
result merely continues through the normal risk screen, argument validation,
unattended rules, and existing approvals; it never approves an action. The
panel displays the redacted scan report, and the CLI prints it. For API users,
`config_scan` events and the in-process harness event expose the same report.

An embedding may instead pass `harness: { configScan: { paths: [...], tools:
[...] } }` to `runAgent`, or use `createHarnessPipeline` with that option.
This explicit trusted API configuration is separate from the `.env` defaults.

## Rules and limitations

| Rule | Severity / action | Matches (line-based) |
| --- | --- | --- |
| `known-secret` | high / deny | recognizable GitHub, OpenAI-style or AWS key literal |
| `secret-assignment` | medium / review | quoted literal assigned to common credential keys |
| `shell-interpolation` | medium / review | `$()`, backticks or `${...}` |
| `broad-trust` | medium / review | wildcard or true in named trust/permission fields |
| `remote-installer` | high / deny | `curl` or `wget` with HTTP(S) URL piped to a shell |

Rules are narrow text patterns, not a JSON/YAML parser; comments, placeholders
and documentation can be flagged. They do not recognize all aliases, multiline
constructs, encodings, secrets, installers, or unsafe configurations. No values
are returned even for false positives. Finding limit is 100; at most 16 files,
64 KiB per file and 4096 characters per line are scanned. A hit on a limit is
reported as incomplete. Invalid UTF-8 and NUL-containing input are refused.

Reads apply canonical workspace and protected-path checks, open regular files
without following the final symlink, and verify the opened Linux descriptor's
actual path before reading. FIFO opens are nonblocking. Linux with `/proc` is
required for this descriptor verification; on Windows, macOS, or without a
working `/proc`, scans report incomplete and configured actions fail closed.
File contents can still change during or after a scan. The scanner checks the
current files, **not proposed `write_file` contents**, shell effects, dynamically
loaded configuration, or the action's future behavior. It is not a sandbox or
an atomic binding between the scanned bytes and a later action. Protect the
workspace from untrusted concurrent writers and review every change.
