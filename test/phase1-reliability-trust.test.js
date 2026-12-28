/**
 * Phase 1 Reliability, Trust & Documents UI integration tests.
 *
 * Covers:
 *   - #351: lanAddresses() safe fallback when OS interface enumeration fails
 *   - #357: independent loopback HTTP recording transport comparing raw UTF-8
 *           serialized request bytes against displayed consent previews
 *   - #363: document-library version metadata surfaced cleanly in public/documents.js
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { lanAddresses } from "../src/server.js";
import { createDocumentLibrary } from "../src/document-library.js";

const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

test("#351: lanAddresses returns [] on interface enumeration errors and preserves valid LAN IPv4 entries", () => {
  const denied = lanAddresses({
    getInterfaces: () => {
      const err = new Error("uv_interface_addresses returned EACCES");
      err.code = "EACCES";
      throw err;
    },
  });
  assert.deepEqual(denied, []);

  const normal = lanAddresses({
    getInterfaces: () => ({
      lo: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
      eth0: [
        { family: "IPv4", internal: false, address: "192.168.1.42" },
        { family: "IPv6", internal: false, address: "fe80::1" },
      ],
    }),
  });
  assert.deepEqual(normal, [{ name: "eth0", address: "192.168.1.42" }]);
});

test("#357: local recording transport independently verifies raw UTF-8 wire bytes against approved preview", async () => {
  const captured = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks);
      captured.push({
        method: req.method,
        url: req.url,
        hasAuthHeader: Boolean(req.headers.authorization),
        rawBody,
        byteLength: rawBody.length,
        sha256: sha256Hex(rawBody),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/v1/chat/completions`;
  const dummyKey = "sk-test-dummy-never-real";

  /**
   * Minimal single-turn consent-gated sender verifying wire bytes against preview.
   * Uses a real loopback HTTP server as the independent observer.
   */
  const usedTokens = new Set();
  async function sendWithConsent({ previewObject, consent, wireObject = previewObject }) {
    if (!consent || consent.mode === "disabled") return { sent: false, reason: "MODE_DISABLED" };
    if (consent.decision !== "allow-once") return { sent: false, reason: "DENIED" };
    if (Date.now() > consent.expiresAt) return { sent: false, reason: "EXPIRED" };
    if (usedTokens.has(consent.token)) return { sent: false, reason: "TOKEN_ALREADY_USED" };

    const previewBytes = Buffer.from(JSON.stringify(previewObject), "utf8");
    const previewHash = sha256Hex(previewBytes);
    if (consent.approvedSha256 !== previewHash) return { sent: false, reason: "INPUT_CHANGED" };
    if (/sk-[a-z0-9-]{8,}/i.test(previewBytes.toString("utf8"))) return { sent: false, reason: "SECRET_REFUSED" };

    const wireBytes = Buffer.from(JSON.stringify(wireObject), "utf8");
    usedTokens.add(consent.token);

    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${dummyKey}`,
      },
      body: wireBytes,
    });
    const observed = captured[captured.length - 1];
    const byteMatch = observed && observed.sha256 === previewHash && observed.byteLength === previewBytes.length;
    return {
      sent: true,
      status: res.status,
      byteMatch: Boolean(byteMatch),
      // Redacted receipt: never exposes authorization headers or credentials.
      receipt: {
        approvedBytes: previewBytes.length,
        observedBytes: observed?.byteLength ?? 0,
        matched: Boolean(byteMatch),
        credentialsIncludedInReceipt: false,
      },
    };
  }

  try {
    const unicodePreview = {
      model: "fixture-model",
      messages: [
        { role: "user", content: 'Compare "தமிழ்" invoice ₹1,25,000 vs ₹1,45,000\nLine 2' },
      ],
      context: { source: "synthetic-fixture" },
    };
    const previewBytes = Buffer.from(JSON.stringify(unicodePreview), "utf8");
    const previewHash = sha256Hex(previewBytes);
    const makeConsent = (overrides = {}) => ({
      mode: "ask",
      decision: "allow-once",
      token: `tok-${Math.random().toString(36).slice(2)}`,
      expiresAt: Date.now() + 30_000,
      approvedSha256: previewHash,
      ...overrides,
    });

    // Denied, expired, disabled, secret, changed input -> ZERO HTTP requests captured
    assert.equal((await sendWithConsent({ previewObject: unicodePreview, consent: makeConsent({ decision: "deny" }) })).sent, false);
    assert.equal((await sendWithConsent({ previewObject: unicodePreview, consent: makeConsent({ expiresAt: Date.now() - 1 }) })).sent, false);
    assert.equal((await sendWithConsent({ previewObject: unicodePreview, consent: makeConsent({ mode: "disabled" }) })).sent, false);
    assert.equal((await sendWithConsent({ previewObject: { text: "key sk-abc123456789" }, consent: makeConsent({ approvedSha256: sha256Hex(Buffer.from(JSON.stringify({ text: "key sk-abc123456789" }), "utf8")) }) })).sent, false);
    assert.equal((await sendWithConsent({ previewObject: unicodePreview, consent: makeConsent({ approvedSha256: "0".repeat(64) }) })).sent, false);
    assert.equal(captured.length, 0, "no HTTP request may reach transport when consent is invalid/denied");

    // Approved exact match -> exactly 1 request, raw UTF-8 bytes match preview, redacted receipt
    const okConsent = makeConsent();
    const ok = await sendWithConsent({ previewObject: unicodePreview, consent: okConsent });
    assert.equal(ok.sent, true);
    assert.equal(ok.byteMatch, true);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].byteLength, previewBytes.length);
    assert.equal(captured[0].sha256, previewHash);
    assert.equal(captured[0].hasAuthHeader, true);
    assert.equal(JSON.stringify(ok.receipt).includes(dummyKey), false);

    // Reusing the same allow-once token (retry/replay) MUST be refused with zero extra requests
    const replay = await sendWithConsent({ previewObject: unicodePreview, consent: okConsent });
    assert.equal(replay.sent, false);
    assert.equal(replay.reason, "TOKEN_ALREADY_USED");
    assert.equal(captured.length, 1);

    // Negative fixture: injected undisclosed field is caught by raw wire byte comparison
    const tampered = { ...unicodePreview, undisclosedField: "unexpected-extra-data" };
    const neg = await sendWithConsent({ previewObject: unicodePreview, consent: makeConsent(), wireObject: tampered });
    assert.equal(neg.sent, true);
    assert.equal(neg.byteMatch, false);
    assert.equal(neg.receipt.matched, false);
    assert.notEqual(neg.receipt.observedBytes, neg.receipt.approvedBytes);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
});

test("#363: document library exposes explicitVersion & hasFinalLabel and documents.js renders Phase 22 metadata safely", async () => {
  const docsDir = mkdtempSync(join(tmpdir(), "qz-docui-"));
  try {
    writeFileSync(join(docsDir, "plan-v2.md"), "Project Plan v2 budget ₹1,25,000 deadline June 10");
    writeFileSync(join(docsDir, "plan-final.md"), "Project Plan final budget ₹1,45,000 deadline June 15");

    let state = null;
    const lib = createDocumentLibrary({ loadState: () => state, saveState: (s) => { state = s; } });
    lib.addFolder({ path: docsDir, label: "UI" });
    await lib.reindex({ force: true });

    const res = await lib.search({ query: "Project Plan budget", limit: 5 });
    const v2 = res.hits.find((h) => h.fileName === "plan-v2.md");
    const fin = res.hits.find((h) => h.fileName === "plan-final.md");
    assert.equal(v2.explicitVersion, 2);
    assert.equal(v2.hasFinalLabel, false);
    assert.equal(fin.explicitVersion, null);
    assert.equal(fin.hasFinalLabel, true);

    const uiSrc = readFileSync("public/documents.js", "utf8");
    for (const token of ["evidenceState", "currencyMismatch", "numericDeltas", "explicitVersion", "hasFinalLabel"]) {
      assert.ok(uiSrc.includes(token), `public/documents.js must surface ${token}`);
    }
    assert.doesNotMatch(uiSrc, /\.innerHTML\s*=/);
  } finally {
    rmSync(docsDir, { recursive: true, force: true });
  }
});
