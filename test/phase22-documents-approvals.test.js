/**
 * test/phase22-documents-approvals.test.js — Phase 22 verification:
 *   - Step 0: Strict boolean validation + required session ownership on /api/approve
 *             + caller verification across index.html, voice-chat.js, and cosmic.js
 *   - Step 5: Version family grouping & explicitVersion vs "final" label honesty
 *   - Step 6: Grounded ask() evidenceState (SUPPORTED, CONFLICTING, INSUFFICIENT_EVIDENCE)
 *   - Step 7: parseMoneyToken() & currency-separated compare() numericDeltas
 *   - Step 9/10/11: External modification staleness, reindex recovery & immediate revocation
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDocumentLibrary, parseMoneyToken, versionFamilyOf } from "../src/document-library.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function pickFreePort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  return port;
}

test("Phase 22 Step 0: all browser approval callers pass sessionId to /api/approve", () => {
  const idx = fs.readFileSync(path.join(REPO_ROOT, "public/index.html"), "utf8");
  const voice = fs.readFileSync(path.join(REPO_ROOT, "public/voice-chat.js"), "utf8");
  const cosmic = fs.readFileSync(path.join(REPO_ROOT, "public/cosmic.js"), "utf8");
  assert.match(idx, /fetch\("\/api\/approve",[\s\S]*?sessionId:\s*store\.sessionId/);
  assert.match(voice, /fetch\("\/api\/approve",[\s\S]*?sessionId,\s*allowed/);
  assert.match(cosmic, /api\("\/api\/approve",\s*\{\s*id:\s*target\.id,\s*sessionId:\s*session,\s*allowed:\s*false\s*\}\)/);
  assert.match(cosmic, /\{\s*id:\s*target\.id,\s*sessionId:\s*session,\s*allowed\s*\}/);
});

test("Phase 22 Step 0: /api/approve enforces strict boolean allowed and required matching sessionId without consuming on invalid calls", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p22-app-d-"));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p22-app-w-"));
  fs.writeFileSync(path.join(wsDir, "target.txt"), "ORIGINAL");

  const simOllama = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const last = msgs[msgs.length - 1] || {};
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      if (last.role === "tool") {
        res.end(JSON.stringify({ message: { role: "assistant", content: "Done." }, done: true }) + "\n");
        return;
      }
      res.end(JSON.stringify({
        message: {
          role: "assistant",
          content: "",
          tool_calls: [{ function: { name: "move_path", arguments: { operations: [{ from: "target.txt", to: "moved.txt" }] } } }],
        },
        done: true,
      }) + "\n");
    });
  });
  await new Promise((r) => simOllama.listen(0, "127.0.0.1", r));
  const simPort = simOllama.address().port;
  const port = await pickFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["src/index.js"], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      QUASNOOZE_HOST: "127.0.0.1",
      QUASNOOZE_PORT: String(port),
      QUASNOOZE_DATA: dataDir,
      QUASNOOZE_WORKSPACE: wsDir,
      QUASNOOZE_KEY: "",
      PINCH_KEY: "",
      LLM_PROVIDER: "ollama",
      OLLAMA_URL: `http://127.0.0.1:${simPort}`,
      OLLAMA_MODEL: "controlled-p22",
      TELEGRAM_TOKEN: "",
      DISCORD_TOKEN: "",
    },
    stdio: "pipe",
  });

  try {
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* retry */ }
      await new Promise((r) => setTimeout(r, 100));
    }

    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "owner-p22", text: "Move target.txt" }),
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let approvalId = null;
    const readerDone = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (!approvalId) {
          for (const block of buf.split("\n\n")) {
            if (!block.includes("event: step")) continue;
            const m = /^data: (.+)$/m.exec(block);
            if (!m) continue;
            const d = JSON.parse(m[1]);
            if (d.type === "approval" && d.id) approvalId = d.id;
          }
        }
      }
    })();
    for (let i = 0; i < 100 && !approvalId; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(approvalId, "expected real pending approval ID");

    const postApprove = (payload) =>
      fetch(`${base}/api/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

    // Malformed / non-boolean `allowed` MUST return 400 and NOT consume the pending approval.
    for (const bad of [
      { id: approvalId, sessionId: "owner-p22" },
      { id: approvalId, sessionId: "owner-p22", allowed: "false" },
      { id: approvalId, sessionId: "owner-p22", allowed: "true" },
      { id: approvalId, sessionId: "owner-p22", allowed: 1 },
      { id: approvalId, sessionId: "owner-p22", allowed: null },
    ]) {
      assert.equal((await postApprove(bad)).status, 400);
    }

    // Missing sessionId & wrong sessionId MUST return 404 and NOT consume the pending approval.
    assert.equal((await postApprove({ id: approvalId, allowed: true })).status, 404);
    assert.equal((await postApprove({ id: approvalId, sessionId: "", allowed: true })).status, 404);
    assert.equal((await postApprove({ id: approvalId, sessionId: "other-session", allowed: true })).status, 404);
    assert.equal(fs.existsSync(path.join(wsDir, "target.txt")), true);
    assert.equal(fs.existsSync(path.join(wsDir, "moved.txt")), false);

    // Valid matching session + strict boolean MUST still succeed because none of the bad calls consumed it!
    assert.equal((await postApprove({ id: approvalId, sessionId: "owner-p22", allowed: true })).status, 200);
    await readerDone;
    assert.equal(fs.existsSync(path.join(wsDir, "moved.txt")), true);
    assert.equal((await postApprove({ id: approvalId, sessionId: "owner-p22", allowed: true })).status, 404);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
    }
    await new Promise((r) => simOllama.close(r));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test("Phase 22 Steps 5/6/7/9/10: version families, money parsing, currency guard, evidenceState, staleness & revocation", async () => {
  // Version families: "final" & "final-revised" group with v1/v2/dated variants; explicitVersion is null for "final".
  const fBase = versionFamilyOf("proposal.md");
  const fV1 = versionFamilyOf("proposal-v1.md");
  const fV2 = versionFamilyOf("proposal-v2.md");
  const fFinal = versionFamilyOf("proposal-final.md");
  const fFinalRev = versionFamilyOf("proposal-final-revised.md");
  const fDated = versionFamilyOf("proposal-2026-12-15.md");
  for (const f of [fV1, fV2, fFinal, fFinalRev, fDated]) {
    assert.equal(f.family, fBase.family, `expected ${f.family} to match ${fBase.family}`);
  }
  assert.equal(fV1.explicitVersion, 1);
  assert.equal(fV2.explicitVersion, 2);
  assert.equal(fFinal.explicitVersion, null);
  assert.equal(fFinal.hasFinalLabel, true);

  // Money parsing: Indian grouping, lakh/crore, decimals, negatives, currency safety.
  assert.deepEqual(parseMoneyToken("₹1,25,000"), { currency: "INR", amount: 125000, raw: "₹1,25,000" });
  assert.deepEqual(parseMoneyToken("1.2 lakh"), { currency: "INR", amount: 120000, raw: "1.2 lakh" });
  assert.deepEqual(parseMoneyToken("$1,200.50"), { currency: "USD", amount: 1200.5, raw: "$1,200.50" });
  assert.deepEqual(parseMoneyToken("-₹250.50"), { currency: "INR", amount: -250.5, raw: "-₹250.50" });

  // Isolated disposable document library for Conversations A, B, C, E, F.
  const docsDir = fs.mkdtempSync(path.join(os.tmpdir(), "qz-p22-docs-"));
  try {
    const p1 = path.join(docsDir, "proposal-v1.md");
    const p2 = path.join(docsDir, "proposal-v2.md");
    const usdDoc = path.join(docsDir, "vendor-usd.md");
    fs.writeFileSync(p1, "# Alpha Project Proposal\nProposed budget: ₹1,20,000\nMilestone: beta review.\n");
    fs.writeFileSync(p2, "# Alpha Project Proposal\nRevised budget: ₹1,45,000\nMilestone: beta review updated.\n");
    fs.writeFileSync(usdDoc, "# Vendor Quote\nAnnual fee: $2,500\n");

    let state = null;
    const lib = createDocumentLibrary({
      loadState: () => state,
      saveState: (s) => { state = s; },
    });
    const added = await lib.addFolder({ path: docsDir, label: "Proposals" });
    await lib.reindex({ force: true });

    // Compare INR versions -> exact +25000 INR delta, no currency mismatch.
    const cmpInr = await lib.compare({ leftPath: p1, rightPath: p2 });
    assert.equal(cmpInr.numberChanges.currencyMismatch, false);
    assert.deepEqual(cmpInr.numberChanges.numericDeltas, [{ currency: "INR", left: 120000, right: 145000, delta: 25000 }]);

    // Compare INR vs USD -> currencyMismatch true, NEVER silently subtracted!
    const cmpMix = await lib.compare({ leftPath: p1, rightPath: usdDoc });
    assert.equal(cmpMix.numberChanges.currencyMismatch, true);
    assert.deepEqual(cmpMix.numberChanges.numericDeltas, []);

    // Ask about conflicting budget -> evidenceState CONFLICTING.
    const ansConflict = await lib.ask({ question: "Alpha Project Proposal budget" });
    assert.equal(ansConflict.evidenceState, "CONFLICTING");
    assert.ok(ansConflict.citations.length >= 1);

    // Ask about non-existent delivery date -> evidenceState INSUFFICIENT_EVIDENCE (no hallucination!).
    const ansMissing = await lib.ask({ question: "unicorn launch quantum telemetry date" });
    assert.equal(ansMissing.grounded, false);
    assert.equal(ansMissing.evidenceState, "INSUFFICIENT_EVIDENCE");
    assert.equal(ansMissing.citations.length, 0);

    // Ask about single non-conflicting doc -> evidenceState SUPPORTED.
    const ansUsd = await lib.ask({ question: "Vendor Quote annual fee" });
    assert.equal(ansUsd.evidenceState, "SUPPORTED");
    assert.equal(ansUsd.grounded, true);

    // External modification -> preview detects stale: true; reindex updates digest cleanly.
    fs.writeFileSync(p2, "# Alpha Project Proposal\nRevised budget: ₹1,60,000\nMilestone: beta review updated.\n");
    const prevStale = await lib.preview({ path: p2, start: 1, end: 20 });
    assert.equal(prevStale.stale, true);
    await lib.reindex({ force: false });
    const cmpAfter = await lib.compare({ leftPath: p1, rightPath: p2 });
    assert.deepEqual(cmpAfter.numberChanges.numericDeltas, [{ currency: "INR", left: 120000, right: 160000, delta: 40000 }]);

    // Immediate permission revocation -> removed doc disappears immediately from search & ask.
    lib.removeFolder(added.id || added.folder?.id || lib.getState().folders[0].id);
    const afterRevoke = await lib.ask({ question: "Alpha Project Proposal budget" });
    assert.equal(afterRevoke.evidenceState, "INSUFFICIENT_EVIDENCE");
    assert.equal(afterRevoke.citations.length, 0);
  } finally {
    fs.rmSync(docsDir, { recursive: true, force: true });
  }
});
