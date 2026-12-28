#!/usr/bin/env node
/**
 * verify-packaging.js — Verify Homebrew & WinGet packaging templates (#338).
 *
 * Ensures version parity with package.json, zero fabricated checksums, and
 * honest `releaseReady: false` status while placeholder SHA-256 digests remain.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLACEHOLDER_TOKEN = "PLACEHOLDER_SHA256_UPDATE_ON_SIGNED_RELEASE";

export function verifyPackagingTemplates({ rootDir = process.cwd() } = {}) {
  const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8"));
  const brew = readFileSync(resolve(rootDir, "packaging/homebrew/quasnooze.rb"), "utf8");
  const winget = readFileSync(resolve(rootDir, "packaging/winget/Quasynvo.Quasnooze.yaml"), "utf8");

  const errors = [];
  if (!brew.includes(`quasnooze-${pkg.version}.tgz`)) {
    errors.push(`Homebrew formula URL does not match package.json version ${pkg.version}.`);
  }
  if (!winget.includes(`PackageVersion: ${pkg.version}`)) {
    errors.push(`WinGet PackageVersion does not match package.json version ${pkg.version}.`);
  }
  if (!winget.includes(`/v${pkg.version}/`)) {
    errors.push(`WinGet InstallerUrl does not match package.json version ${pkg.version}.`);
  }

  const brewPlaceholder = brew.includes(PLACEHOLDER_TOKEN);
  const wingetPlaceholder = winget.includes(PLACEHOLDER_TOKEN);
  const hasRealBrewHash = /sha256\s+"[0-9a-f]{64}"/.test(brew);
  const hasRealWingetHash = /InstallerSha256:\s+[0-9a-fA-F]{64}/.test(winget);

  const releaseReady = errors.length === 0 && !brewPlaceholder && !wingetPlaceholder && hasRealBrewHash && hasRealWingetHash;
  return Object.freeze({
    ok: errors.length === 0,
    version: pkg.version,
    errors: Object.freeze(errors),
    placeholders: Object.freeze({ homebrew: brewPlaceholder, winget: wingetPlaceholder }),
    releaseReady,
  });
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scripts/verify-packaging.js [--help]\nValidates packaging templates against package.json without fabricating checksums.");
    process.exit(0);
  }
  const report = verifyPackagingTemplates();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
