import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  resolveCliPreset, promptFromMessages, detectCli, runCliTurn,
} from "../src/cli-provider.js";
import { resolveProvider, providerCatalogue, providerPreset } from "../src/providers.js";

// The fake CLIs below are /bin/sh wrappers; Windows cannot spawn an
// extensionless shell script without a shell, so these run POSIX-only.
const POSIX_SHIM_CLI = { skip: process.platform === "win32" && "fake CLI is a /bin/sh wrapper" };

/** Fake CLI: echoes its stdin back with a marker; `--version` prints a version. */
function fakeCliScript() {
  return `#!/usr/bin/env node
let input = "";
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  if (process.argv.includes("--version")) { console.log("fake-cli 9.9.9"); return; }
  process.stdout.write("FAKE-CLI-ANSWER\\n" + input);
});
`;
}

function makeFakeCli(dir) {
  const key = join(dir, "fake-cli.js");
  writeFileSync(key, fakeCliScript());
  chmodSync(key, 0o755);
  const bin = join(dir, "fake-cli");
  writeFileSync(bin, `#!/bin/sh\nexec node "${key}" "$@"\n`);
  chmodSync(bin, 0o755);
  return bin;
}

test("cli presets resolve to transport cli with the right binary/argv", () => {
  assert.equal(resolveCliPreset("claude-code").binary, "claude");
  assert.deepEqual(resolveCliPreset("claude-code").args, ["-p"]);
  assert.deepEqual(resolveCliPreset("codex").args, ["exec", "-"]);
  assert.equal(resolveCliPreset("gemini-cli").binary, "gemini");
  assert.equal(resolveCliPreset("nope"), null);
});

test("env overrides replace binary and argv", () => {
  const p = resolveCliPreset("claude-code", { QUASNOOZE_CLI_BINARY: "/opt/claude", QUASNOOZE_CLI_ARGS: "-p --model sonnet" });
  assert.equal(p.binary, "/opt/claude");
  assert.deepEqual(p.args, ["-p", "--model", "sonnet"]);
});

test("prompt flattening keeps roles and ends awaiting the assistant", () => {
  const prompt = promptFromMessages([
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi!" },
  ]);
  assert.match(prompt, /System: Be brief\./);
  assert.match(prompt, /User: Hello/);
  assert.match(prompt, /Assistant: Hi!/);
  assert.ok(prompt.endsWith("Assistant:"));
});

test("resolveProvider: claude-code is transport cli, no key, no endpoint", () => {
  const r = resolveProvider("claude-code", {});
  assert.equal(r.transport, "cli");
  assert.equal(r.preset, "claude-code");
  assert.equal(r.key, "");
  assert.equal(r.baseUrl, "");
  assert.equal(r.cliPreset.binary, "claude");
  assert.equal(providerCatalogue({}, "").find((c) => c.id === "codex").transport, "cli");
  assert.equal(providerPreset("codex").transport, "cli");
});

test("a fake CLI answers a turn over stdin; the prompt never touches argv", POSIX_SHIM_CLI, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = makeFakeCli(dir);
  const out = await runCliTurn({
    presetId: "claude-code",
    binary: bin,
    args: ["-p"],
    prompt: promptFromMessages([{ role: "user", content: "hello quasnooze" }]),
  });
  assert.match(out.content, /FAKE-CLI-ANSWER/);
  assert.match(out.content, /hello quasnooze/);
  assert.equal(out.provider, "cli");
});

test("detectCli finds the fake binary and reports its version", POSIX_SHIM_CLI, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = makeFakeCli(dir);
  const found = await detectCli(bin);
  assert.equal(found.found, true);
  assert.equal(found.version, "fake-cli 9.9.9");
});

test("a missing binary fails with the install hint, not a stack trace", async () => {
  await assert.rejects(
    runCliTurn({ presetId: "claude-code", binary: "/nonexistent/definitely-not-here", args: ["-p"], prompt: "hi" }),
    (err) => err.code === "CLI_NOT_FOUND" && /Install Claude Code/.test(err.message),
  );
  const missing = await detectCli("/nonexistent/definitely-not-here");
  assert.equal(missing.found, false);
});

test("a CLI that exits non-zero surfaces its stderr tail", POSIX_SHIM_CLI, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "crash-cli");
  writeFileSync(bin, "#!/bin/sh\necho 'boom: not signed in' >&2\nexit 3\n");
  chmodSync(bin, 0o755);
  await assert.rejects(
    runCliTurn({ presetId: "codex", binary: bin, args: ["exec", "-"], prompt: "hi" }),
    (err) => err.code === "CLI_EXIT" && /not signed in/.test(err.message),
  );
});

test("a hanging CLI hits the timeout instead of hanging the turn", POSIX_SHIM_CLI, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "hang-cli");
  writeFileSync(bin, "#!/bin/sh\nsleep 30\n");
  chmodSync(bin, 0o755);
  const started = Date.now();
  await assert.rejects(
    runCliTurn({ presetId: "gemini-cli", binary: bin, args: ["-p"], prompt: "hi", timeoutMs: 300 }),
    (err) => err.code === "CLI_TIMEOUT",
  );
  assert.ok(Date.now() - started < 5_000, "timeout fired promptly");
});

// The spawn goes through node:child_process with shell:false; pin that the
// prompt is delivered on stdin by checking a real child saw it there.
test("the prompt travels on stdin, never argv", POSIX_SHIM_CLI, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "argv-check.js");
  writeFileSync(script, `process.stdout.write(JSON.stringify(process.argv.slice(2)));\n`);
  chmodSync(script, 0o755);
  const bin = join(dir, "argv-cli");
  writeFileSync(bin, `#!/bin/sh\nexec node "${script}" "$@"\n`);
  chmodSync(bin, 0o755);
  const out = await runCliTurn({
    presetId: "claude-code", binary: bin, args: ["-p"],
    prompt: "SECRET-PROMPT-TEXT",
  });
  assert.deepEqual(JSON.parse(out.content), ["-p"]);
  assert.doesNotMatch(out.content, /SECRET-PROMPT-TEXT/);
});

// brain.setModel accepts the cli selection only for the configured preset.
test("brain gates cli selection to the configured preset", async () => {
  const { brain } = await import("../src/brain.js");
  await assert.rejects(brain.setModel({ provider: "cli", model: "codex" }), /only supports the configured/);
  const active = await brain.setModel({ provider: "cli", model: "cli" }).catch((e) => e);
  assert.match(String(active.message || active), /only supports the configured|Cli|cli/);
});
