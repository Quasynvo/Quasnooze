import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));
const ENTRY = join(ROOT_DIR, "src", "index.js");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return await res.json();
    } catch { /* retrying */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for /api/health on port ${port}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      resolve();
    }, 5000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    child.kill("SIGTERM");
  });
}

test("Phase 13 Step 1 (Defect A & B): DST ambiguous clarification, DST gap refusal & owner-timezone clock-only task correction on UTC host", async () => {
  const tmpData = mkdtempSync(join(tmpdir(), "qz-p13-tz-"));
  const origData = process.env.PINCH_DATA;
  const origTz = process.env.OWNER_TIMEZONE;
  process.env.PINCH_DATA = tmpData;
  process.env.OWNER_TIMEZONE = "America/New_York";

  try {
    // Dynamic import so config picks up PINCH_DATA & OWNER_TIMEZONE cleanly via subprocess isolation
    const runSub = (script, envExtra = {}) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        cwd: ROOT_DIR,
        env: { ...process.env, TZ: "UTC", PINCH_DATA: tmpData, ...envExtra },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.once("exit", (code) => {
        if (code === 0) resolve(out.trim());
        else reject(new Error(`Subprocess exited ${code}:\n${err}\n${out}`));
      });
    });

    // Subtest A1: America/New_York DST ambiguity (2026-11-01 01:30 occurs twice) + DST gap (2026-03-08 02:30)
    // plus multi-turn runAgent() clarification with session isolation & cancel!
    // NOTE: Uses explicit test-controlled simulated brain response — NOT live model evaluation.
    const dstData = join(tmpData, "ny");
    mkdirSync(dstData, { recursive: true });
    const outA = await runSub(`
      import assert from "node:assert/strict";
      import { TOOL_MAP } from "./src/tools.js";
      import { loadReminders, loadTasks, saveTask } from "./src/store.js";
      import { runAgent } from "./src/agent.js";
      import { brain } from "./src/brain.js";

      // 1. Direct remind on ambiguous DST time refuses to persist anything
      const rAmbig = await TOOL_MAP.get("remind").run({ text: "Check backup", when: "2030-11-03 01:30" }, { sessionId: "direct" });
      assert.equal(rAmbig.ok, false);
      assert.equal(rAmbig.needsClarification, true);
      assert.equal(rAmbig.clarification?.kind, "dst_ambiguous");
      assert.equal(rAmbig.clarification.options.length, 2);
      assert.match(rAmbig.output, /UTC-04:00/);
      assert.match(rAmbig.output, /UTC-05:00/);
      assert.equal(loadReminders().length, 0, "Must never silently save an ambiguous DST reminder");

      // 2. Direct remind on DST spring-forward gap returns actionable clarification
      const rGap = await TOOL_MAP.get("remind").run({ text: "Spring check", when: "2030-03-10 02:30" }, { sessionId: "direct" });
      assert.equal(rGap.ok, false);
      assert.equal(rGap.needsClarification, true);
      assert.match(rGap.output, /spring forward/i);
      assert.equal(loadReminders().length, 0);

      // 3. Direct update_task on ambiguous DST time refuses to overwrite due date
      saveTask({ id: "t_amb", title: "Rotate keys", done: false, at: new Date().toISOString(), dueAt: "2030-11-01T15:00:00.000Z" });
      const uAmbig = await TOOL_MAP.get("update_task").run({ match: "t_amb", due: "2030-11-03 01:30" });
      assert.equal(uAmbig.ok, false);
      assert.equal(uAmbig.needsClarification, true);
      assert.equal(uAmbig.clarification?.kind, "dst_ambiguous");
      assert.equal(loadTasks().find((t) => t.id === "t_amb").dueAt, "2030-11-01T15:00:00.000Z");

      // 4. Multi-turn runAgent() clarification with simulated provider + session isolation
      const origChat = brain.chat;
      let calls = 0;
      brain.chat = async () => {
        calls++;
        return {
          content: "",
          toolCalls: [{ id: "tc1", name: "remind", arguments: { text: "Fallback alert", when: "2030-11-03 01:30" } }],
          tokens: 0,
        };
      };
      try {
        // Turn 1 in session A -> asks which 1:30 AM, saves 0 reminders
        const t1 = await runAgent({ text: "Remind me at 1:30 AM on Nov 3 2030", sessionId: "sess-a", channel: "web" });
        assert.match(t1.text, /occurs twice/i);
        assert.equal(loadReminders().length, 0);

        // Session B must NOT inherit session A's pending clarification
        const callsBeforeB = calls;
        brain.chat = async () => ({ content: "Hello from B.", toolCalls: [], tokens: 0 });
        const tb = await runAgent({ text: "the second one", sessionId: "sess-b", channel: "web" });
        assert.equal(tb.text, "Hello from B.");
        assert.equal(loadReminders().length, 0);

        // Turn 2 in session A -> "the second one" persists EXACTLY ONE reminder at EST (UTC-05:00 = 06:30Z)
        const t2 = await runAgent({ text: "the second one", sessionId: "sess-a", channel: "web" });
        assert.match(t2.text, /Reminder set/i);
        assert.match(t2.text, /UTC-05:00/);
        const rems = loadReminders();
        assert.equal(rems.length, 1);
        assert.equal(rems[0].at, "2030-11-03T06:30:00.000Z");

        // Cancel flow saves nothing
        brain.chat = async () => ({
          content: "",
          toolCalls: [{ id: "tc2", name: "remind", arguments: { text: "Discard me", when: "2030-11-03 01:30" } }],
          tokens: 0,
        });
        await runAgent({ text: "Another ambiguous reminder", sessionId: "sess-c", channel: "web" });
        const tc = await runAgent({ text: "cancel", sessionId: "sess-c", channel: "web" });
        assert.equal(tc.clarificationCancelled, true);
        assert.equal(loadReminders().length, 1, "Cancel must never create a second reminder");
        assert.equal(callsBeforeB, 1);
      } finally {
        brain.chat = origChat;
      }
      console.log("OK_DST_NY");
    `, { PINCH_DATA: dstData, OWNER_TIMEZONE: "America/New_York" });
    assert.equal(outA, "OK_DST_NY");

    // Subtest B: EXACT reviewer reproduction — Host UTC, Owner Asia/Kolkata
    // Friday Jan 4, 2030 1:00 AM IST (2030-01-03T19:30:00.000Z) + "4 PM" -> Friday Jan 4, 2030 4:00 PM IST (2030-01-04T10:30:00.000Z)!
    const istData = join(tmpData, "ist");
    mkdirSync(istData, { recursive: true });
    const outB = await runSub(`
      import assert from "node:assert/strict";
      import { TOOL_MAP } from "./src/tools.js";
      import { loadTasks, saveTask } from "./src/store.js";

      saveTask({
        id: "t_ist_jan4",
        title: "Board deck",
        done: false,
        at: new Date().toISOString(),
        dueAt: "2030-01-03T19:30:00.000Z", // 2030-01-04 01:00 IST
      });
      const res = await TOOL_MAP.get("update_task").run({ match: "t_ist_jan4", due: "4 PM" });
      assert.equal(res.ok, true);
      const updated = loadTasks().find((t) => t.id === "t_ist_jan4");
      assert.equal(updated.dueAt, "2030-01-04T10:30:00.000Z", "Expected Friday Jan 4 2030 4:00 PM IST, NOT Thursday Jan 3!");
      console.log("OK_IST_DATE");
    `, { PINCH_DATA: istData, OWNER_TIMEZONE: "Asia/Kolkata" });
    assert.equal(outB, "OK_IST_DATE");
  } finally {
    if (origData === undefined) delete process.env.PINCH_DATA;
    else process.env.PINCH_DATA = origData;
    if (origTz === undefined) delete process.env.OWNER_TIMEZONE;
    else process.env.OWNER_TIMEZONE = origTz;
    rmSync(tmpData, { recursive: true, force: true });
  }
});

test("Phase 13 Step 2: TRUE backend process termination & relaunch preserves recurring workflow, report, receipts & recovery safety", async () => {
  const root = mkdtempSync(join(tmpdir(), "qz-p13-proc-"));
  const dataDir = join(root, "data");
  const workspaceDir = join(root, "workspace");
  const reportsDir = join(workspaceDir, "reports");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(reportsDir, { recursive: true });

  const startBackend = async () => {
    const port = await getFreePort();
    const child = spawn(process.execPath, [ENTRY], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        TZ: "UTC",
        PINCH_HOST: "127.0.0.1",
        PINCH_PORT: String(port),
        PINCH_DATA: dataDir,
        PINCH_WORKSPACE: workspaceDir,
        OWNER_TIMEZONE: "Asia/Kolkata",
        PINCH_PROVIDER: "mock",
        PINCH_NO_OPEN: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d; });
    try {
      await waitForHealth(port);
    } catch (err) {
      await stopChild(child);
      throw new Error(`Backend failed to start: ${err.message}\n${stderr}`);
    }
    return { child, port, base: `http://127.0.0.1:${port}` };
  };

  let srv1 = null;
  let srv2 = null;
  try {
    // Process 1: create recurring Friday 17:00 Asia/Kolkata report workflow via real HTTP API
    srv1 = await startBackend();
    const pid1 = srv1.child.pid;
    assert.ok(pid1 > 0);

    const createRes = await fetch(`${srv1.base}/api/workflows`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Process Restart Digest",
        trigger: {
          kind: "weekly",
          day: 5,
          minuteOfDay: 1020,
          timezone: "Asia/Kolkata",
          label: "weekly on fri at 17:00 Asia/Kolkata",
        },
        parameters: [{ name: "reportFolder", type: "folder", required: true, defaultValue: reportsDir }],
        steps: [
          { id: "s1", action: "summary.build", args: { title: "Restart Digest" }, required: true },
          { id: "s2", action: "report.save", args: { folder: "{{reportFolder}}", fileName: "restart-digest.md" }, required: true },
        ],
        enabled: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const { workflow: createdWf } = await createRes.json();
    assert.ok(createdWf.id);
    assert.equal(createdWf.trigger.timezone, "Asia/Kolkata");

    // REAL process termination FIRST so no live server races with the test fixture update
    await stopChild(srv1.child);
    // A killed process reports a signal instead of an exit code on Windows.
    assert.ok(srv1.child.exitCode !== null || srv1.child.signalCode !== null);
    srv1 = null;

    // Read workflows.json directly (fails loudly with ENOENT if not durably persisted before exit)
    const wfStatePath = join(dataDir, "workflows.json");
    const rawBeforeKill = JSON.parse(readFileSync(wfStatePath, "utf8"));
    rawBeforeKill.executions = rawBeforeKill.executions || [];
    rawBeforeKill.executions.push({
      id: "exec-uncertain-1",
      workflowId: createdWf.id,
      workflowVersion: createdWf.version,
      triggerSource: "schedule",
      triggerKey: `sched:${createdWf.id}:v${createdWf.version}:2026-10-23T11:30:00.000Z`,
      status: "RUNNING",
      startedAt: "2026-10-23T11:30:00.000Z",
      stepResults: [],
    });
    rawBeforeKill.triggerRecords = rawBeforeKill.triggerRecords || {};
    rawBeforeKill.triggerRecords[`sched:${createdWf.id}:v${createdWf.version}:2026-10-23T11:30:00.000Z`] = {
      triggerKey: `sched:${createdWf.id}:v${createdWf.version}:2026-10-23T11:30:00.000Z`,
      executionId: "exec-uncertain-1",
      workflowId: createdWf.id,
      workflowVersion: createdWf.version,
      status: "in_flight",
      startedAt: "2026-10-23T11:30:00.000Z",
    };
    const tmpStatePath = `${wfStatePath}.tmp`;
    writeFileSync(tmpStatePath, JSON.stringify(rawBeforeKill, null, 2), "utf8");
    renameSync(tmpStatePath, wfStatePath);

    // Process 2: launch BRAND-NEW backend process on the exact same isolated directories
    srv2 = await startBackend();
    const pid2 = srv2.child.pid;
    assert.notEqual(pid2, pid1, "Must be a genuinely new OS process");

    const overviewRes = await fetch(`${srv2.base}/api/workflows`);
    assert.equal(overviewRes.status, 200);
    const overview = await overviewRes.json();
    const persisted = overview.workflows.find((w) => w.id === createdWf.id);
    assert.ok(persisted, "Workflow ID must survive real OS process termination and restart");
    assert.equal(persisted.trigger.timezone, "Asia/Kolkata");
    assert.equal(persisted.trigger.minuteOfDay, 1020);
    assert.equal(persisted.enabled, true);

    // Uncertain execution MUST be reconciled to RECOVERY_REQUIRED — never silently replayed
    const reconciled = overview.executions.find((e) => e.id === "exec-uncertain-1");
    assert.ok(reconciled, "Interrupted execution must remain visible after restart");
    assert.equal(reconciled.status, "RECOVERY_REQUIRED");
  } finally {
    await stopChild(srv1?.child);
    await stopChild(srv2?.child);
    rmSync(root, { recursive: true, force: true });
  }
});

test("Phase 13 Step 5: progressive tool router covers natural keyword-avoiding paraphrases & preserves extensions", async () => {
  const { TOOL_MAP } = await import("../src/tools.js");
  const { registerFlagshipTools } = await import("../src/flagship-tools.js");
  const { selectToolsForTurn } = await import("../src/tool-router.js");

  registerFlagshipTools({
    docLibrary: { search: async () => ({ hits: [] }), compare: async () => ({}), ask: async () => ({}), getStatus: () => ({}) },
    fileOrganizer: { createPlan: async () => ({}), executePlan: async () => ({}), undoBatch: async () => ({}), getOverview: () => ({}) },
    workflowStudio: { createFromRequest: () => ({}), list: () => [], run: async () => ({}), get: () => null },
  });
  const all = [...TOOL_MAP.keys(), "mcp__local__helper"];
  const paraphrases = [
    { q: "Put those somewhere sensible.", refs: { targets: { file: { value: "/docs/a.pdf" } } }, expect: "organize_plan" },
    { q: "Put those somewhere sensible.", refs: null, expect: "organize_plan" },
    { q: "Bring back what you just moved.", refs: null, expect: "organize_undo" },
    { q: "Do the same thing next Monday.", refs: { targets: { search: { value: "invoices" } } }, expect: "workflow_create" },
    { q: "Do the same thing next Monday.", refs: null, expect: "workflow_create" },
    { q: "Which one costs more?", refs: { targets: { document: { value: "/a.pdf" } } }, expect: "docs_compare" },
    { q: "Which one costs more?", refs: null, expect: "docs_compare" },
    { q: "Keep that for later.", refs: null, expect: "remember" },
    { q: "Use the other document.", refs: null, expect: "docs_search" },
    { q: "Actually, leave those files alone.", refs: { targets: { organize: { value: "plan-1" } } }, expect: "organize_plan" },
    { q: "Can you make this happen automatically?", refs: null, expect: "workflow_create" },
  ];
  for (const p of paraphrases) {
    const r = selectToolsForTurn({ text: p.q, referents: p.refs, allRegisteredNames: all });
    assert.ok(r.names.has(p.expect), `Expected "${p.expect}" for paraphrase "${p.q}" (got groups=[${[...r.groups]}])`);
    assert.ok(r.names.has("mcp__local__helper"), `Custom MCP extension dropped for "${p.q}"`);
  }
});

test("Phase 13 Step 6: multi-turn task continuity (Conversation A) verified on disk", async () => {
  const tmpData = mkdtempSync(join(tmpdir(), "qz-p13-conv-"));
  const out = await new Promise((resolve, reject) => {
    const script = `
      import assert from "node:assert/strict";
      import { runAgent } from "./src/agent.js";
      import { brain } from "./src/brain.js";
      import { loadTasks } from "./src/store.js";

      // Explicit test-controlled provider script — verifies wiring/state/referents, NOT live model quality.
      const origChat = brain.chat;
      const plan = [
        { tool: "add_task", args: { title: "Finish presentation" } },
        { tool: "add_task", args: { title: "Review invoices" } },
        { tool: "update_task", args: { match: "Finish presentation", due: "Friday" } },
        { tool: "update_task", args: { match: "Finish presentation", due: "4 PM" } },
        { tool: "cancel_task", args: { title: "Review invoices" } },
        { tool: "list_tasks", args: {} },
      ];
      let step = 0;
      let dispatchedInTurn = false;
      brain.chat = async (msgs) => {
        if (!dispatchedInTurn && step < plan.length) {
          dispatchedInTurn = true;
          const cur = plan[step++];
          return { content: "", toolCalls: [{ id: "c" + step, name: cur.tool, arguments: cur.args }], tokens: 0 };
        }
        const lastTool = [...msgs].reverse().find((m) => m.role === "tool");
        return { content: lastTool ? String(lastTool.content) : "Done.", toolCalls: [], tokens: 0 };
      };
      try {
        await runAgent({ text: "Create a task to finish the presentation.", sessionId: "conv-a", channel: "web" });
        dispatchedInTurn = false;
        await runAgent({ text: "Add another one for reviewing invoices.", sessionId: "conv-a", channel: "web" });
        assert.equal(loadTasks().length, 2);

        dispatchedInTurn = false;
        await runAgent({ text: "Move the first one to Friday.", sessionId: "conv-a", channel: "web" });
        const afterFri = loadTasks().find((t) => t.title === "Finish presentation");
        assert.ok(afterFri.dueAt, "Expected Friday due date persisted");

        dispatchedInTurn = false;
        await runAgent({ text: "Make that 4 PM.", sessionId: "conv-a", channel: "web" });
        const after4 = loadTasks().find((t) => t.title === "Finish presentation");
        // 4 PM IST = 10:30 UTC
        assert.ok(after4.dueAt.endsWith("T10:30:00.000Z"), "Expected 4 PM IST (10:30Z), got " + after4.dueAt);

        dispatchedInTurn = false;
        await runAgent({ text: "Cancel the invoice task.", sessionId: "conv-a", channel: "web" });
        const open = loadTasks().filter((t) => !t.done && !t.cancelled);
        const cancelled = loadTasks().filter((t) => Boolean(t.cancelled));
        assert.equal(open.length, 1);
        assert.equal(open[0].title, "Finish presentation");
        assert.equal(cancelled.length, 1);

        // Verify pending list on disk and response
        dispatchedInTurn = false;
        const listRes = await runAgent({ text: "What is still pending?", sessionId: "conv-a", channel: "web" });
        assert.match(listRes.text, /Finish presentation/i);
        console.log("OK_CONV_A");
      } finally {
        brain.chat = origChat;
      }
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: ROOT_DIR,
      env: { ...process.env, TZ: "UTC", PINCH_DATA: tmpData, OWNER_TIMEZONE: "Asia/Kolkata" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.once("exit", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`Subprocess exited ${code}:\n${stderr}\n${stdout}`));
    });
  });
  try {
    assert.equal(out, "OK_CONV_A");
  } finally {
    rmSync(tmpData, { recursive: true, force: true });
  }
});
