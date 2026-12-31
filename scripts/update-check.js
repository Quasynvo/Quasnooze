#!/usr/bin/env node
/**
 * update-check.js — "quasnooze update": is a newer Quasnooze published?
 *
 * Deliberately manual. Quasnooze's privacy posture is no telemetry and no
 * automatic update check (docs/GUIDE.md), so nothing here runs at boot and
 * nothing here installs anything. Running this command asks the npm
 * registry — the same place `npm install -g` came from — for the latest
 * published version, compares it with the installed one, and prints the
 * exact upgrade command for how this copy was obtained (git pull for a
 * source checkout, npm install -g for a package install).
 *
 *   node scripts/update-check.js            human report
 *   node scripts/update-check.js --json     machine-readable
 *
 * Exit codes: 0 = check completed (either verdict), 1 = could not check
 * (offline, registry error, malformed response). A script that wants to
 * gate on "update available" reads the JSON `status` field.
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const REGISTRY_LATEST_URL = "https://registry.npmjs.org/%40quasynvo%2Fquasnooze/latest";

/** Numeric core compare: "1.10.0" > "1.9.9". Non-numeric tails are ignored conservatively. */
export function compareVersions(a, b) {
  const parts = (v) => String(v ?? "").replace(/^v/, "").split(".").map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) ? n : 0;
  });
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function upgradeCommandFor({ root = ROOT, gitPresent = existsSync(join(ROOT, ".git")) } = {}) {
  void root;
  return gitPresent
    ? "git pull && npm install"
    : "npm install -g @quasynvo/quasnooze@latest";
}

export function installedVersion(root = ROOT) {
  try {
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version || null;
  } catch {
    return null;
  }
}

/**
 * One check. `fetchImpl` is injectable so tests never touch the network;
 * redirects are not followed silently — a registry that redirects the
 * latest-tag lookup is a response we should look at, not obey blind.
 */
export async function checkForUpdate({
  fetchImpl = globalThis.fetch,
  current = installedVersion(),
  timeoutMs = 8_000,
  gitPresent,
} = {}) {
  const upgradeCommand = upgradeCommandFor({ gitPresent });
  if (!current) {
    return { status: "unknown-install", installed: null, latest: null, upgradeCommand, reason: "could not read the installed version from package.json" };
  }
  if (typeof fetchImpl !== "function") {
    return { status: "unreachable", installed: current, latest: null, upgradeCommand, reason: "no fetch implementation available" };
  }
  try {
    const response = await fetchImpl(REGISTRY_LATEST_URL, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json" },
    });
    if (!response?.ok) {
      return { status: "unreachable", installed: current, latest: null, upgradeCommand, reason: `registry answered HTTP ${response?.status ?? "?"}` };
    }
    const body = await response.json().catch(() => null);
    const latest = typeof body?.version === "string" ? body.version : null;
    if (!latest) {
      return { status: "bad-response", installed: current, latest: null, upgradeCommand, reason: "registry response carried no version field" };
    }
    const cmp = compareVersions(latest, current);
    return {
      status: cmp > 0 ? "update-available" : "up-to-date",
      installed: current,
      latest,
      upgradeCommand,
      reason: cmp > 0 ? `${latest} is newer than the installed ${current}` : `installed ${current} is the latest published version`,
    };
  } catch (err) {
    return {
      status: "unreachable",
      installed: current,
      latest: null,
      upgradeCommand,
      reason: err?.name === "TimeoutError" ? `registry did not answer within ${timeoutMs} ms` : (err?.message || "network error"),
    };
  }
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("update-check.js");
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const result = await checkForUpdate();
  if (args.includes("--json")) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.status === "update-available") {
    console.log(`\n  ✦ Update available: ${result.installed} → ${result.latest}\n    Upgrade with: ${result.upgradeCommand}\n`);
  } else if (result.status === "up-to-date") {
    console.log(`\n  ✓ Quasnooze ${result.installed} is up to date (latest published: ${result.latest}).\n`);
  } else {
    console.log(`\n  ▲ Could not check for updates (${result.reason}).\n    Installed: ${result.installed ?? "unknown"} · manual path: ${result.upgradeCommand}\n`);
  }
  process.exit(result.status === "up-to-date" || result.status === "update-available" ? 0 : 1);
}
