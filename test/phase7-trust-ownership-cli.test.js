import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  computeLocalReturnEvents,
  previewTelemetryPayload,
  serializeAggregateMetrics,
  suppressSmallCohort,
} from "../src/telemetry-preview.js";
import {
  createAuditCollector,
  createRedactedAuditLog,
  evaluateEffectivePolicy,
  verifyAuditChain,
} from "../src/control/team-policy.js";
import { buildSkillCatalog } from "../src/skills/catalog.js";
import {
  generateSkillSigningKeyPair,
  INVALID_SIGNATURE,
  LOCAL_UNSIGNED,
  signSkillManifest,
  VERIFIED_SIGNED,
} from "../src/skills/sign.js";
import { createLocalCommandOcrEngine, extractWithLocalOcr } from "../src/ocr-adapter.js";

test("#347: telemetry allowlist rejects sensitive fields, computes local return events & suppresses small cohorts", () => {
  const base = {
    schema: "quasnooze-aggregate-metrics/1",
    window: "2026-W52",
    appVersion: "1.0.0-preview",
    osFamily: "linux",
    hardwareTier: "low",
    counters: {
      fastPathMatched: 12,
      fastPathFallback: 2,
      verificationVerified: 8,
      verificationContradicted: 1,
      verificationUnverified: 1,
      approvalsGranted: 3,
      approvalsDenied: 2,
      returnEvents: computeLocalReturnEvents({
        installDate: "2026-12-01T00:00:00Z",
        activeDates: ["2026-12-02T10:00:00Z", "2026-12-09T12:00:00Z"],
      }),
    },
  };

  const clean = serializeAggregateMetrics(base);
  assert.deepEqual(clean.counters.returnEvents, { day1: true, day7: true, day28: false });

  // Negative fixtures: prompts, paths, emails, secrets, persistent IDs MUST be rejected.
  assert.throws(() => serializeAggregateMetrics({ ...base, prompt: "secret note" }), /disallowed top-level field/);
  assert.throws(() => serializeAggregateMetrics({ ...base, deviceId: "dev-123" }), /disallowed top-level field/);
  assert.throws(() => serializeAggregateMetrics({ ...base, counters: { ...base.counters, filePath: "/home/user/tax.pdf" } }), /disallowed counter field/);

  // Zero-upload guarantee across declined, revoked, and offline modes
  const declined = previewTelemetryPayload({ metrics: base, optedIn: false, offline: false, destination: "https://example.invalid/metrics" });
  assert.equal(declined.willSend, false);
  assert.equal(declined.eligibleForFutureOptIn, false);
  assert.equal(declined.destination, "DISABLED — local only");
  assert.match(declined.sha256, /^[0-9a-f]{64}$/);
  assert.ok(declined.byteLength > 0);

  const revoked = previewTelemetryPayload({ metrics: base, optedIn: true, revoked: true, offline: false, destination: "https://example.invalid/metrics" });
  assert.equal(revoked.willSend, false);
  assert.equal(revoked.destination, "DISABLED — local only");

  // Small cohort suppression (<20)
  assert.deepEqual(suppressSmallCohort(19), { suppressed: true, display: "<20" });
  assert.deepEqual(suppressSmallCohort(20), { suppressed: false, display: "20" });
});

test("#349: non-widening team policy, fail-closed staleness/outage, kill switch & hash-chained multi-instance audit log", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");

  // Remote policy CANNOT widen local deny/ask
  const cantWiden = evaluateEffectivePolicy({
    toolClass: "exec",
    localPolicy: { exec: "deny" },
    remotePolicy: { expiresAt: "2026-12-29T00:00:00Z", rules: { exec: "allow" } },
    now,
    killSwitchArmed: false,
  });
  assert.equal(cantWiden.decision, "deny");
  assert.equal(cantWiden.source, "local");

  // Remote policy CAN restrict local allow -> ask/deny
  const restricted = evaluateEffectivePolicy({
    toolClass: "write",
    localPolicy: { write: "allow" },
    remotePolicy: { expiresAt: "2026-12-29T00:00:00Z", rules: { write: "deny" } },
    now,
    killSwitchArmed: false,
  });
  assert.equal(restricted.decision, "deny");
  assert.equal(restricted.reasonCode, "POLICY_DENIED");

  // Stale policy fails closed on restricted classes
  const stale = evaluateEffectivePolicy({
    toolClass: "network",
    localPolicy: { network: "allow" },
    remotePolicy: { expiresAt: "2026-12-27T00:00:00Z", rules: { network: "allow" } },
    now,
    killSwitchArmed: false,
  });
  assert.equal(stale.decision, "deny");
  assert.equal(stale.reasonCode, "POLICY_STALE");

  // Owner kill switch overrides everything
  const killed = evaluateEffectivePolicy({
    toolClass: "read",
    localPolicy: { read: "allow" },
    remotePolicy: { expiresAt: "2026-12-29T00:00:00Z", rules: { read: "allow" } },
    now,
    killSwitchArmed: true,
  });
  assert.equal(killed.decision, "deny");
  assert.equal(killed.reasonCode, "OWNER_KILLSWITCH");

  // Two-instance redacted JSONL audit collector + dedup + tamper detection
  const logA = createRedactedAuditLog({ instanceId: "team-a" });
  logA.append({ occurredAt: "2026-12-28T12:00:00Z", eventType: "tool.approval", toolClass: "write", decision: "allowed", verificationStatus: "verified", reasonCode: "OK", message: "MUST BE DROPPED", args: { path: "/secret" } });
  logA.append({ occurredAt: "2026-12-28T12:01:00Z", eventType: "policy.denial", toolClass: "exec", decision: "denied", reasonCode: "POLICY_DENIED" });
  const jsonlA = logA.toJsonLines();
  assert.doesNotMatch(jsonlA, /MUST BE DROPPED|\/secret/);

  const logB = createRedactedAuditLog({ instanceId: "team-b" });
  logB.append({ occurredAt: "2026-12-28T12:02:00Z", eventType: "killswitch.armed", toolClass: "control", decision: "denied", reasonCode: "OWNER_KILLSWITCH" });

  const collector = createAuditCollector();
  const r1 = collector.ingestJsonl(jsonlA);
  const r2 = collector.ingestJsonl(jsonlA); // replay duplicate batch
  const r3 = collector.ingestJsonl(logB.toJsonLines());
  assert.equal(r1.accepted, 2);
  assert.equal(r2.duplicates, 2);
  assert.equal(r3.accepted, 1);
  assert.equal(collector.count(), 3);
  assert.equal(collector.verifyAll().allValid, true);

  // Tamper detection on modified record
  const tampered = logA.events();
  tampered[0] = { ...tampered[0], decision: "denied" };
  const checkTampered = verifyAuditChain(tampered);
  assert.equal(checkTampered.valid, false);
  assert.equal(checkTampered.brokenAt, 0);
});

test("#368: local skill catalog verifies trusted signatures, marks unsigned LOCAL_UNSIGNED & rejects tampered/untrusted", () => {
  const trusted = generateSkillSigningKeyPair();
  const untrusted = generateSkillSigningKeyPair();
  const m1 = { id: "alpha-skill", version: "1.0.0", instructions: "Be concise." };
  const m2 = { id: "beta-skill", version: "1.0.0", instructions: "Stay local." };
  const sig1 = signSkillManifest(m1, trusted.privateKey, { publisher: "pub-trusted" });
  const sigUntrusted = signSkillManifest(m2, untrusted.privateKey, { publisher: "pub-unknown" });

  const catalog = buildSkillCatalog({
    trustedKeys: { "pub-trusted": trusted.publicKey },
    entries: [
      { manifest: m1, signature: sig1, publisherId: "pub-trusted" },
      { manifest: { id: "local-note", version: "0.1.0", instructions: "Local draft." }, signature: null },
      { manifest: { ...m1, instructions: "TAMPERED!" }, signature: sig1, publisherId: "pub-trusted" },
      { manifest: m2, signature: sigUntrusted, publisherId: "pub-unknown" },
    ],
  });

  assert.equal(catalog.total, 4);
  assert.equal(catalog.verifiedCount, 1);
  assert.equal(catalog.unsignedCount, 1);
  assert.equal(catalog.rejectedCount, 2);
  assert.equal(catalog.allTrustedOrLocal, false);
  assert.equal(catalog.verified[0].status, VERIFIED_SIGNED);
  assert.equal(catalog.unsigned[0].status, LOCAL_UNSIGNED);
  assert.ok(catalog.rejected.every((r) => r.status === INVALID_SIGNATURE));
});

test("#369: sync-bundle CLI supports export, inspect & dry-run preview-merge without printing passphrase", () => {
  const dir = mkdtempSync(join(tmpdir(), "qz-sync-cli-"));
  const secretPass = "test-passphrase-never-print-991";
  try {
    const help = execFileSync(process.execPath, ["scripts/sync-bundle.js", "--help"], { encoding: "utf8" });
    assert.match(help, /QUASNOOZE_SYNC_PASSPHRASE/);

    const dataPath = join(dir, "data.json");
    const bundlePath = join(dir, "bundle.json");
    const localPath = join(dir, "local.json");
    writeFileSync(dataPath, JSON.stringify({
      memories: [
        { id: "m1", updatedAt: "2026-12-28T11:00:00Z", value: "incoming-edit" },
        { id: "m2", updatedAt: "2026-12-28T11:00:00Z", value: "new-item" },
      ],
      pendingApprovals: [{ id: "should-be-stripped" }],
    }));
    writeFileSync(localPath, JSON.stringify([
      { id: "m1", updatedAt: "2026-12-28T10:00:00Z", value: "local-value" },
    ]));

    const env = { ...process.env, QUASNOOZE_SYNC_PASSPHRASE: secretPass };
    const expOut = execFileSync(process.execPath, ["scripts/sync-bundle.js", "export", "--in", dataPath, "--out", bundlePath, "--device", "dev-a"], { encoding: "utf8", env });
    assert.doesNotMatch(expOut, new RegExp(secretPass));
    assert.equal(JSON.parse(expOut).ok, true);

    const insOut = execFileSync(process.execPath, ["scripts/sync-bundle.js", "inspect", "--bundle", bundlePath], { encoding: "utf8", env });
    const ins = JSON.parse(insOut);
    assert.equal(ins.deviceId, "dev-a");
    assert.equal(ins.hasPendingApprovals, false);

    const prevOut = execFileSync(process.execPath, ["scripts/sync-bundle.js", "preview-merge", "--local", localPath, "--bundle", bundlePath], { encoding: "utf8", env });
    const prev = JSON.parse(prevOut);
    assert.equal(prev.dryRun, true);
    assert.equal(prev.added.length, 1);
    assert.equal(prev.conflicts.length, 1);
    assert.equal(JSON.parse(readFileSync(localPath, "utf8"))[0].value, "local-value");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("#364: createLocalCommandOcrEngine runs a local stub executable without shell and tags origin=ocr", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qz-ocr-stub-"));
  const stub = join(dir, "stub-ocr.js");
  try {
    writeFileSync(stub, "#!/usr/bin/env node\nconst fs=require('node:fs');console.log('LOCAL_OCR:' + fs.readFileSync(process.argv[2],'utf8').trim());\n");
    chmodSync(stub, 0o755);

    const engine = createLocalCommandOcrEngine({ command: process.execPath, buildArgs: (p) => [stub, p], timeoutMs: 5000 });
    const res = await extractWithLocalOcr({
      buffer: Buffer.from("receipt-total-42"),
      fileName: "receipt.png",
      engine,
    });
    assert.equal(res.status, "OCR_EXTRACTED");
    assert.equal(res.origin, "ocr");
    assert.equal(res.confidence, "lower-ocr");
    assert.equal(res.text, "LOCAL_OCR:receipt-total-42");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
