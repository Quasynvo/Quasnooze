/**
 * The standalone verifier MCP server is the portable form of Quasnooze's
 * read-back wedge: another agent claims an action happened, this server
 * checks the world and answers verified / contradicted / unverified.
 * The contract under test: a wrong claim is contradicted, an uncheckable
 * claim is unverified, and neither is ever reported as verified.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const {
  VERIFIED, CONTRADICTED, UNVERIFIED,
  evaluateExpression, verifyCalculation, verifyFileWrite,
  verifyTaskExists, verifyReminder, verifyFact, dispatchVerifierTool, VERIFIER_TOOLS,
} = await import("../src/verifier-mcp.js");

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("the evaluator handles precedence, unary minus, and refuses division by zero", () => {
  assert.equal(evaluateExpression("2+2"), 4);
  assert.equal(evaluateExpression("2--3"), 5);
  assert.equal(evaluateExpression("2*-3"), -6);
  assert.equal(evaluateExpression("-2^2"), -4);
  assert.equal(evaluateExpression("2^3^2"), 512);
  assert.equal(evaluateExpression("(10*3)/5"), 6);
  assert.equal(evaluateExpression("0.1+0.2"), 0.30000000000000004);
  assert.equal(evaluateExpression("10/0"), null);
  assert.equal(evaluateExpression("unknown_fn(1)"), null);
  assert.equal(evaluateExpression("2+"), null);
  assert.equal(evaluateExpression(""), null);
});

test("verify_calculation recomputes independently", () => {
  assert.equal(verifyCalculation({ expression: "2+2", reportedOutput: "4" }).status, VERIFIED);
  assert.equal(verifyCalculation({ expression: "2+2", reportedOutput: "2+2 = 4" }).status, VERIFIED);
  assert.equal(verifyCalculation({ expression: "2+2", reportedOutput: "5" }).status, CONTRADICTED);
  assert.equal(verifyCalculation({ expression: "2+2", reportedOutput: "about four" }).status, CONTRADICTED);
  assert.equal(verifyCalculation({ expression: "sqrt(4)", reportedOutput: "2" }).status, UNVERIFIED);
});

test("verify_file_write reads the file back byte-for-byte", async () => {
  const root = tempDir("qz-verifier-ws-");
  try {
    writeFileSync(join(root, "note.txt"), "hello\n", "utf8");
    assert.equal((await verifyFileWrite({ path: "note.txt", expectedContent: "hello\n", workspaceRoot: root })).status, VERIFIED);
    assert.equal((await verifyFileWrite({ path: "note.txt", expectedContent: "other\n", workspaceRoot: root })).status, CONTRADICTED);
    assert.equal((await verifyFileWrite({ path: "missing.txt", expectedContent: "hello\n", workspaceRoot: root })).status, CONTRADICTED);
    assert.equal((await verifyFileWrite({ path: "../outside.txt", expectedContent: "hello\n", workspaceRoot: root })).status, CONTRADICTED);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verify_file_write refuses a symlink escape", async (t) => {
  const root = tempDir("qz-verifier-ws-");
  const outside = tempDir("qz-verifier-out-");
  try {
    writeFileSync(join(outside, "secret.txt"), "secret\n", "utf8");
    try {
      symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    } catch {
      t.skip("symlinks unavailable on this platform/user");
      return;
    }
    const verdict = await verifyFileWrite({ path: "link.txt", expectedContent: "secret\n", workspaceRoot: root });
    assert.equal(verdict.status, CONTRADICTED);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("store verifiers read tasks, pending reminders, and active facts", async () => {
  const dataDir = tempDir("qz-verifier-data-");
  const projectRoot = tempDir("qz-verifier-root-");
  try {
    writeFileSync(join(dataDir, "tasks.json"), JSON.stringify([{ id: "t1", title: "Verify me", done: false }]), "utf8");
    writeFileSync(join(dataDir, "reminders.json"), JSON.stringify([
      { id: "r1", text: "Call Priya", at: "2030-01-01T09:00:00.000Z", fired: false },
      { id: "r2", text: "Old reminder", at: "2030-01-01T09:00:00.000Z", fired: true },
    ]), "utf8");
    writeFileSync(join(dataDir, "memory.json"), JSON.stringify({
      facts: [
        { fact: "Parking bay is 12" },
        { fact: "Superseded fact", supersededBy: "f2" },
      ],
    }), "utf8");

    assert.equal((await verifyTaskExists({ title: "Verify me", dataDir })).status, VERIFIED);
    assert.equal((await verifyTaskExists({ title: "Ghost task", dataDir })).status, CONTRADICTED);
    assert.equal((await verifyReminder({ text: "Call Priya", dataDir })).status, VERIFIED);
    assert.equal((await verifyReminder({ text: "Old reminder", dataDir })).status, CONTRADICTED);
    assert.equal((await verifyFact({ fact: "Parking bay is 12", dataDir })).status, VERIFIED);
    assert.equal((await verifyFact({ fact: "Superseded fact", dataDir })).status, CONTRADICTED);
    assert.equal((await verifyFact({ fact: "Never saved", dataDir })).status, CONTRADICTED);

    // The clone layout (<root>/data/*.json) is found via workspaceRoot too.
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(projectRoot, "data"), { recursive: true });
    writeFileSync(join(projectRoot, "data", "tasks.json"), JSON.stringify([{ id: "t9", title: "Clone layout task" }]), "utf8");
    assert.equal((await verifyTaskExists({ title: "Clone layout task", workspaceRoot: projectRoot })).status, VERIFIED);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(projectRoot, { recursive: true, force: true });
  }
});

test("a missing or malformed store is unverified, never contradicted or verified", async () => {
  const empty = tempDir("qz-verifier-empty-");
  try {
    assert.equal((await verifyTaskExists({ title: "Anything", dataDir: empty })).status, UNVERIFIED);
    writeFileSync(join(empty, "tasks.json"), "{not json", "utf8");
    assert.equal((await verifyTaskExists({ title: "Anything", dataDir: empty })).status, UNVERIFIED);
    assert.equal((await dispatchVerifierTool("no_such_tool", {})).status, UNVERIFIED);
    assert.equal((await dispatchVerifierTool("verify_status", {})).status, VERIFIED);
    assert.ok(VERIFIER_TOOLS.length >= 6);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the MCP stdio server answers initialize, tools/list, and tools/call", async () => {
  const script = fileURLToPath(new URL("../bin/verify-mcp.js", import.meta.url));
  const child = spawn(process.execPath, [script], {
    cwd: dirname(dirname(script)),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const responses = [];
  let buffer = "";
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("verify-mcp did not answer in time")), 10000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        responses.push(JSON.parse(line));
        if (responses.length >= 3) {
          clearTimeout(timer);
          resolve();
        }
      }
    });
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
  });

  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
  child.stdin.write(JSON.stringify({
    jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "verify_calculation", arguments: { expression: "2+2", reportedOutput: "5" } },
  }) + "\n");
  child.stdin.end();

  try {
    await done;
  } finally {
    child.kill();
  }

  const byId = new Map(responses.map((r) => [r.id, r]));
  assert.equal(byId.get(1)?.result?.serverInfo?.name, "quasnooze-verifier");
  const names = byId.get(2)?.result?.tools?.map((t) => t.name) ?? [];
  assert.ok(names.includes("verify_file_write"));
  assert.ok(names.includes("verify_calculation"));
  const call = byId.get(3);
  assert.equal(call?.result?.structuredContent?.status, CONTRADICTED);
  assert.equal(call?.result?.isError, true);
  assert.match(call?.result?.content?.[0]?.text ?? "", /^CONTRADICTED/);
});
