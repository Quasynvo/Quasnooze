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
// Set only by "Analyze stored execution": a single-use server grant bound to
// that stored execution's plan digest. While present, Undo/Retry execute for
// real via /api/recovery-plan/execute; without it they are preview-only.
let executionGrant = null;

function renderRecoveryPlan(data) {
  setBadge($("recoveryBadge"), data.outcome === "COMPLETED" ? "ok" : "warn", data.outcome);
  const actionLines = (data.recommendedActions || []).map((a) => `- ${a.label}${a.requiresFreshApproval ? " (requires fresh approval)" : ""}`);
  $("recoveryOut").textContent = [data.summary || data.outcome, ...actionLines].filter(Boolean).join("\n");
  const bar = $("recoveryActions");
  if (bar) {
    bar.hidden = false;
    $("recRetryBtn").disabled = !(data.failedStep && data.failedStep.safeToRetry === true);
    $("recUndoBtn").disabled = !(Number(data.undoableCount) > 0);
  }
}

async function handleRecoveryAction(actionId) {
  if (!lastRecoveryPlan) return;
  const action = (lastRecoveryPlan.recommendedActions || []).find((a) => a.id === actionId);
  if (executionGrant && executionGrant.token && action) {
    if (action.requiresFreshApproval) {
      const ok = window.confirm(`Execute "${action.label}"? This performs the real action now; this approval cannot be replayed.`);
      if (!ok) {
        announce("Recovery action cancelled — no changes made.");
        return;
      }
    }
    try {
      const data = await postJson("/api/recovery-plan/execute", {
        executionId: executionGrant.executionId,
        actionId,
        approvalToken: executionGrant.token,
      });
      executionGrant = null;
      const cls = ["undone", "recovered", "dismissed"].includes(data.status) ? "ok"
        : ["blocked", "refused"].includes(data.status) ? "bad" : "warn";
      setBadge($("recoveryBadge"), cls, data.status);
      $("recoveryOut").textContent = [data.detail || data.reason || "", "", JSON.stringify(data.receipt, null, 2)].join("\n");
      announce(`Recovery action "${actionId}" finished: ${data.status}.`);
    } catch (err) {
      executionGrant = null;
      setBadge($("recoveryBadge"), "bad", "Blocked");
      $("recoveryOut").textContent = err.message;
      announce(`Recovery action blocked: ${err.message}`);
    }
    return;
  }
  // Preview mode (pasted receipts): validation only — nothing executes.
  try {
    const decision = await postJson("/api/recovery-plan/validate", {
      plan: lastRecoveryPlan,
      actionId,
    });
    if (decision.requiresFreshApproval) {
      const ok = window.confirm(`Confirm "${decision.action.label}"? Fresh explicit approval is required.`);
      if (!ok) {
        announce("Recovery action cancelled — no changes made.");
        return;
      }
    }
    setBadge($("recoveryBadge"), "ok", actionId === "dismiss" ? "Kept work" : `Approved: ${actionId}`);
    $("recoveryOut").textContent = JSON.stringify({
      mode: "preview only — nothing was executed. Analyze a stored execution above to run recovery for real.",
      action: actionId,
      allowed: decision.allowed,
      requiresFreshApproval: decision.requiresFreshApproval,
      summary: lastRecoveryPlan.summary || null,
    }, null, 2);
    announce(`Recovery action "${actionId}" validated (preview only).`);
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
    executionGrant = null;
    lastRecoveryPlan = data;
    renderRecoveryPlan(data);
    announce(`Recovery plan built: ${data.outcome}, ${data.undoableCount} undoable.`);
  } catch (err) {
    lastRecoveryPlan = null;
    executionGrant = null;
    const bar = $("recoveryActions");
    if (bar) bar.hidden = true;
    setBadge($("recoveryBadge"), "bad", "Error");
    $("recoveryOut").textContent = err.message;
  }
};

if ($("analyzeRecoveryBtn")) $("analyzeRecoveryBtn").onclick = async () => {
  try {
    const executionId = $("recoveryExecId").value.trim();
    if (!executionId) throw new Error("Enter a stored execution ID first (from Workflow Studio).");
    const data = await postJson("/api/recovery-plan/analyze", { executionId });
    lastRecoveryPlan = { ...data.plan, summary: data.summary };
    executionGrant = data.approval ? { executionId, token: data.approval.token } : null;
    renderRecoveryPlan(lastRecoveryPlan);
    $("recoveryOut").textContent += executionGrant
      ? `\nStored-execution approval ready (single use, expires in ${Math.max(1, Math.round(data.approval.expiresInMs / 60000))} min). Undo/Retry now execute for real.`
      : "\nNo executable action is offered for this execution.";
    announce(`Analyzed stored execution ${executionId}: ${data.plan.outcome}.`);
  } catch (err) {
    executionGrant = null;
    setBadge($("recoveryBadge"), "bad", "Error");
    $("recoveryOut").textContent = err.message;
    announce(`Analyze failed: ${err.message}`);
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

function describeCapability(cap) {
  const id = String(cap?.id || "");
  const status = String(cap?.status || "");
  if (status === "implemented") {
    return {
      state: "ready",
      label: "Ready",
      badgeClass: "ok",
      reason: `Module ${cap.module} is implemented and active.`,
      action: "Nothing to fix",
      actionHref: null,
    };
  }

  const isVoiceOrAudio = /voice|speech|mic|wake|audio|stt|tts/i.test(id);
  const defaultHref = isVoiceOrAudio ? "/voice-setup.html" : "/onboarding.html";

  if (
    status === "implemented-opt-in" ||
    status === "implemented-wrapper" ||
    status === "implemented-contract" ||
    status === "implemented-synthetic"
  ) {
    const reasons = {
      "implemented-opt-in": "Available, but disabled until you opt in.",
      "implemented-wrapper": "Wrapper is installed, but requires a local engine or binary to run.",
      "implemented-contract": "Contract is defined, but no live provider is wired yet.",
      "implemented-synthetic": "Validated with synthetic data only; not yet verified on real inputs.",
    };
    return {
      state: "needs-setup",
      label: "Needs setup",
      badgeClass: "warn",
      reason: reasons[status],
      action: "Fix this",
      actionHref: defaultHref,
    };
  }
  return {
    state: "unavailable",
    label: "Unavailable",
    badgeClass: "bad",
    reason: status
      ? `Current status is "${status}"; not ready for use.`
      : "No diagnostics status reported for this capability.",
    action: "Fix this",
    actionHref: defaultHref,
  };
}

function renderCapabilityCards(container, capabilities, onRecheck) {
  if (!container) return;
  container.textContent = "";
  for (const cap of capabilities || []) {
    const info = describeCapability(cap);
    const card = document.createElement("article");
    card.className = `cap-card cap-${info.state}`;
    card.setAttribute("data-cap-id", String(cap.id || ""));
    card.setAttribute("data-cap-state", info.state);

    const head = document.createElement("div");
    head.className = "row";

    const title = document.createElement("strong");
    title.textContent = String(cap.id || "unknown");

    const badge = document.createElement("span");
    badge.className = `badge ${info.badgeClass}`;
    badge.textContent = info.label;

    head.appendChild(title);
    head.appendChild(badge);

    const reason = document.createElement("p");
    reason.className = "cap-reason";
    reason.textContent = info.reason;

    const footer = document.createElement("div");
    footer.className = "cap-actions";

    if (info.state === "ready") {
      const okText = document.createElement("span");
      okText.className = "muted";
      okText.textContent = info.action;
      footer.appendChild(okText);
    } else {
      if (info.actionHref) {
        const link = document.createElement("a");
        link.className = "btn-secondary";
        link.href = info.actionHref;
        link.textContent = info.action;
        footer.appendChild(link);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary";
      btn.textContent = "Re-run check";
      if (typeof onRecheck === "function") {
        btn.addEventListener("click", () => onRecheck());
      }
      footer.appendChild(btn);
    }

    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Evidence detail";
    const raw = document.createElement("pre");
    raw.className = "out";
    raw.textContent = `[${cap.status}] ${cap.id} (${cap.issue || "n/a"}) -> ${cap.module || "n/a"}`;
    details.appendChild(summary);
    details.appendChild(raw);

    card.appendChild(head);
    card.appendChild(reason);
    card.appendChild(footer);
    card.appendChild(details);
    container.appendChild(card);
  }
}

async function loadCapabilities() {
  const isPreview =
    document.body?.dataset?.preview === "true" ||
    new URLSearchParams(window.location.search).get("demo") === "1";
  if (isPreview) return;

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
    renderCapabilityCards($("capsCards"), data.capabilities, loadCapabilities);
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

function renderSkillsLibrary(skills, container, { onToggle } = {}) {
  container.textContent = "";
  if (!skills.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No installed skills found.";
    container.appendChild(empty);
    return;
  }

  for (const skill of skills) {
    const card = document.createElement("article");
    card.className = "skill-card";

    const header = document.createElement("div");
    header.className = "skill-card-head";

    const title = document.createElement("h3");
    title.textContent = skill.name || skill.id;
    header.appendChild(title);

    const badge = document.createElement("span");
    const cls = skill.signatureStatus === "VERIFIED_SIGNED"
      ? "ok"
      : skill.signatureStatus === "LOCAL_UNSIGNED"
        ? "warn"
        : "bad";
    badge.className = `badge ${cls}`;
    badge.textContent = skill.signatureStatus;
    header.appendChild(badge);
    card.appendChild(header);

    const meta = document.createElement("p");
    meta.className = "muted";
    meta.textContent = `${skill.publisher || "local"} · v${skill.version || "0.0.0"} · ${skill.locality || "local-only"}`;
    card.appendChild(meta);

    if (skill.description) {
      const desc = document.createElement("p");
      desc.textContent = skill.description;
      card.appendChild(desc);
    }

    if (skill.permissions?.length) {
      const perms = document.createElement("p");
      perms.textContent = `Permissions: ${skill.permissions.join(", ")}`;
      card.appendChild(perms);
    }

    if (skill.exampleUtterances?.length) {
      const examples = document.createElement("p");
      examples.textContent = `Triggers: ${skill.exampleUtterances.join(", ")}`;
      card.appendChild(examples);
    }

    const btn = document.createElement("button");
    btn.type = "button";
    const isInvalid = skill.signatureStatus === "INVALID_SIGNATURE";
    btn.disabled = isInvalid;
    btn.textContent = isInvalid
      ? "Blocked (Invalid Signature)"
      : skill.enabled
        ? "Disable"
        : "Enable";
    if (!isInvalid && onToggle) {
      btn.onclick = () => onToggle(skill);
    }
    card.appendChild(btn);
    container.appendChild(card);
  }
}

async function loadSkillsLibrary() {
  const container = $("skillsLibraryList");
  if (!container) return;
  const params = new URLSearchParams(window.location.search);
  if (document.documentElement.dataset.preview === "true" || params.get("demo") === "1") {
    return;
  }
  try {
    const res = await fetch("/api/skills");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    renderSkillsLibrary(data.skills || [], container, {
      onToggle: async (skill) => {
        const endpoint = skill.enabled ? "/api/skills/disable" : "/api/skills/enable";
        await postJson(endpoint, { id: skill.id });
        await loadSkillsLibrary();
      },
    });
  } catch (err) {
    container.textContent = `Could not load skills: ${err.message}`;
  }
}

loadSkillsLibrary();

loadHardware();
loadCapabilities();
loadTelemetryPreview();
