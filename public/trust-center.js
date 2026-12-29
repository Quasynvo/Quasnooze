/**
 * Browser controller for public/trust-center.html.
 * Connects live to Quasnooze's local APIs using textContent only (zero innerHTML).
 */
const $ = (id) => document.getElementById(id);

function apiHeaders(jsonBody = false) {
  const h = {};
  if (jsonBody) h["content-type"] = "application/json";
  try {
    const k = localStorage.getItem("quasnooze_key") || localStorage.getItem("pinch_key");
    if (k) h["x-quasnooze-key"] = k;
  } catch {}
  return h;
}

function setBadge(el, cls, text) {
  el.className = `badge ${cls}`;
  el.textContent = text;
}

function announce(msg) {
  $("statusAnnounce").textContent = msg;
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: "POST",
    headers: apiHeaders(true),
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let lastRecoveryPlan = null;

async function handleRecoveryAction(actionId) {
  if (!lastRecoveryPlan) return;
  try {
    const decision = await postJson("/api/recovery-plan/validate", {
      plan: lastRecoveryPlan,
      actionId,
    });
    if (!decision.allowed) {
      setBadge($("recoveryBadge"), "bad", "Blocked");
      $("recoveryOut").textContent = decision.reason || "This recovery action is not available.";
      announce(`Recovery action blocked: ${decision.reason || "not available"}.`);
      return;
    }
    if (decision.requiresFreshApproval) {
      const ok = window.confirm(`Confirm "${decision.action.label}"? Fresh explicit approval is required.`);
      if (!ok) {
        announce("Recovery action cancelled — no changes made.");
        return;
      }
    }
    // Execute the recovery action and show its own verified receipts.
    const result = await postJson("/api/recovery-plan/execute", {
      plan: lastRecoveryPlan,
      actionId,
      approval: decision.requiresFreshApproval ? true : undefined,
    });
    const ok = result.verified !== false;
    setBadge($("recoveryBadge"), ok ? "ok" : "warn", actionId === "dismiss" ? "Kept work" : `Executed: ${result.outcome}`);
    $("recoveryOut").textContent = JSON.stringify({
      action: actionId,
      outcome: result.outcome,
      verified: result.verified,
      summary: result.summary,
      receipts: result.receipts,
    }, null, 2);
    announce(`Recovery action "${actionId}" executed: ${result.outcome}.`);
  } catch (err) {
    setBadge($("recoveryBadge"), "bad", "Blocked");
    $("recoveryOut").textContent = err.message;
    announce(`Recovery action blocked: ${err.message}`);
  }
}

$("runRecoveryBtn").onclick = async () => {
  try {
    const receipts = JSON.parse($("recoveryInput").value);
    const data = await postJson("/api/recovery-plan", { receipts });
    lastRecoveryPlan = data;
    setBadge($("recoveryBadge"), data.outcome === "COMPLETED" ? "ok" : "warn", data.outcome);
    const actionLines = (data.recommendedActions || []).map((a) => `- ${a.label}${a.requiresFreshApproval ? " (requires fresh approval)" : ""}`);
    $("recoveryOut").textContent = [data.summary || data.outcome, ...actionLines].filter(Boolean).join("\n");
    const bar = $("recoveryActions");
    if (bar) {
      bar.hidden = false;
      $("recRetryBtn").disabled = !(data.failedStep && data.failedStep.safeToRetry === true);
      $("recUndoBtn").disabled = !(Number(data.undoableCount) > 0);
    }
    announce(`Recovery plan built: ${data.outcome}, ${data.undoableCount} undoable.`);
  } catch (err) {
    lastRecoveryPlan = null;
    const bar = $("recoveryActions");
    if (bar) bar.hidden = true;
    setBadge($("recoveryBadge"), "bad", "Error");
    $("recoveryOut").textContent = err.message;
  }
};

if ($("recRetryBtn")) $("recRetryBtn").onclick = () => handleRecoveryAction("retry_failed_step");
if ($("recUndoBtn")) $("recUndoBtn").onclick = () => handleRecoveryAction("undo_applied");
if ($("recContinueBtn")) $("recContinueBtn").onclick = () => handleRecoveryAction("dismiss");
if ($("recDetailsBtn")) $("recDetailsBtn").onclick = () => {
  if (!lastRecoveryPlan) return;
  $("recoveryOut").textContent = JSON.stringify({
    outcome: lastRecoveryPlan.outcome,
    appliedSteps: lastRecoveryPlan.appliedSteps,
    failedStep: lastRecoveryPlan.failedStep,
    skippedSteps: lastRecoveryPlan.skippedSteps,
    undoableCount: lastRecoveryPlan.undoableCount,
    autoRetryAllowed: lastRecoveryPlan.autoRetryAllowed,
  }, null, 2);
};

$("runCloudBtn").onclick = async () => {
  try {
    const payload = JSON.parse($("cloudInput").value);
    const data = await postJson("/api/cloud-escalation/preview", { payload });
    setBadge($("cloudBadge"), data.blockedBySecrets ? "bad" : "ok", data.blockedBySecrets ? "SECRET BLOCKED" : `${data.byteLength} bytes previewed`);
    $("cloudOut").textContent = JSON.stringify({
      byteLength: data.byteLength,
      sha256: data.sha256,
      estimatedTokens: data.estimatedTokens,
      blockedBySecrets: data.blockedBySecrets,
      note: "Preview only — zero network transmission occurred.",
    }, null, 2);
    announce(`Outbound preview ready: ${data.byteLength} bytes, secrets blocked: ${data.blockedBySecrets}.`);
  } catch (err) {
    setBadge($("cloudBadge"), "bad", "Error");
    $("cloudOut").textContent = err.message;
  }
};

$("runSkillBtn").onclick = async () => {
  try {
    const manifest = JSON.parse($("skillManifest").value);
    const data = await postJson("/api/skills/verify-signature", {
      manifest,
      publicKeyPem: $("skillPubKey").value.trim(),
    });
    const cls = data.status === "VERIFIED_SIGNED" ? "ok" : data.status === "LOCAL_UNSIGNED" ? "warn" : "bad";
    setBadge($("skillBadge"), cls, data.status);
    $("skillOut").textContent = JSON.stringify(data, null, 2);
    announce(`Skill verification result: ${data.status}.`);
  } catch (err) {
    setBadge($("skillBadge"), "bad", "Error");
    $("skillOut").textContent = err.message;
  }
};

$("runSyncBtn").onclick = async () => {
  try {
    const localRecords = JSON.parse($("syncLocal").value);
    const incomingRecords = JSON.parse($("syncIncoming").value);
    const data = await postJson("/api/sync/preview", { localRecords, incomingRecords });
    const c = data.merge.conflicts.length;
    setBadge($("syncBadge"), c ? "warn" : "ok", `${c} conflict(s)`);
    $("syncOut").textContent = JSON.stringify({
      added: data.merge.added.length,
      unchanged: data.merge.unchanged.length,
      conflicts: data.merge.conflicts,
    }, null, 2);
    announce(`Sync preview ready: ${data.merge.added.length} added, ${c} conflicts.`);
  } catch (err) {
    setBadge($("syncBadge"), "bad", "Error");
    $("syncOut").textContent = err.message;
  }
};

$("runLocaleBtn").onclick = async () => {
  try {
    const data = await postJson("/api/locale/check", {
      locale: $("localeSelect").value,
      text: $("localeText").value,
    });
    setBadge($("localeBadge"), data.negation.negated ? "warn" : "ok", data.negation.negated ? "NEGATED" : "CLEAR");
    $("localeOut").textContent = JSON.stringify(data, null, 2);
    announce(`Locale ${data.effectiveLocale}: negated=${data.negation.negated}.`);
  } catch (err) {
    setBadge($("localeBadge"), "bad", "Error");
    $("localeOut").textContent = err.message;
  }
};

async function loadHardware() {
  try {
    const res = await fetch("/api/hardware-profile", { headers: apiHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setBadge($("hwBadge"), data.tier === "low" ? "warn" : "ok", `tier: ${data.tier}`);
    $("hwOut").textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    setBadge($("hwBadge"), "bad", "Error");
    $("hwOut").textContent = err.message;
  }
}

async function loadCapabilities() {
  try {
    const res = await fetch("/api/capabilities", { headers: apiHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const s = data.summary;
    setBadge($("capsBadge"), "warn", `${s.total} modules · ${s.maturity}`);
    const lines = [
      `maturity=${s.maturity}, productionReady=${s.productionReady}`,
      `hardwareValidated=${s.hardwareValidatedCount}/${s.total}, defaultCloudEgress=${s.defaultCloudEgressCount}`,
      "",
      ...data.capabilities.map((c) => `[${c.status}] ${c.id} (${c.issue}) -> ${c.module}`),
    ];
    $("capsOut").textContent = lines.join("\n");
  } catch (err) {
    setBadge($("capsBadge"), "bad", "Error");
    $("capsOut").textContent = err.message;
  }
}

async function loadTelemetryPreview() {
  try {
    const res = await fetch("/api/telemetry/preview", { headers: apiHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setBadge($("telBadge"), data.willSend ? "bad" : "ok", data.willSend ? "ACTIVE" : "DISABLED — local only");
    $("telOut").textContent = JSON.stringify({
      willSend: data.willSend,
      destination: data.destination,
      byteLength: data.byteLength,
      sha256: data.sha256,
      payload: data.payload,
    }, null, 2);
  } catch (err) {
    setBadge($("telBadge"), "bad", "Error");
    $("telOut").textContent = err.message;
  }
}

loadHardware();
loadCapabilities();
loadTelemetryPreview();
