/**
 * release-workflow.test.js — the Windows release pipeline's promises, tested
 * (issue #454). The release workflow already builds the installer, portable
 * zip, SHA256SUMS.txt and build-manifest.json; what was missing is code
 * signing support, rollback coverage in the clean-machine CI install test,
 * and documented minimum hardware. These source-level contracts pin all
 * three so they cannot silently regress:
 *
 *   • signing is secret-gated (absent secrets ⇒ today's unsigned Alpha,
 *     bit-for-bit), happens before checksums/manifest are computed, and is
 *     verified before the manifest may claim `signed: true`;
 *   • the release notes say signed only when the manifest does;
 *   • the installer CI job exercises rollback (downgrade keeps user data)
 *     alongside upgrade/repair/uninstall, and reports the real signed flag;
 *   • RELEASING.md documents the signing secrets and the minimum hardware.
 *
 * Actually signing a release needs a maintainer-procured certificate; no
 * test here claims one exists.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const ps1 = read("scripts/build-windows-installer.ps1");
const releaseYml = read(".github/workflows/release.yml");
const installerYml = read(".github/workflows/windows-installer.yml");
const releasingMd = read("docs/RELEASING.md");

test("the installer build signs Authenticode only when the PFX secret is configured", () => {
  assert.match(ps1, /QUASNOOZE_SIGN_PFX_BASE64/, "signing is gated on the base64 PFX environment variable");
  assert.match(ps1, /signtool/, "signing runs through signtool");
  assert.match(ps1, /Get-AuthenticodeSignature/, "the signature is verified after signing");
  assert.match(ps1, /^ {4}signed = \$signed$/m, "the manifest records the actual signing outcome");
  assert.doesNotMatch(ps1, /^ {4}signed = \$false$/m, "the manifest must not hardcode signed=false once signing exists");
  // Signing must precede checksum/manifest computation inside the build:
  // the signed bytes are what SHA256SUMS.txt and the manifest describe.
  const signAt = ps1.indexOf("Get-AuthenticodeSignature");
  const hashAt = ps1.indexOf("$installerSha256 = (Get-FileHash");
  assert.ok(signAt > 0 && hashAt > signAt, "signing + verification run before the installer hash is taken");
});

test("the release workflow feeds the signing secrets to the build and reports them honestly", () => {
  assert.match(
    releaseYml,
    /QUASNOOZE_SIGN_PFX_BASE64:\s*\$\{\{\s*secrets\.WINDOWS_SIGNING_PFX_BASE64\s*\}\}/,
    "the windows-assets job passes the PFX secret into the build environment",
  );
  assert.match(releaseYml, /build-manifest\.json/, "the release job reads the manifest that carries the signed flag");
  assert.match(releaseYml, /"signed": true/, "release notes branch on the manifest's signed flag");
  assert.match(releaseYml, /unsigned; Windows SmartScreen may warn/, "the unsigned wording survives for secret-less builds");
});

test("the clean-machine CI install test covers rollback and reports the real signed flag", () => {
  assert.match(installerYml, /Rollback/i, "the installer job exercises rollback (downgrade)");
  assert.match(installerYml, /rollback = "PASSED/, "the validation report classifies rollback");
  assert.match(installerYml, /signed = \$manifest\.signed/, "the validation report carries the manifest's signed flag, not a hardcoded false");
  // Rollback asserts user data survives the downgrade, like upgrade does.
  const rollbackAt = installerYml.search(/Rollback:/i);
  assert.ok(rollbackAt > 0, "a named rollback step exists");
  const rollbackSlice = installerYml.slice(rollbackAt, rollbackAt + 2500);
  assert.match(rollbackSlice, /prevInstaller/, "rollback reinstalls the previous-version installer");
  assert.match(rollbackSlice, /api\/tasks/, "rollback verifies a user-data store afterwards");
});

test("RELEASING.md documents the signing secrets and the minimum hardware", () => {
  assert.match(releasingMd, /WINDOWS_SIGNING_PFX_BASE64/);
  assert.match(releasingMd, /SmartScreen/);
  assert.match(releasingMd, /Minimum hardware/i);
  assert.match(releasingMd, /Windows 10/);
  assert.match(releasingMd, /64-bit/);
});
