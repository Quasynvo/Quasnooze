import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertLoopbackEvalUrl,
  localEvalFetch,
  serializeEvaluationReport,
} from "../scripts/eval-http.js";
import { createDocumentLibrary } from "../src/document-library.js";

test("eval-http enforces strict loopback URLs, path containment, allowedFields, maxBytes, and redirect:error", async () => {
  // Valid loopback URLs
  assert.equal(assertLoopbackEvalUrl("http://127.0.0.1:11434").hostname, "127.0.0.1");
  assert.equal(assertLoopbackEvalUrl("http://localhost:8080").hostname, "localhost");
  assert.equal(assertLoopbackEvalUrl("http://[::1]:11434").hostname, "[::1]");

  // Rejected URLs
  assert.throws(() => assertLoopbackEvalUrl("https://example.com"), /non-loopback/);
  assert.throws(() => assertLoopbackEvalUrl("http://user:pass@127.0.0.1:11434"), /credentials/);
  assert.throws(() => assertLoopbackEvalUrl("file:///etc/passwd"), /non-HTTP/);

  let lastBody = null;
  const server = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "https://example.com/leak" });
      res.end();
      return;
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      lastBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Reject scheme-relative path override
    await assert.rejects(() => localEvalFetch(baseUrl, "//example.com/steal"), /non-relative/);

    // Enforce allowedFields allowlist (strips unauthorized keys)
    const okRes = await localEvalFetch(baseUrl, "/api/chat", {
      method: "POST",
      body: { text: "hello", sessionId: "eval-1", authorization: "Bearer SECRET", extra: "drop-me" },
      allowedFields: ["text", "sessionId"],
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(lastBody, { text: "hello", sessionId: "eval-1" });

    // Enforce payload byte limit
    await assert.rejects(
      () => localEvalFetch(baseUrl, "/api/chat", { method: "POST", body: { text: "a".repeat(200) }, maxBytes: 64 }),
      /exceeds 64 bytes/,
    );

    // Block redirects off loopback
    await assert.rejects(() => localEvalFetch(baseUrl, "/redirect"), TypeError);
  } finally {
    server.close();
  }
});

test("serializeEvaluationReport strips secret-named fields while preserving evaluation outputs", () => {
  const out = JSON.parse(serializeEvaluationReport({
    status: "PASS",
    summary: { passed: 3, total: 3, ttftP50Ms: 120 },
    nested: {
      responseText: "Atomic JSON persistence inside LocalAppData.",
      authorization: "Bearer MUST-NOT-APPEAR",
      apiKey: "sk-MUST-NOT-APPEAR",
      cookie: "sid=MUST-NOT-APPEAR",
      password: "pw-MUST-NOT-APPEAR",
    },
    runs: [{ label: "model", access_token: "tok-DROP" }],
  }));
  assert.equal(out.status, "PASS");
  assert.equal(out.summary.passed, 3);
  assert.equal(out.nested.responseText, "Atomic JSON persistence inside LocalAppData.");
  assert.equal("authorization" in out.nested, false);
  assert.equal("apiKey" in out.nested, false);
  assert.equal("cookie" in out.nested, false);
  assert.equal("password" in out.nested, false);
  assert.equal("access_token" in out.runs[0], false);
});

test("HTML script-stripping fixture lives outside public/ and is stripped cleanly on ingest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qn-p145-doc-"));
  let store = null;
  try {
    copyFileSync(join("test-fixtures", "documents", "storage-design.html"), join(dir, "storage-design.html"));
    const lib = createDocumentLibrary({ loadState: () => store, saveState: (s) => { store = s; } });
    const folder = lib.addFolder({ path: dir, label: "fixtures" });
    assert.ok(folder?.id, "expected folder to be registered");
    await lib.reindex();
    const res = await lib.search({ query: "Atomic JSON persistence" });
    assert.ok(res.hits.length >= 1, "expected indexed HTML body text to match");
    assert.equal(res.hits[0].snippet.includes("alert(1)"), false, "script content must be stripped");
    const evalDocSrc = readFileSync(join("scripts", "evaluate-documents.js"), "utf8");
    assert.equal(evalDocSrc.includes("<script>"), false, "inline script tag removed from evaluate-documents.js");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Playwright CI tooling is exact-pinned with lockfile and workflows use npm ci", () => {
  const pkg = JSON.parse(readFileSync(join(".github", "ci-tools", "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(".github", "ci-tools", "package-lock.json"), "utf8"));
  const ver = pkg.dependencies?.["playwright-core"];
  assert.match(String(ver || ""), /^\d+\.\d+\.\d+$/, "playwright-core must be an exact semver pin");
  assert.equal(lock.packages?.["node_modules/playwright-core"]?.version, ver);
  assert.ok(String(lock.packages?.["node_modules/playwright-core"]?.integrity || "").startsWith("sha512-"));

  for (const wf of [".github/workflows/ci.yml", ".github/workflows/endurance.yml"]) {
    const src = readFileSync(wf, "utf8");
    assert.equal(src.includes("install --no-save playwright-core"), false, `${wf} must not install unpinned playwright-core`);
    assert.ok(src.includes("npm ci --prefix"), `${wf} must use npm ci`);
  }
});
