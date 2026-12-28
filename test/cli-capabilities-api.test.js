import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { createQuasnoozeServer } from "../src/server.js";

test("bin/quasnooze.js exposes capabilities, sync-bundle and verify-packaging subcommands", () => {
  const caps = JSON.parse(execFileSync(process.execPath, ["bin/quasnooze.js", "capabilities", "--json"], { encoding: "utf8" }));
  assert.equal(caps.summary.productionReady, false);
  assert.equal(caps.summary.maturity, "ENGINEERING_PREVIEW");
  assert.equal(caps.summary.defaultCloudEgressCount, 0);
  assert.ok(caps.capabilities.length >= 21);

  const syncHelp = execFileSync(process.execPath, ["bin/quasnooze.js", "sync-bundle", "--help"], { encoding: "utf8" });
  assert.match(syncHelp, /QUASNOOZE_SYNC_PASSPHRASE/);

  const pkgHelp = execFileSync(process.execPath, ["bin/quasnooze.js", "verify-packaging", "--help"], { encoding: "utf8" });
  assert.match(pkgHelp, /verify-packaging\.js/);
});

test("GET /api/capabilities and GET /api/telemetry/preview serve honest zero-egress responses", async () => {
  const srv = createQuasnoozeServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const capRes = await fetch(`${base}/api/capabilities`);
    assert.equal(capRes.status, 200);
    const capData = await capRes.json();
    assert.equal(capData.summary.productionReady, false);
    assert.equal(capData.summary.defaultCloudEgressCount, 0);
    assert.ok(Array.isArray(capData.capabilities) && capData.capabilities.length >= 21);

    const telRes = await fetch(`${base}/api/telemetry/preview`);
    assert.equal(telRes.status, 200);
    const telData = await telRes.json();
    assert.equal(telData.willSend, false);
    assert.equal(telData.destination, "DISABLED — local only");
    assert.match(telData.sha256, /^[0-9a-f]{64}$/);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
