import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function runSubprocess(script, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: ROOT_DIR,
      env: { ...process.env, TZ: "UTC", ...envExtra },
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
}

test("Phase 14 Step 0: strict ISO-offset calendar validation & past clock-only update refusal across remind and update_task", async () => {
  const tmpData = mkdtempSync(join(tmpdir(), "qz-p14-date-"));
  try {
    const out = await runSubprocess(`
      import assert from "node:assert/strict";
      import { parseWhen, parseStrictIsoOffset } from "./src/timeparse.js";
      import { TOOL_MAP } from "./src/tools.js";
      import { loadReminders, loadTasks, saveTask } from "./src/store.js";

      const ref = new Date("2026-12-26T12:00:00.000Z");

      // Strict Gregorian + offset validation (never silently rolls over)
      assert.equal(parseWhen("2030-02-29T10:00Z", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2030-04-31T09:00+05:30", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2030-02-29 10:00", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2100-02-29T10:00Z", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2030-01-10T10:00+15:00", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2030-01-10T10:00-13:00", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2030-01-10T24:00Z", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2030-01-10T10:60Z", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2030-01-10T10:00:60Z", ref, { timeZone: "Asia/Kolkata" }), null);
      assert.equal(parseWhen("2020-01-01T10:00Z", ref, { timeZone: "Asia/Kolkata" }), null);

      // Valid leap day & explicit UTC/civil offsets succeed
      assert.equal(parseWhen("2032-02-29T10:00Z", ref, { timeZone: "Asia/Kolkata" }).at.toISOString(), "2032-02-29T10:00:00.000Z");
      assert.equal(parseWhen("2030-04-30T09:00+05:30", ref, { timeZone: "Asia/Kolkata" }).at.toISOString(), "2030-04-30T03:30:00.000Z");
      assert.equal(parseWhen("2030-01-10T10:00+14:00", ref, { timeZone: "Asia/Kolkata" }).at.toISOString(), "2030-01-09T20:00:00.000Z");
      assert.equal(parseWhen("2030-01-10T10:00-12:00", ref, { timeZone: "Asia/Kolkata" }).at.toISOString(), "2030-01-10T22:00:00.000Z");
      assert.equal(parseStrictIsoOffset("2030-02-29T10:00Z").reason, "invalid_date");
      assert.equal(parseStrictIsoOffset("2030-01-10T10:00+15:00").reason, "invalid_offset");

      // Production remind rejects impossible ISO-offset dates and persists zero records
      const rBad1 = await TOOL_MAP.get("remind").run({ text: "Bad feb", when: "2030-02-29T10:00Z" });
      const rBad2 = await TOOL_MAP.get("remind").run({ text: "Bad apr", when: "2030-04-31T09:00+05:30" });
      assert.equal(rBad1.ok, false);
      assert.equal(rBad2.ok, false);
      assert.equal(loadReminders().length, 0);

      // Production update_task rejects impossible ISO-offset date without mutating existing task
      saveTask({ id: "t_orig", title: "Keep me", done: false, at: new Date().toISOString(), dueAt: "2030-05-01T10:00:00.000Z" });
      const uBad = await TOOL_MAP.get("update_task").run({ match: "t_orig", due: "2030-04-31T09:00+05:30" });
      assert.equal(uBad.ok, false);
      assert.equal(loadTasks().find((t) => t.id === "t_orig").dueAt, "2030-05-01T10:00:00.000Z");

      // Clock-only update where requested time has already passed on the task's due date asks instead of moving to tomorrow
      const oneHourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
      saveTask({ id: "t_past_clock", title: "Same-day task", done: false, at: new Date().toISOString(), dueAt: oneHourAgo });
      const uPast = await TOOL_MAP.get("update_task").run({ match: "t_past_clock", due: "00:01" });
      assert.equal(uPast.ok, false);
      assert.equal(uPast.needsClarification, true);
      assert.match(uPast.output, /already passed/i);
      assert.equal(loadTasks().find((t) => t.id === "t_past_clock").dueAt, oneHourAgo);

      console.log("OK_STEP0");
    `, { PINCH_DATA: tmpData, OWNER_TIMEZONE: "Asia/Kolkata" });
    assert.equal(out, "OK_STEP0");
  } finally {
    rmSync(tmpData, { recursive: true, force: true });
  }
});

test("Phase 14 Step 1: full 3-Friday recurring workflow across REAL OS process restart with injectable internal clock (no HTTP clock endpoint)", async () => {
  const root = mkdtempSync(join(tmpdir(), "qz-p14-3fri-proc-"));
  const dataDir = join(root, "data");
  const docsDir = join(root, "docs");
  const reportsDir = join(root, "reports");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  mkdirSync(reportsDir, { recursive: true });

  const docPath = join(docsDir, "notes.md");
  writeFileSync(docPath, "# Weekly Notes\nProcess-1 week 1 milestone complete.\n", "utf8");

  const makeWorkerScript = (phase) => `
    import assert from "node:assert/strict";
    import { createHash } from "node:crypto";
    import { readFileSync, writeFileSync, readdirSync } from "node:fs";
    import { join } from "node:path";
    import { createDocumentLibrary } from "./src/document-library.js";
    import { createWorkflowEngine } from "./src/workflows.js";

    const dataDir = process.env.PINCH_DATA;
    const docsDir = ${JSON.stringify(docsDir)};
    const reportsDir = ${JSON.stringify(reportsDir)};
    const stateFile = join(dataDir, "workflows.json");
    const docStateFile = join(dataDir, "doc-library.json");
    const sha = (b) => createHash("sha256").update(b).digest("hex");

    const loadJson = (p, fallback) => {
      try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; }
    };
    const saveJson = (p, data) => writeFileSync(p, JSON.stringify(data, null, 2), "utf8");

    const docLib = createDocumentLibrary({
      loadState: () => loadJson(docStateFile, { folders: [], paused: false, lastIndexedAt: null }),
      saveState: (n) => saveJson(docStateFile, n),
    });
    if (${JSON.stringify(phase)} === "proc1") {
      await docLib.addFolder({ path: docsDir, label: "Docs" });
    }
    await docLib.reindex();

    const engine = createWorkflowEngine({
      loadState: () => loadJson(stateFile, { workflows: [], executions: [], triggerRecords: {} }),
      saveState: (n) => saveJson(stateFile, n),
      services: {
        docSearch: (args) => docLib.search(args),
        isApprovedFolder: () => process.env.ALLOW_REPORTS !== "0",
      },
    });

    if (${JSON.stringify(phase)} === "proc1") {
      const wf = engine.createWorkflow({
        name: "Weekly Summary",
        trigger: { kind: "weekly", day: 5, minuteOfDay: 1020, timezone: "Asia/Kolkata", label: "weekly on fri at 17:00 Asia/Kolkata" },
        parameters: [{ name: "reportFolder", type: "folder", required: true, defaultValue: reportsDir }],
        steps: [
          { id: "s1", action: "docs.search", args: { query: "milestone", dateRange: "last seven days" }, required: false },
          { id: "s2", action: "summary.build", args: { title: "Weekly Summary" }, required: true },
          { id: "s3", action: "report.save", args: { folder: "{{reportFolder}}", fileName: "weekly-summary.md" }, required: true },
        ],
        enabled: true,
      }, { nowMs: Date.parse("2026-10-29T04:00:00.000Z") });
      const r1 = await engine.runDueWorkflows({ now: new Date("2026-10-30T11:30:00.000Z") });
      assert.equal(r1.length, 1);
      assert.equal(r1[0].status, "VERIFIED");
      console.log(JSON.stringify({ pid: process.pid, wfId: wf.id }));
    } else if (${JSON.stringify(phase)} === "proc2") {
      const wf = engine.getOverview().workflows[0];
      assert.ok(wf, "Workflow must persist into brand-new OS process");
      const r2 = await engine.runDueWorkflows({ now: new Date("2026-11-06T11:30:00.000Z") });
      assert.equal(r2.length, 1);
      assert.equal(r2[0].status, "VERIFIED");

      const r3 = await engine.runDueWorkflows({ now: new Date("2026-11-13T11:30:00.000Z") });
      assert.equal(r3.length, 1);
      assert.equal(r3[0].status, "VERIFIED");

      // Force duplicate attempt on Friday 3
      const st = loadJson(stateFile, {});
      st.workflows.find((w) => w.id === wf.id).nextRunAt = "2026-11-13T11:30:00.000Z";
      saveJson(stateFile, st);
      const dup = await engine.runDueWorkflows({ now: new Date("2026-11-13T11:31:00.000Z") });
      assert.equal(dup[0].status, "duplicate");
      assert.equal(dup[0].skipped, true);

      const files = readdirSync(reportsDir).sort();
      assert.deepEqual(files, [
        "weekly-summary-2026-10-30-1700.md",
        "weekly-summary-2026-11-06-1700.md",
        "weekly-summary-2026-11-13-1700.md",
      ]);

      // Verify all 3 receipts match disk hashes
      const execs = engine.getOverview().executions.filter((e) => e.workflowId === wf.id);
      assert.equal(execs.length, 3);
      for (const fname of files) {
        const full = join(reportsDir, fname);
        const buf = readFileSync(full);
        const hit = execs.find((ex) => ex.stepResults.some((sr) => sr.action === "report.save" && sr.data?.fileName === fname));
        assert.ok(hit, "Missing receipt for " + fname);
        const sr = hit.stepResults.find((s) => s.action === "report.save");
        assert.equal(sr.data.bytes, buf.byteLength);
        assert.equal(sr.data.sha256, sha(buf));
        assert.equal(sr.data.fsynced, true);
        assert.equal(sr.data.verified, true);
      }

      // Verify revoked folder permission on Friday 4 refuses honestly
      process.env.ALLOW_REPORTS = "0";
      const r4 = await engine.runDueWorkflows({ now: new Date("2026-11-20T11:30:00.000Z") });
      assert.equal(r4[0].verified, false);
      assert.equal(readdirSync(reportsDir).length, 3);
      console.log(JSON.stringify({ pid: process.pid, wfId: wf.id }));
    }
  `;

  try {
    // Process 1: create workflow + execute Friday 1
    const out1 = JSON.parse(await runSubprocess(makeWorkerScript("proc1"), { PINCH_DATA: dataDir, OWNER_TIMEZONE: "Asia/Kolkata" }));
    const f1Path = join(reportsDir, "weekly-summary-2026-10-30-1700.md");
    const f1Buf = readFileSync(f1Path);

    // Modify source document AFTER Process 1 exited
    writeFileSync(docPath, "# Weekly Notes\nProcess-2 week 2 milestone updated.\n", "utf8");
    const mtime2 = new Date("2026-11-05T10:00:00.000Z");
    utimesSync(docPath, mtime2, mtime2);

    // Process 2 (distinct OS PID): execute Friday 2, Friday 3, dup check, revoked check
    const out2 = JSON.parse(await runSubprocess(makeWorkerScript("proc2"), { PINCH_DATA: dataDir, OWNER_TIMEZONE: "Asia/Kolkata" }));
    assert.notEqual(out2.pid, out1.pid);
    assert.equal(out2.wfId, out1.wfId);
    assert.deepEqual(readFileSync(f1Path), f1Buf, "Friday 1 report must stay byte-identical across OS process restart");
    assert.equal(readdirSync(reportsDir).length, 3);
    assert.equal(sha256(readFileSync(f1Path)), sha256(f1Buf));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Phase 14 Step 4: scripts/validate-windows.js emits honest structured report with strict statuses", async () => {
  const out = mkdtempSync(join(tmpdir(), "qz-p14-winval-"));
  try {
    const jsonPath = join(out, "win-val.json");
    const mdPath = join(out, "win-val.md");
    const child = spawn(process.execPath, ["scripts/validate-windows.js", "--out", jsonPath, "--markdown", mdPath], {
      cwd: ROOT_DIR,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const code = await new Promise((resolve) => child.once("exit", resolve));
    assert.equal(code, 0);
    const rep = JSON.parse(readFileSync(jsonPath, "utf8"));
    assert.equal(rep.schemaVersion, 1);
    assert.equal(rep.productionReady, false);
    assert.ok(Array.isArray(rep.checks) && rep.checks.length >= 6);
    const allowed = new Set(["PASS", "FAIL", "BLOCKED", "PARTIAL", "NOT_RUN"]);
    for (const c of rep.checks) {
      assert.ok(allowed.has(c.status), `Unexpected status ${c.status} for ${c.id}`);
    }
    assert.ok(readFileSync(mdPath, "utf8").length > 0);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
