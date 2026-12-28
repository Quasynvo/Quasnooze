/**
 * hardware-profile.js — Hardware tier diagnostics and safe advisory runtime
 * budgets for low-spec through high-memory computers (issue #365).
 *
 * Does NOT blindly shrink default config.numCtx below 8192 because Quasnooze's
 * full tool schemas rely on the 8192 window in src/budget.js. Instead, it
 * reports explicit tier guidance, safe concurrency limits, document-scan caps,
 * and honors PINCH_NUM_CTX overrides authoritatively.
 */

const GiB = 1024 ** 3;

export function resolveHardwareProfile({
  totalMemBytes = 0,
  cpuCount = 1,
  env = process.env,
} = {}) {
  const ramGb = totalMemBytes > 0 ? Number((totalMemBytes / GiB).toFixed(1)) : 0;
  const cpus = Math.max(1, Math.floor(Number(cpuCount) || 1));

  let tier = "standard";
  let maxConcurrentRequests = 2;
  let recommendedDocScanLimit = 2000;
  let advisoryCompactModel = false;
  let advisoryNumCtx = 8192;

  if (ramGb > 0 && ramGb <= 8) {
    tier = "low";
    maxConcurrentRequests = 1;
    recommendedDocScanLimit = 1000;
    advisoryCompactModel = true;
    advisoryNumCtx = 4096;
  } else if (ramGb > 16) {
    tier = "high";
    maxConcurrentRequests = Math.min(4, Math.max(2, Math.floor(cpus / 2)));
    recommendedDocScanLimit = 4000;
    advisoryCompactModel = false;
    advisoryNumCtx = 16384;
  }

  const rawOverride = env?.PINCH_NUM_CTX;
  const parsedOverride = rawOverride !== undefined && rawOverride !== "" ? Number(rawOverride) : NaN;
  const hasOverride = Number.isFinite(parsedOverride) && parsedOverride >= 512;

  return Object.freeze({
    tier,
    ramGb: ramGb || null,
    cpuCount: cpus,
    // Preserve default 8192 for full tool-schema compatibility unless overridden.
    effectiveNumCtx: hasOverride ? Math.floor(parsedOverride) : 8192,
    numCtxSource: hasOverride ? "env-override" : "default-compatible",
    advisoryNumCtx,
    advisoryCompactModel,
    maxConcurrentRequests,
    recommendedDocScanLimit,
  });
}

/**
 * Compute safe runtime turn budgets that keep low-RAM laptops responsive while
 * never shrinking default config.numCtx below 8192 or dropping safety/tool frames.
 */
export function computeAdaptiveBudget({
  totalMemBytes = 0,
  cpuCount = 1,
  env = process.env,
  fixedTokens = 0,
} = {}) {
  const profile = resolveHardwareProfile({ totalMemBytes, cpuCount, env });
  const maxAttachmentChars = profile.tier === "low" ? 6000 : (profile.tier === "high" ? 32000 : 16000);
  const numPredictCap = profile.tier === "low" ? 1024 : (profile.tier === "high" ? 4096 : 2048);
  const rawReserve = Math.min(numPredictCap, Math.floor(profile.effectiveNumCtx * 0.25));
  const safeFixed = Math.max(0, Math.floor(Number(fixedTokens) || 0));
  const availableForContent = Math.max(256, profile.effectiveNumCtx - rawReserve - safeFixed);
  const historyRatio = profile.tier === "low" ? 0.55 : (profile.tier === "high" ? 0.85 : 0.72);
  const historyTokenBudget = Math.max(256, Math.floor(availableForContent * historyRatio));

  return Object.freeze({
    ...profile,
    maxAttachmentChars,
    numPredictCap,
    reservedReplyTokens: rawReserve,
    fixedTokens: safeFixed,
    historyTokenBudget,
    safetyFloorPreserved: true,
  });
}
