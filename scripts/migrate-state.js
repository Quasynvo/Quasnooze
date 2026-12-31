#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { resolveStatePaths } from '../src/state-paths.js';
import { previewMigration, migrateState } from '../src/state-migration.js';
import { migrateEncryption, recoverPendingMigration } from '../src/crypto-store.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const wantEncrypt = args.includes('--encrypt');
const wantDecrypt = args.includes('--decrypt');
const wantRecover = args.includes('--recover');
const dataDirFlagIndex = args.indexOf('--data-dir');
const explicitDataDir = dataDirFlagIndex >= 0 ? args[dataDirFlagIndex + 1] : null;

try {
  if (wantEncrypt && wantDecrypt) {
    throw new Error('Specify only one of --encrypt or --decrypt.');
  }
  const { dataDir: resolvedDataDir, stateHome } = resolveStatePaths({ root, clone: false });
  const targetDataDir = explicitDataDir || process.env.PINCH_DATA || resolvedDataDir;

  if (wantRecover) {
    const out = recoverPendingMigration({ dataDir: targetDataDir });
    console.log(out.recovered
      ? `Recovered interrupted migration: restored ${out.restored.length} file(s) from ${out.backupDir}.`
      : 'No interrupted encryption migration journal found.');
  } else if (wantEncrypt || wantDecrypt) {
    const mode = wantEncrypt ? 'encrypt' : 'decrypt';
    const result = migrateEncryption({ dataDir: targetDataDir, mode });
    console.log(
      `State ${mode}ion complete (backend: ${result.backend}): `
      + `${result.migrated.length} migrated, ${result.skipped.length} already ${mode === 'encrypt' ? 'encrypted' : 'plaintext'}.`
      + (result.backupDir ? `\nExact originals backed up to: ${result.backupDir}` : '')
      + (result.recovered ? '\nRecovered a prior interrupted migration before proceeding.' : ''),
    );
  } else {
    const plan = previewMigration(root, stateHome);
    console.log(`Offline migration preview (stop all running instances first):\nSource: ${plan.source}\nDestination: ${plan.target}\nCopy: ${plan.entries.join(', ')}\nOriginals will be preserved. No contents or secrets are printed.`);
    if (args.includes('--apply')) {
      if (!process.stdin.isTTY) throw new Error('Interactive confirmation required; run without --apply for preview');
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      let answer;
      try { answer = await rl.question('Confirm all instances are stopped. Type COPY to proceed: '); }
      finally { rl.close(); }
      if (answer !== 'COPY') throw new Error('Migration cancelled');
      migrateState(root, stateHome, { confirmed: true });
      console.log('Copy complete. Originals retained. For a checkout, set QUASNOOZE_STATE_HOME to the destination before restarting.');
    }
  }
} catch (error) {
  console.error(error.message);
  // The refusal is the protection working — say what it means for the person
  // standing here, so a dead-end error becomes a decision instead.
  if (String(error.message).includes('Migration destination already exists')) {
    console.error('If Quasnooze already runs from that destination, there is nothing to migrate. This tool only copies legacy checkout state (.env, data/) into a fresh state home — it never merges.');
  } else if (String(error.message).includes('No legacy state found')) {
    console.error('Nothing to migrate: no legacy .env or data/ in this checkout. If Quasnooze runs from a package install, its state already lives in the state home.');
  }
  process.exitCode = 1;
}
