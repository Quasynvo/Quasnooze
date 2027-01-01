import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, statSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  ENVELOPE_CIPHER,
  ENVELOPE_VERSION,
  KEY_FILE_NAME,
  MIGRATION_JOURNAL_NAME,
  StoreDecryptionError,
  decryptPayload,
  encryptPayload,
  isEncryptedEnvelope,
  looksLikeTruncatedEnvelope,
  migrateEncryption,
  recoverPendingMigration,
  resetKeyCache,
  resolveStateKey,
  shouldEncryptStore,
} from "../src/crypto-store.js";
import { prepareSupportBundle } from "../src/support-bundle.js";

function withTempData(fn) {
  const dir = mkdtempSync(join(tmpdir(), "quasnooze-crypto-"));
  try {
    return fn(dir);
  } finally {
    resetKeyCache();
    rmSync(dir, { recursive: true, force: true });
  }
}

function runWithData(code, env) {
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  return res;
}

test("envelope format, round-trip, and store-label AAD binding", () => {
  withTempData((dir) => {
    const { key, backend, kid } = resolveStateKey({ dataDir: dir, create: true, disableOsKeystore: true });
    assert.equal(key.length, 32);
    assert.equal(backend, "keyfile");
    if (process.platform !== "win32") {
      const mode = statSync(join(dir, KEY_FILE_NAME)).mode & 0o777;
      assert.equal(mode, 0o600, "fallback key file must be owner-only 0600");
    }

    const secret = "private-project-codename-zephyr-42";
    const plain = JSON.stringify({ facts: [{ text: secret }], version: 2 });
    const sealed = encryptPayload(plain, { key, storeLabel: "memory.json" });

    assert.equal(sealed.includes(secret), false, "ciphertext must not contain plaintext");
    const env = JSON.parse(sealed);
    assert.equal(env.v, ENVELOPE_VERSION);
    assert.equal(env.enc, ENVELOPE_CIPHER);
    assert.equal(env.kid, kid);
    assert.ok(isEncryptedEnvelope(env));
    assert.equal(env.facts, undefined, "envelope must not expose plaintext store schema fields");

    const opened = decryptPayload(sealed, { key, storeLabel: "memory.json" });
    assert.equal(opened, plain);
  });
});

test("tamper case 1: flipped ciphertext byte is refused with StoreDecryptionError", () => {
  withTempData((dir) => {
    const { key } = resolveStateKey({ dataDir: dir, create: true, disableOsKeystore: true });
    const env = JSON.parse(encryptPayload(JSON.stringify({ facts: [{ text: "top-secret" }] }), { key, storeLabel: "memory.json" }));
    const ctBuf = Buffer.from(env.ct, "base64");
    ctBuf[0] ^= 0xff;
    env.ct = ctBuf.toString("base64");

    assert.throws(
      () => decryptPayload(JSON.stringify(env), { key, storeLabel: "memory.json" }),
      (err) => err instanceof StoreDecryptionError && err.code === "STORE_DECRYPT_FAILED",
    );
  });
});

test("tamper case 2: truncated envelope is refused with StoreDecryptionError", () => {
  withTempData((dir) => {
    const { key } = resolveStateKey({ dataDir: dir, create: true, disableOsKeystore: true });
    const sealed = encryptPayload(JSON.stringify({ facts: [{ text: "keep-me" }] }), { key, storeLabel: "memory.json" });
    const truncated = sealed.slice(0, Math.floor(sealed.length / 2));

    assert.equal(looksLikeTruncatedEnvelope(truncated), true);
    assert.throws(
      () => decryptPayload(truncated, { key, storeLabel: "memory.json" }),
      (err) => err instanceof StoreDecryptionError && err.code === "STORE_ENVELOPE_CORRUPT",
    );
  });
});

test("tamper case 3: file swapped between stores is refused by AAD binding", () => {
  withTempData((dir) => {
    const { key } = resolveStateKey({ dataDir: dir, create: true, disableOsKeystore: true });
    const tasksEnvelope = encryptPayload(JSON.stringify([{ id: "t1", title: "pay rent" }]), { key, storeLabel: "tasks.json" });

    assert.throws(
      () => decryptPayload(tasksEnvelope, { key, storeLabel: "memory.json" }),
      (err) => err instanceof StoreDecryptionError && err.code === "STORE_DECRYPT_FAILED",
    );
  });
});

test("missing key refuses read instead of generating a replacement key", () => {
  withTempData((dir) => {
    assert.throws(
      () => resolveStateKey({ dataDir: dir, create: false, disableOsKeystore: true }),
      (err) => err instanceof StoreDecryptionError && err.code === "STORE_ENCRYPTED_KEY_MISSING",
    );
  });
});

test("store.js encrypts all personal stores on disk and fails closed on tamper/swap/truncation", () => {
  withTempData((dir) => {
    const env = { PINCH_DATA: dir, QUASNOOZE_ENCRYPT_AT_REST: "on" };

    // 1. Write representative personal stores & a session via real store.js APIs.
    const writeScript = `
      import {
        remember, saveTask, addReminder, saveSchedule, saveSession,
        saveVoiceCalibration, saveOnboardingState, saveDocumentLibrary,
        saveOrganizeState, saveWorkflowsState, savePersona,
      } from "./src/store.js";
      remember("secret-memory-needle-991");
      saveTask({ id: "t-1", title: "secret-task-needle-992", status: "open" });
      addReminder({ id: "r-1", text: "secret-reminder-needle-993", enabled: false });
      saveSchedule({ id: "s-1", title: "secret-schedule-needle-994", cron: "0 9 * * *", enabled: false });
      saveSession("web-secret", { id: "web-secret", messages: [{ role: "user", content: "secret-session-needle-995" }] });
      saveVoiceCalibration({ notes: "secret-voice-needle-996" });
      saveOnboardingState({ completed: true, ownerName: "secret-owner-needle-997" });
      saveDocumentLibrary({ items: [{ id: "d-1", title: "secret-doc-needle-998" }] });
      saveOrganizeState({ rules: [{ id: "f-1", name: "secret-rule-needle-999" }] });
      saveWorkflowsState({ items: [{ id: "w-1", name: "secret-flow-needle-1000" }] });
      savePersona("secret-persona-needle-1001", "Be concise and private.");
      console.log("WROTE_OK");
    `;
    const written = runWithData(writeScript, env);
    assert.equal(written.status, 0, written.stderr);
    assert.match(written.stdout, /WROTE_OK/);

    // Check every file on disk is a v2 envelope containing zero plaintext needles.
    const needles = [
      ["memory.json", "secret-memory-needle-991"],
      ["tasks.json", "secret-task-needle-992"],
      ["reminders.json", "secret-reminder-needle-993"],
      ["schedules.json", "secret-schedule-needle-994"],
      ["sessions/web-secret.json", "secret-session-needle-995"],
      ["voice-calibration.json", "secret-voice-needle-996"],
      ["onboarding.json", "secret-owner-needle-997"],
      ["documents-library.json", "secret-doc-needle-998"],
      ["file-organize.json", "secret-rule-needle-999"],
      ["workflows.json", "secret-flow-needle-1000"],
      ["personas.json", "secret-persona-needle-1001"],
    ];
    for (const [rel, needle] of needles) {
      const full = join(dir, rel);
      assert.equal(existsSync(full), true, `expected ${rel} on disk`);
      const raw = readFileSync(full, "utf8");
      assert.equal(raw.includes(needle), false, `${rel} must not contain plaintext needle`);
      const parsed = JSON.parse(raw);
      assert.equal(isEncryptedEnvelope(parsed), true, `${rel} must be a v2 encrypted envelope`);
    }

    // 2. Round-trip read back in a fresh process.
    const readScript = `
      import { exportMemory, loadTasks, loadSession } from "./src/store.js";
      const mem = exportMemory();
      const tasks = loadTasks();
      const sess = loadSession("web-secret");
      console.log(JSON.stringify({ mem, tasks, sess }));
    `;
    const readRes = runWithData(readScript, env);
    assert.equal(readRes.status, 0, readRes.stderr);
    const out = JSON.parse(readRes.stdout);
    assert.ok(JSON.stringify(out.mem).includes("secret-memory-needle-991"));
    assert.ok(JSON.stringify(out.tasks).includes("secret-task-needle-992"));
    assert.ok(JSON.stringify(out.sess).includes("secret-session-needle-995"));

    // 3. Export returns explicit readable plaintext and never leaks the key.
    // Windows may keep the key in DPAPI rather than a key file, so ask the store for it.
    const keyB64 = resolveStateKey({ dataDir: dir, create: false }).key.toString("base64");
    const exportRes = runWithData(
      `import { buildExport } from "./src/export.js"; console.log(JSON.stringify(buildExport()));`,
      env,
    );
    assert.equal(exportRes.status, 0, exportRes.stderr);
    assert.ok(exportRes.stdout.includes("secret-memory-needle-991"));
    assert.equal(exportRes.stdout.includes(keyB64), false, "export must never contain the state key");

    // 4. Support bundle never contains the key.
    const bundle = JSON.stringify(prepareSupportBundle({}));
    assert.equal(bundle.includes(keyB64), false, "support bundle must never contain the state key");

    // 5. Encrypted backup & restore parity (no plaintext temp files left behind).
    const backupFile = join(dir, "state-backup.json");
    const backupRes = runWithData(
      `import { writeBackup, previewRestore, restoreBackup } from "./src/backup.js";
       const w = writeBackup({ path: ${JSON.stringify(backupFile)} });
       const plan = previewRestore(await import("node:fs").then((fs) => fs.readFileSync(${JSON.stringify(backupFile)}, "utf8")));
       const r = restoreBackup(await import("node:fs").then((fs) => fs.readFileSync(${JSON.stringify(backupFile)}, "utf8")), { mode: "replace", pre: true });
       console.log(JSON.stringify({ w, plan, r }));`,
      env,
    );
    assert.equal(backupRes.status, 0, backupRes.stderr);
    const backupRaw = readFileSync(backupFile, "utf8");
    assert.equal(backupRaw.includes("secret-memory-needle-991"), false, "backup must be ciphertext on disk");
    assert.equal(isEncryptedEnvelope(JSON.parse(backupRaw)), true);
    const restoredMemRaw = readFileSync(join(dir, "memory.json"), "utf8");
    assert.equal(restoredMemRaw.includes("secret-memory-needle-991"), false, "restored memory.json must remain encrypted");
    const leftoverTmps = readdirSync(dir).filter((f) => f.endsWith(".tmp"));
    assert.deepEqual(leftoverTmps, [], "restore must never leave temp files behind");

    // 6. Tampering live memory.json (flipped byte) fails closed and never leaks key.
    const origMem = readFileSync(join(dir, "memory.json"), "utf8");
    const tampered = JSON.parse(origMem);
    const ct = Buffer.from(tampered.ct, "base64");
    ct[0] ^= 0x01;
    tampered.ct = ct.toString("base64");
    writeFileSync(join(dir, "memory.json"), JSON.stringify(tampered));

    const failRead = runWithData(`import { exportMemory } from "./src/store.js"; exportMemory();`, env);
    assert.notEqual(failRead.status, 0, "tampered encrypted store must throw instead of returning empty");
    assert.match(failRead.stderr, /StoreDecryptionError|Cannot decrypt store/);
    assert.equal(failRead.stderr.includes(keyB64), false, "thrown error must never leak the state key");

    // 7. Truncating live memory.json fails closed (never quarantined to empty).
    writeFileSync(join(dir, "memory.json"), origMem.slice(0, 48));
    const truncRead = runWithData(`import { exportMemory } from "./src/store.js"; exportMemory();`, env);
    assert.notEqual(truncRead.status, 0, "truncated encrypted store must throw");
    assert.match(truncRead.stderr, /StoreDecryptionError|truncated/);

    // 8. Swapping tasks.json into memory.json fails closed (AAD mismatch).
    writeFileSync(join(dir, "memory.json"), readFileSync(join(dir, "tasks.json"), "utf8"));
    const swapRead = runWithData(`import { exportMemory } from "./src/store.js"; exportMemory();`, env);
    assert.notEqual(swapRead.status, 0, "swapped encrypted store must throw");
    assert.match(swapRead.stderr, /StoreDecryptionError|Cannot decrypt store/);
  });
});

test("migrateEncryption is idempotent, reversible, and recovers from a crash journal", () => {
  withTempData((dir) => {
    mkdirSync(join(dir, "sessions"), { recursive: true });
    const origMemory = JSON.stringify({ version: 2, facts: [{ text: "migrate-me-plaintext" }], profile: {} }, null, 2);
    const origSession = JSON.stringify({ id: "s1", messages: [{ role: "user", content: "hello encrypted world" }] }, null, 2);
    writeFileSync(join(dir, "memory.json"), origMemory);
    writeFileSync(join(dir, "sessions", "s1.json"), origSession);

    // First encrypt
    const enc1 = migrateEncryption({ dataDir: dir, mode: "encrypt", disableOsKeystore: true });
    assert.equal(enc1.migrated.length, 2);
    assert.ok(enc1.backupDir && existsSync(enc1.backupDir));
    assert.equal(readFileSync(join(dir, "memory.json"), "utf8").includes("migrate-me-plaintext"), false);

    // Second encrypt is idempotent
    const enc2 = migrateEncryption({ dataDir: dir, mode: "encrypt", disableOsKeystore: true });
    assert.equal(enc2.migrated.length, 0);
    assert.equal(enc2.skipped.length, 2);

    // Simulate a crash mid-migration: leave a journal pointing at original backup + corrupt live file.
    const fakeBackup = join(dir, ".migration-backup-simulated");
    mkdirSync(join(fakeBackup, "sessions"), { recursive: true });
    writeFileSync(join(fakeBackup, "memory.json"), origMemory);
    writeFileSync(join(dir, "memory.json"), '{"v":2,"enc":"aes-256-gcm","truncated');
    writeFileSync(
      join(dir, MIGRATION_JOURNAL_NAME),
      JSON.stringify({ mode: "encrypt", backupDir: fakeBackup, files: ["memory.json"], completed: [] }),
    );
    const rec = recoverPendingMigration({ dataDir: dir });
    assert.equal(rec.recovered, true);
    assert.deepEqual(rec.restored, ["memory.json"]);
    assert.equal(readFileSync(join(dir, "memory.json"), "utf8"), origMemory);
    assert.equal(existsSync(join(dir, MIGRATION_JOURNAL_NAME)), false);

    // Re-encrypt memory.json, then decrypt both back to exact original plaintext.
    migrateEncryption({ dataDir: dir, mode: "encrypt", disableOsKeystore: true });
    const dec1 = migrateEncryption({ dataDir: dir, mode: "decrypt", disableOsKeystore: true });
    assert.equal(dec1.migrated.length, 2);
    assert.equal(readFileSync(join(dir, "memory.json"), "utf8"), origMemory);
    assert.equal(readFileSync(join(dir, "sessions", "s1.json"), "utf8"), origSession);

    // Second decrypt is idempotent.
    const dec2 = migrateEncryption({ dataDir: dir, mode: "decrypt", disableOsKeystore: true });
    assert.equal(dec2.migrated.length, 0);
    assert.equal(dec2.skipped.length, 2);
  });
});

test("shouldEncryptStore scopes strictly to personal stores and sessions", () => {
  const dataDir = "/tmp/qz-data";
  assert.equal(shouldEncryptStore("/tmp/qz-data/memory.json", dataDir), true);
  assert.equal(shouldEncryptStore("/tmp/qz-data/file-journal.json", dataDir), true);
  assert.equal(shouldEncryptStore("/tmp/qz-data/sessions/abc.json", dataDir), true);
  assert.equal(shouldEncryptStore("/tmp/qz-data/.state.key", dataDir), false);
  assert.equal(shouldEncryptStore("/tmp/qz-data/.writer.lock", dataDir), false);
  assert.equal(shouldEncryptStore("/tmp/qz-data/storage-notices.json", dataDir), false);
  assert.equal(shouldEncryptStore("/etc/passwd", dataDir), false);
});
