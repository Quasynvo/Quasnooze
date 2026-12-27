import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { buildActionPreview } from "../src/action-preview.js";
import { describeCall } from "../src/agent.js";
import { buildFlagshipTools } from "../src/flagship-tools.js";
import { createWorkflowEngine } from "../src/workflows.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

test("Phase 18 Step 6: workflow_control prepare() & buildActionPreview produce trustworthy reschedule/delete/pause/resume previews", () => {
  let wfState = null;
  const studio = createWorkflowEngine({
    loadState: () => wfState,
    saveState: (s) => { wfState = s; return s; },
  });
  try {
    const created = studio.createWorkflow({
      name: "Weekly Client Digest",
      trigger: "every Friday at 17:00",
      enabled: true,
      steps: [{ id: "s1", action: "tasks.list", params: {} }],
    });
    const tools = buildFlagshipTools({ workflowStudio: studio });
    const ctrl = tools.find((t) => t.name === "workflow_control");
    assert.ok(ctrl && typeof ctrl.prepare === "function");

    // Valid reschedule preview shows previous, proposed, timezone, next occurrence, decline outcome
    const reschedPrep = ctrl.prepare({ action: "reschedule", workflowId: created.id, schedule: "Move this to Monday at 5 PM." });
    assert.equal(reschedPrep.previousSchedule, "weekly on fri at 17:00");
    assert.equal(reschedPrep.proposedSchedule, "weekly on mon at 17:00");
    assert.ok(reschedPrep.nextRunAt, "reschedule preview must compute nextRunAt");
    const reschedPrev = buildActionPreview("workflow_control", { action: "reschedule", workflowId: created.id, schedule: "Move this to Monday at 5 PM." }, { preparation: reschedPrep });
    assert.equal(reschedPrev.status, "supported");
    assert.match(reschedPrev.effectSummary, /Previous schedule: weekly on fri at 17:00/);
    assert.match(reschedPrev.effectSummary, /Proposed schedule: weekly on mon at 17:00/);
    assert.match(reschedPrev.effectSummary, /Timezone:/);
    assert.match(reschedPrev.effectSummary, /Next occurrence:/);
    assert.match(reschedPrev.effectSummary, /Decline keeps/);
    assert.match(describeCall("workflow_control", { action: "reschedule", name: "Weekly Client Digest", schedule: "Monday at 5 PM" }), /reschedule workflow "Weekly Client Digest"/i);

    // Invalid/ambiguous reschedule refuses inside prepare() BEFORE prompting for approval
    assert.throws(() => ctrl.prepare({ action: "reschedule", workflowId: created.id, schedule: "Run it sometime later." }));
    assert.throws(() => ctrl.prepare({ action: "reschedule", workflowId: created.id, schedule: "Every second Tuesday." }));

    // Delete preview carries unmistakable destructive warning
    const delPrep = ctrl.prepare({ action: "delete", workflowId: created.id });
    const delPrev = buildActionPreview("workflow_control", { action: "delete", workflowId: created.id }, { preparation: delPrep });
    assert.match(delPrev.riskRationale, /DESTRUCTIVE/i);
    assert.match(delPrev.effectSummary, /Permanently delete workflow "Weekly Client Digest"/);
    assert.match(delPrev.effectSummary, /If you decline/);
    assert.match(describeCall("workflow_control", { action: "delete", name: "Weekly Client Digest" }), /permanently delete workflow/i);

    // Pause / resume previews
    const pausePrep = ctrl.prepare({ action: "pause", workflowId: created.id });
    const pausePrev = buildActionPreview("workflow_control", { action: "pause", workflowId: created.id }, { preparation: pausePrep });
    assert.match(pausePrev.effectSummary, /Pause workflow "Weekly Client Digest"/);
  } finally {
    wfState = null;
  }
});

test("Phase 18 Steps 3-8: UI markup preserves accessible approval dialog, starter prompts, friendly dates & grouped Workflow Studio menu", () => {
  const indexHtml = fs.readFileSync(path.join(REPO_ROOT, "public/index.html"), "utf8");
  assert.doesNotMatch(indexHtml, /Quasnooze want to/);
  assert.match(indexHtml, /Quasnooze wants to /);
  assert.match(indexHtml, /setAttribute\("role", "alertdialog"\)/);
  assert.match(indexHtml, /addWelcomeStarters/);
  assert.match(indexHtml, /Show my priorities for today\./);
  assert.match(indexHtml, /Compare two project documents\./);
  assert.match(indexHtml, /Organize an approved folder\./);
  assert.match(indexHtml, /Create a weekly report\./);
  assert.match(indexHtml, /Remind me tomorrow at 10 AM\./);
  assert.match(indexHtml, /function formatFriendlyWhen/);
  assert.match(indexHtml, /Copy assistant reply/);
  assert.match(indexHtml, /ev\.stopPropagation\(\)/);

  const wfJs = fs.readFileSync(path.join(REPO_ROOT, "public/workflows.js"), "utf8");
  assert.match(wfJs, /class: 'wf-more'/);
  assert.match(wfJs, /More actions for/);
  assert.match(wfJs, /text: 'Latest result'/);
  assert.match(wfJs, /text: wf\.enabled \? 'Pause' : 'Resume'/);
  const externalRefs = [...indexHtml.matchAll(/\b(?:href|src)=["'](https?:\/\/[^"']+)["']/gi)].map((m) => new URL(m[1]).hostname.toLowerCase());
  assert.equal(externalRefs.some((h) => h === "fonts.googleapis.com" || h.endsWith(".fonts.googleapis.com") || h === "fonts.gstatic.com" || h.endsWith(".fonts.gstatic.com")), false, "public/index.html must not load external Google Fonts");
});

test("Phase 18 Step 1: full real-backend controlled-provider Journey C (reject reschedule -> approve reschedule -> reject delete -> restart)", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p18-jc-d-"));
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p18-jc-w-"));

  // Controlled Ollama-compatible simulation (zero mocking of Quasnooze internal APIs)
  const simOllama = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const last = msgs[msgs.length - 1] || {};
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      if (last.role === "tool") {
        const out = String(last.content || "");
        const reply = /denied permission/i.test(out)
          ? "Cancelled. Your schedule remains unchanged."
          : out.slice(0, 180);
        res.end(JSON.stringify({ message: { role: "assistant", content: reply }, done: true }) + "\n");
        return;
      }
      const userText = String(last.content || "");
      let toolCall = null;
      if (/monday at 5 pm/i.test(userText)) {
        toolCall = { function: { name: "workflow_control", arguments: { action: "reschedule", name: "Phase 18 Approval Digest", schedule: "Move this to Monday at 5 PM." } } };
      } else if (/tuesday at 9:30 am/i.test(userText)) {
        toolCall = { function: { name: "workflow_control", arguments: { action: "reschedule", name: "Phase 18 Approval Digest", schedule: "Move this to Tuesday at 9:30 AM." } } };
      } else if (/delete/i.test(userText)) {
        toolCall = { function: { name: "workflow_control", arguments: { action: "delete", name: "Phase 18 Approval Digest" } } };
      }
      if (toolCall) {
        res.end(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [toolCall] }, done: true }) + "\n");
      } else {
        res.end(JSON.stringify({ message: { role: "assistant", content: "Understood." }, done: true }) + "\n");
      }
    });
  });
  await new Promise((r) => simOllama.listen(0, "127.0.0.1", r));
  const simPort = simOllama.address().port;

  // Pick a free backend port
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const base = `http://127.0.0.1:${port}`;

  const startBackend = () => spawn(process.execPath, ["src/index.js"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      QUASNOOZE_HOST: "127.0.0.1",
      QUASNOOZE_PORT: String(port),
      QUASNOOZE_DATA: dataDir,
      QUASNOOZE_WORKSPACE: workspaceDir,
      QUASNOOZE_KEY: "",
      PINCH_KEY: "",
      LLM_PROVIDER: "ollama",
      OLLAMA_URL: `http://127.0.0.1:${simPort}`,
      OLLAMA_MODEL: "simulated-phase18",
      TELEGRAM_TOKEN: "",
      DISCORD_TOKEN: "",
    },
    stdio: "pipe",
  });
  const waitHealth = async () => {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("backend did not start");
  };
  const stopBackend = async (c) => {
    if (!c || c.exitCode !== null) return;
    c.kill("SIGTERM");
    await new Promise((r) => c.once("exit", r));
  };

  async function runChatTurn(sessionId, message, decideApproval) {
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, text: message }),
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const events = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";
      for (const block of parts) {
        let evName = "message";
        let dataLine = "";
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) evName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine);
        events.push({ event: evName, data: payload });
        if (evName === "step" && payload?.type === "approval") {
          const allowed = await decideApproval(payload);
          const ar = await fetch(`${base}/api/approve`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: payload.id, sessionId, allowed }),
          });
          assert.equal(ar.status, 200);
        }
      }
    }
    return events;
  }

  let backend = startBackend();
  try {
    await waitHealth();
    const wfRes = await fetch(`${base}/api/workflows`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Phase 18 Approval Digest",
        trigger: "every Friday at 17:00",
        enabled: true,
        steps: [{ id: "s1", action: "tasks.list", params: {} }],
      }),
    });
    assert.equal(wfRes.status, 201);
    const wf = (await wfRes.json()).workflow;

    // 1. Request Monday 5 PM reschedule -> verify approval preview -> DENY -> Friday unchanged
    let seenResched1 = null;
    await runChatTurn("p18-jc-1", "Please reschedule Phase 18 Approval Digest to Monday at 5 PM.", async (ev) => {
      seenResched1 = ev;
      return false;
    });
    assert.ok(seenResched1, "Must emit approval event for workflow reschedule");
    assert.match(seenResched1.preview.effectSummary, /Previous schedule: weekly on fri at 17:00/);
    assert.match(seenResched1.preview.effectSummary, /Proposed schedule: weekly on mon at 17:00/);
    const afterDeny = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === wf.id);
    assert.equal(afterDeny.trigger.day, 5);
    assert.equal(afterDeny.trigger.minuteOfDay, 1020);
    assert.equal(afterDeny.version, wf.version);

    // 2. Request Tuesday 9:30 AM reschedule -> APPROVE -> verify saved schedule & nextRunAt
    let seenResched2 = null;
    await runChatTurn("p18-jc-2", "Please reschedule Phase 18 Approval Digest to Tuesday at 9:30 AM.", async (ev) => {
      seenResched2 = ev;
      return true;
    });
    assert.ok(seenResched2);
    assert.match(seenResched2.preview.effectSummary, /Proposed schedule: weekly on tue at 09:30/);
    const afterApprove = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === wf.id);
    assert.equal(afterApprove.trigger.day, 2);
    assert.equal(afterApprove.trigger.minuteOfDay, 570);
    assert.ok(afterApprove.nextRunAt, "Approved reschedule must persist nextRunAt");

    // 3. Request deletion -> verify destructive preview -> DENY -> workflow remains
    let seenDelete = null;
    await runChatTurn("p18-jc-3", "Please delete Phase 18 Approval Digest.", async (ev) => {
      seenDelete = ev;
      return false;
    });
    assert.ok(seenDelete);
    assert.match(seenDelete.preview.riskRationale, /DESTRUCTIVE/i);
    const afterDenyDel = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === wf.id);
    assert.ok(afterDenyDel, "Rejected deletion must leave workflow intact");

    // 4. Full backend restart -> verify persisted Tuesday 09:30 schedule & nextRunAt
    await stopBackend(backend);
    backend = startBackend();
    await waitHealth();
    const afterRestart = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === wf.id);
    assert.equal(afterRestart.trigger.day, 2);
    assert.equal(afterRestart.trigger.minuteOfDay, 570);
    assert.ok(afterRestart.nextRunAt);
  } finally {
    await stopBackend(backend);
    await new Promise((r) => simOllama.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});
