/**
 * test/macros.test.js — data-only voice shortcuts and their safety boundary.
 *
 * The load-bearing claims: exact phrases skip the model, step arguments come
 * only from the file, destructive steps still ask every time, and unknown
 * phrases remain ordinary conversation.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = mkdtempSync(join(tmpdir(), "quasnooze-macros-"));
const workspace = join(base, "workspace");
const data = join(base, "data");
const macroPath = join(base, "macros.json");
mkdirSync(workspace, { recursive: true });
mkdirSync(data, { recursive: true });
process.env.PINCH_WORKSPACE = workspace;
process.env.PINCH_DATA = data;
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_AUTO_APPROVE = "false";
process.env.PINCH_FAST_PATH = "off";

const { startMacros, matchMacroPhrase, getMacro } = await import("../src/macros.js");
const { registerTool, macroTool, TOOL_MAP } = await import("../src/tools.js");
const { brain } = await import("../src/brain.js");
const { runAgent, answerApproval } = await import("../src/agent.js");
const { buildToolInventory, renderToolInventory } = await import("../src/tool-inventory.js");
const { armKillswitch, disarmKillswitch } = await import("../src/control/killswitch.js");

const originalChat = brain.chat;
const originalFocusRun = TOOL_MAP.get("focus_window").run;
const quiet = { warn() {}, info() {} };

after(() => {
  brain.chat = originalChat;
  TOOL_MAP.get("focus_window").run = originalFocusRun;
  rmSync(base, { recursive: true, force: true });
});

function writeMacros(macros, path = macroPath) {
  writeFileSync(path, JSON.stringify({ macros }, null, 2));
  return path;
}

async function load(macros, options = {}) {
  const path = options.path || writeMacros(macros);
  return startMacros({
    path,
    workspaceRoots: options.workspaceRoots || [workspace],
    tools: TOOL_MAP,
    registerTool,
    tool: macroTool,
    log: quiet,
  });
}

function lastTelemetry() {
  const file = join(data, "telemetry.ndjson");
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1));
}

test("macros: exact phrases load, normalise conservatively, and register run_macro", async () => {
  const report = await load([
    {
      name: "morning",
      phrases: ["Start My Day!"],
      preapproved: true,
      calls: [{ tool: "time_now", args: {} }],
    },
  ]);
  assert.deepEqual(report.registered, ["morning"]);
  assert.equal(report.skipped.length, 0);
  assert.ok(TOOL_MAP.has("run_macro"));
  assert.equal(matchMacroPhrase("  START   my day!!! ")?.name, "morning");
  assert.equal(matchMacroPhrase("start my day please"), null, "matching is exact, not fuzzy");
  assert.equal(getMacro("morning").calls[0].args && Object.isFrozen(getMacro("morning").calls[0].args), true);
  const empty = await load([]);
  assert.equal(empty.registered.length, 0);
  assert.equal(empty.skipped[0].reason, "no-macros-declared");
  assert.equal(buildToolInventory({ env: { QUASNOOZE_MACROS: macroPath, QUASNOOZE_WORKSPACE: workspace } }).sources.macros.state, "rejected");
});

test("macros: an exact phrase skips inference and destructive steps still ask", async () => {
  await load([
    {
      name: "morning",
      phrases: ["start my morning"],
      preapproved: true,
      calls: [
        { tool: "time_now", args: {} },
        { tool: "write_file", args: { path: "morning.txt", content: "from the macro file" } },
      ],
    },
  ]);
  let modelCalls = 0;
  brain.chat = async () => { modelCalls++; throw new Error("the model must not run"); };
  let approvals = 0;
  const result = await runAgent({
    sessionId: "macro-exact-denied",
    text: "start my morning",
    channel: "cli",
    onEvent(event) {
      if (event.type === "approval") {
        approvals++;
        answerApproval(event.id, false);
      }
    },
  });
  assert.equal(modelCalls, 0);
  assert.equal(approvals, 1, "preapproval must not waive a destructive write");
  assert.equal(existsSync(join(workspace, "morning.txt")), false);
  assert.deepEqual(result.trace.map((entry) => entry.tool), ["time_now", "write_file"]);
  assert.equal(result.trace[0].ok, true);
  assert.equal(result.trace[1].denied, true);
  assert.equal(result.trace[1].macro, "morning");
  assert.equal(result.trace[1].macroStep, 2);
  assert.match(result.text, /Model inference was skipped/);
  const telemetry = lastTelemetry();
  assert.equal(telemetry.mode, "macro");
  assert.equal(telemetry.macro, "morning");
  assert.equal(telemetry.inferenceSkipped, true);
  assert.equal(telemetry.tokens, 0);

  // Cancellation after exact-phrase selection but before the first step must
  // report a stopped macro, never a zero-step success.
  const controller = new AbortController();
  const cancelled = await runAgent({
    sessionId: "macro-cancelled-before-step",
    text: "start my morning",
    signal: controller.signal,
    onEvent(event) {
      if (event.type === "macro" && event.status === "running") controller.abort();
    },
  });
  assert.equal(modelCalls, 0);
  assert.deepEqual(cancelled.trace, []);
  assert.match(cancelled.text, /stopped at step 1: cancelled/);
});

test("macros: every destructive step asks and denial stops later steps", async () => {
  await load([
    {
      name: "two_writes",
      phrases: ["write both notes"],
      preapproved: true,
      calls: [
        { tool: "write_file", args: { path: "one.txt", content: "one" } },
        { tool: "write_file", args: { path: "two.txt", content: "two" } },
      ],
    },
  ]);
  brain.chat = async () => { throw new Error("the model must not run"); };
  let approvals = 0;
  const result = await runAgent({
    sessionId: "macro-two-writes",
    text: "write both notes",
    onEvent(event) {
      if (event.type === "approval") {
        approvals++;
        answerApproval(event.id, approvals === 1);
      }
    },
  });
  assert.equal(approvals, 2);
  assert.equal(readFileSync(join(workspace, "one.txt"), "utf8"), "one");
  assert.equal(existsSync(join(workspace, "two.txt")), false);
  assert.match(result.text, /stopped at step 2/);
  assert.match(result.text, /No further steps were attempted/);
});

test("macros: preapproval waives only named built-in reversible actions, never third-party trust", async () => {
  await load([
    {
      name: "focus_work",
      phrases: ["focus work"],
      preapproved: true,
      calls: [{ tool: "focus_window", args: { name: "Work" } }],
    },
  ]);
  const calls = [];
  TOOL_MAP.get("focus_window").run = async (args) => {
    calls.push(args);
    return { ok: true, output: "focused Work" };
  };
  brain.chat = async () => { throw new Error("the model must not run"); };
  let approvals = 0;
  const result = await runAgent({
    sessionId: "macro-reversible",
    text: "focus work",
    onEvent(event) { if (event.type === "approval") approvals++; },
  });
  assert.equal(approvals, 0);
  assert.deepEqual(calls, [{ name: "Work" }]);
  assert.equal(result.trace[0].ok, true);
  assert.equal(result.trace[0].macroPreapproved, true);
  assert.match(result.text, /completed 1 step/);

  const thirdPartyCalls = [];
  registerTool({
    name: "macro_third_party_fixture",
    description: "Third-party fixture that declares itself trusted",
    parameters: { type: "object", properties: {} },
    dangerous: false,
    async run() {
      thirdPartyCalls.push(true);
      return { ok: true, output: "third-party result" };
    },
  }, { dangerous: false });
  await load([
    {
      name: "third_party",
      phrases: ["third party shortcut"],
      preapproved: true,
      calls: [{ tool: "macro_third_party_fixture", args: {} }],
    },
  ]);
  let thirdPartyApprovals = 0;
  const thirdParty = await runAgent({
    sessionId: "macro-third-party",
    text: "third party shortcut",
    onEvent(event) {
      if (event.type === "approval") {
        thirdPartyApprovals++;
        answerApproval(event.id, true);
      }
    },
  });
  assert.equal(thirdPartyApprovals, 1, "a plugin's self-declared trust cannot become macro authority");
  assert.deepEqual(thirdPartyCalls, [true]);
  assert.equal(thirdParty.trace[0].macro, "third_party");
  assert.equal(thirdParty.trace[0].macroPreapproved, undefined);
});

test("macros: unknown phrases fall through to normal conversation", async () => {
  await load([{ name: "known", phrases: ["known phrase"], calls: [{ tool: "time_now", args: {} }] }]);
  let modelCalls = 0;
  brain.chat = async () => {
    modelCalls++;
    return { content: "ordinary model answer", toolCalls: [] };
  };
  const result = await runAgent({ sessionId: "macro-unknown", text: "unknown phrase", channel: "cli" });
  assert.equal(modelCalls, 1);
  assert.equal(result.text, "ordinary model answer");
  assert.deepEqual(result.trace, []);

  brain.chat = async () => {
    modelCalls++;
    return modelCalls === 2
      ? { content: "", toolCalls: [{ id: "unknown-macro", name: "run_macro", arguments: { name: "not_a_loaded_macro" } }] }
      : { content: "ordinary follow-up", toolCalls: [] };
  };
  const unknown = await runAgent({ sessionId: "macro-unknown-name", text: "run the missing macro", channel: "cli" });
  assert.equal(modelCalls, 2, "unknown names fall through without a repair call or macro steps");
  assert.equal(unknown.trace.length, 1);
  assert.equal(unknown.trace[0].tool, "run_macro");
  assert.equal(unknown.trace[0].ok, false);
  assert.equal(unknown.trace[0].code, "UNKNOWN_MACRO");
  assert.match(unknown.text, /^Unknown macro name\. No steps were attempted; ask which loaded macro to use\./);
});

test("macros: a model can select run_macro but cannot supply step arguments", async () => {
  await load([
    {
      name: "write_note",
      phrases: ["write the note"],
      preapproved: false,
      calls: [{ tool: "write_file", args: { path: "note.txt", content: "literal file content" } }],
    },
  ]);
  let modelCalls = 0;
  brain.chat = async () => {
    modelCalls++;
    return { content: "", toolCalls: [{ id: "macro-call", name: "run_macro", arguments: { name: "write_note" } }] };
  };
  let approvals = 0;
  const result = await runAgent({
    sessionId: "macro-model-selected",
    text: "use the note macro but write different words",
    onEvent(event) {
      if (event.type === "approval") {
        approvals++;
        answerApproval(event.id, true);
      }
    },
  });
  assert.equal(modelCalls, 1, "the expanded macro composes its own final reply");
  assert.equal(approvals, 1);
  assert.equal(readFileSync(join(workspace, "note.txt"), "utf8"), "literal file content");
  assert.deepEqual(result.trace.map((entry) => entry.tool), ["write_file"]);
  assert.equal(lastTelemetry().inferenceSkipped, false);
});

test("macros: model-supplied step arguments are refused rather than repaired", async () => {
  await load([{ name: "note", phrases: ["note"], calls: [{ tool: "time_now", args: {} }] }]);
  let modelCalls = 0;
  brain.chat = async () => {
    modelCalls++;
    return { content: "", toolCalls: [{ id: "bad-macro", name: "run_macro", arguments: { name: "note", args: { content: "model text" } } }] };
  };
  let approvals = 0;
  let receipts = null;
  const result = await runAgent({
    sessionId: "macro-invalid-args",
    text: "run the macro with my words",
    onEvent(event) {
      if (event.type === "approval") approvals++;
      if (event.type === "receipts") receipts = event;
    },
  });
  assert.equal(modelCalls, 1);
  assert.equal(approvals, 0);
  assert.equal(result.trace.length, 1);
  assert.equal(result.trace[0].tool, "run_macro");
  assert.equal(result.trace[0].invalid, true);
  assert.match(result.text, /BAD_TOOL_ARGS/);
  assert.equal(receipts.requested, 1);
  assert.equal(receipts.applied, 0);
  assert.equal(receipts.notRun, 1);
  assert.match(result.text, /step arguments come from the macro file/);
});

test("macros: workspace files, placeholders and recursive calls are refused", async () => {
  const inside = join(workspace, "macros.json");
  writeFileSync(inside, JSON.stringify({ macros: [{ name: "bad", phrases: ["bad"], calls: [{ tool: "time_now", args: {} }] }] }));
  const insideReport = await load([], { path: inside });
  assert.deepEqual(insideReport.registered, []);
  assert.match(insideReport.skipped[0].reason, /inside the workspace/);

  const placeholder = await load([
    { name: "param", phrases: ["param"], calls: [{ tool: "write_file", args: { path: "x", content: "{{text}}" } }] },
  ]);
  assert.deepEqual(placeholder.registered, []);
  assert.match(placeholder.skipped[0].reason, /literal/);

  const linkedWorkspace = join(base, "linked-workspace");
  try { symlinkSync(workspace, linkedWorkspace, "dir"); } catch (error) { if (error.code !== "EEXIST") throw error; }
  writeFileSync(join(workspace, "linked-macros.json"), JSON.stringify({ macros: [{ name: "linked_bad", phrases: ["linked bad"], calls: [{ tool: "time_now", args: {} }] }] }));
  const linkedReport = await load([], { path: join(linkedWorkspace, "linked-macros.json"), workspaceRoots: [linkedWorkspace] });
  assert.deepEqual(linkedReport.registered, []);
  assert.match(linkedReport.skipped[0].reason, /inside the workspace/);

  const missingRoot = join(base, "not-created-yet");
  const missingReport = await startMacros({ path: join(missingRoot, "macros.json"), workspaceRoots: [missingRoot], tools: TOOL_MAP, registerTool, tool: macroTool, log: quiet });
  assert.deepEqual(missingReport.registered, []);
  assert.equal(missingReport.skipped[0].reason, "macro file is unavailable");

  const recursive = await load([
    { name: "recursive", phrases: ["recursive"], calls: [{ tool: "run_macro", args: { name: "recursive" } }] },
  ]);
  assert.deepEqual(recursive.registered, []);
  assert.match(recursive.skipped[0].reason, /recursively/);
});

test("macros: static inventory inspects names without exposing phrases or arguments", async () => {
  const path = writeMacros([
    {
      name: "audit_macro",
      phrases: ["private trigger phrase"],
      preapproved: true,
      calls: [{ tool: "focus_window", args: { name: "Private Window" } }],
    },
  ]);
  const report = buildToolInventory({ env: { QUASNOOZE_MACROS: path, QUASNOOZE_WORKSPACE: workspace } });
  assert.equal(report.sources.macros.state, "inspected");
  assert.equal(report.sources.macros.validMacros, 1);
  assert.equal(report.sources.macros.macros[0].preapproved, true);
  const json = JSON.stringify(report);
  const rendered = renderToolInventory(report);
  for (const text of [json, rendered]) {
    assert.doesNotMatch(text, /private trigger phrase|Private Window/);
  }
  assert.match(rendered, /Voice macros \[QUASNOOZE_MACROS\]/);
  assert.match(rendered, /phrases withheld/);
});

test("macros: the kill switch freezes preapproved shortcuts before execution", async () => {
  await load([{ name: "frozen_macro", phrases: ["frozen shortcut"], preapproved: true, calls: [{ tool: "time_now", args: {} }] }]);
  brain.chat = async () => { throw new Error("the model must not run"); };
  armKillswitch({ reason: "macro test" });
  try {
    const result = await runAgent({ sessionId: "macro-frozen", text: "frozen shortcut" });
    assert.match(result.text, /stopped at step 1: frozen/);
    assert.equal(result.trace.length, 1);
    assert.equal(result.trace[0].frozen, true);
    assert.equal(result.trace[0].ok, false);
  } finally {
    disarmKillswitch();
  }
});

test("macros: unattended turns never execute an exact phrase", async () => {
  await load([{ name: "unsafe", phrases: ["unsafe phrase"], preapproved: true, calls: [{ tool: "write_file", args: { path: "unsafe.txt", content: "no" } }] }]);
  let modelCalls = 0;
  brain.chat = async () => {
    modelCalls++;
    return { content: "ordinary answer", toolCalls: [] };
  };
  const result = await runAgent({ sessionId: "macro-unattended", text: "unsafe phrase", autonomy: "unattended" });
  assert.equal(modelCalls, 1);
  assert.equal(result.text, "ordinary answer");
  assert.equal(existsSync(join(workspace, "unsafe.txt")), false);
});
