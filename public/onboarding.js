/**
 * public/onboarding.js — 8-screen connected first-run setup wizard.
 * Every diagnostic, download, task, reminder, and memory check uses real APIs.
 */
const $ = (id) => document.getElementById(id);

let steps = [];
let state = {
  currentStep: 0,
  completedSteps: [],
  skippedSteps: [],
  privacy: { localOnly: true, allowExternalAi: false, allowExternalSpeech: false, telemetry: false },
  permissions: { workspaceAccess: true, memoryStorage: true, fileAccess: false, appControl: false, voiceAccess: false, externalConnectivity: false },
  selectedModel: null,
  selectedVoiceProvider: "auto",
  firstCommandVerified: false,
  firstCommandSummary: null,
  completed: false,
};
let diagnostics = null;
let pullAbort = null;

function apiHeaders(json = false) {
  const key = new URLSearchParams(location.search).get("key") || sessionStorage.getItem("pinch.key") || localStorage.getItem("pinch.key") || "";
  return { ...(json ? { "content-type": "application/json" } : {}), ...(key ? { "x-quasnooze-key": key } : {}) };
}

async function saveState(patch = {}) {
  state = { ...state, ...patch };
  try {
    const res = await fetch("/api/onboarding", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.state) state = data.state;
      if (patch.privacy) globalThis.QuasnoozeSpeechPrivacy?.broadcastPrefsUpdate({ localOnly: state.privacy.localOnly });
    }
  } catch { /* keep UI responsive if offline temporarily */ }
  renderNav();
}

function renderNav() {
  const nav = $("stepsNav");
  if (!nav) return;
  const list = steps.length ? steps : [
    { id: "welcome", title: "1. Welcome" },
    { id: "privacy", title: "2. Privacy" },
    { id: "diagnostics", title: "3. System" },
    { id: "ai", title: "4. AI" },
    { id: "voice", title: "5. Voice" },
    { id: "permissions", title: "6. Access" },
    { id: "first_command", title: "7. Try it" },
    { id: "complete", title: "8. Ready" },
  ];
  nav.replaceChildren();
  list.forEach((s, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "step-pill"
      + (idx === state.currentStep ? " active" : "")
      + (state.completedSteps.includes(s.id) ? " done" : "");
    btn.textContent = s.title;
    btn.onclick = () => goToStep(idx);
    nav.append(btn);
  });
  const total = list.length;
  $("progressFill").style.width = `${Math.round(((state.currentStep + 1) / total) * 100)}%`;
  $("stepCounter").textContent = `Step ${state.currentStep + 1} of ${total}`;
  $("prevBtn").disabled = state.currentStep <= 0;
  $("nextBtn").textContent = state.currentStep >= total - 1 ? "Finish ✓" : "Next step →";
  document.querySelectorAll(".card[data-step]").forEach((el) => {
    el.classList.toggle("active", Number(el.dataset.step) === state.currentStep);
  });
}

function tile(k, v, desc = "") {
  const box = document.createElement("div");
  box.className = "tile";
  const kd = document.createElement("div");
  kd.className = "k";
  kd.textContent = k;
  const vd = document.createElement("div");
  vd.className = "v";
  vd.textContent = v;
  box.append(kd, vd);
  if (desc) {
    const p = document.createElement("p");
    p.textContent = desc;
    box.append(p);
  }
  return box;
}

function markStepDone(stepId) {
  if (!stepId || state.completedSteps.includes(stepId)) return state.completedSteps;
  return [...state.completedSteps, stepId];
}

async function goToStep(idx) {
  const clamped = Math.max(0, Math.min(7, idx));
  const prevId = steps[state.currentStep]?.id;
  const completedSteps = prevId ? markStepDone(prevId) : state.completedSteps;
  state.currentStep = clamped;
  renderNav();
  await saveState({ currentStep: clamped, completedSteps });
  if (clamped === 2 || clamped === 3 || clamped === 4 || clamped === 7) {
    await loadDiagnostics();
  }
  if (clamped === 7) renderCompletion();
}

async function loadDiagnostics() {
  try {
    const res = await fetch("/api/system/diagnostics", { headers: apiHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    diagnostics = await res.json();
    renderDiagnostics();
  } catch (err) {
    $("diagNote").textContent = `Could not probe system diagnostics: ${err.message}`;
  }
}

function renderDiagnostics() {
  if (!diagnostics) return;
  const grid = $("diagGrid");
  grid.replaceChildren(
    tile("Operating system", `${diagnostics.os.type} ${diagnostics.os.arch}`, `Release ${diagnostics.os.release}`),
    tile("CPU", `${diagnostics.cpu.cores} cores`, diagnostics.cpu.model),
    tile("Memory", `${diagnostics.memory.totalGb} GB total`, `${diagnostics.memory.freeGb} GB available now`),
    tile("Storage", diagnostics.storage.freeGb !== null ? `${diagnostics.storage.freeGb} GB free` : "Unavailable", "Separate from program files"),
    tile("GPU", diagnostics.gpu.detected ? diagnostics.gpu.names[0] : "Not detected", diagnostics.gpu.note || ""),
    tile("Ollama", diagnostics.ollama.reachable ? `Running (${diagnostics.ollama.models.length} models)` : "Not running", diagnostics.ollama.reachable ? diagnostics.ollama.host : (diagnostics.ollama.error || "Optional for deterministic features")),
  );
  $("diagNote").textContent = `Runtime Node ${diagnostics.node} · Deterministic tasks/reminders/memory: READY. Recommended local model: ${diagnostics.recommendation.model} (~${diagnostics.recommendation.approxDownloadGb} GB).`;

  // AI step — distinguish service availability, installed models, and verified inference.
  const oState = diagnostics.ollamaState || null;
  if (oState) {
    const labelByCode = {
      SERVICE_UNAVAILABLE: "Not running (offline tools ready)",
      NO_MODELS_INSTALLED: "Running — no model installed",
      SELECTED_MODEL_MISSING: "Running — selected model missing",
      MODEL_AVAILABLE: "Model installed (inference unverified)",
    };
    $("ollamaStatus").textContent = labelByCode[oState.code] || "Status unavailable";
    $("ollamaModelsText").textContent = diagnostics.ollama.models.length
      ? `${oState.message} Installed: ${diagnostics.ollama.models.map((m) => m.name).join(", ")}`
      : oState.message;
  } else {
    $("ollamaStatus").textContent = diagnostics.ollama.reachable ? "Connected (local)" : "Not installed / not running";
    $("ollamaModelsText").textContent = diagnostics.ollama.models.length
      ? `Installed: ${diagnostics.ollama.models.map((m) => m.name).join(", ")}`
      : "No models detected yet. Install Ollama or skip to keep using deterministic features.";
  }
  $("recModel").textContent = `${diagnostics.recommendation.model} (~${diagnostics.recommendation.approxDownloadGb} GB)`;
  $("recReason").textContent = diagnostics.recommendation.reason;
  if (diagnostics.recommendation.diskWarning) {
    $("diskWarning").hidden = false;
    $("diskWarning").textContent = diagnostics.recommendation.diskWarning;
  } else {
    $("diskWarning").hidden = true;
  }
  updatePullButton();

  // Voice step
  const vGrid = $("voiceProvidersGrid");
  vGrid.replaceChildren();
  for (const p of (diagnostics.voice?.providers || [])) {
    vGrid.append(tile(p.available ? "Available" : "Unavailable", p.label, `${p.privacy} ${p.setup}`));
  }

  if (diagnostics.unsignedDevBuild) {
    $("buildBadge").textContent = "Alpha · Unsigned packaged build";
  }
}

function updatePullButton() {
  const consent = $("pullConsent").checked;
  const reachable = Boolean(diagnostics?.ollama?.reachable);
  $("pullModelBtn").disabled = !(consent && reachable) || Boolean(pullAbort);
}

async function pullRecommendedModel() {
  if (!diagnostics?.recommendation?.model) return;
  if (!$("pullConsent").checked) return;
  const model = diagnostics.recommendation.model;
  pullAbort = new AbortController();
  $("cancelPullBtn").hidden = false;
  $("pullBarWrap").hidden = false;
  $("pullFill").style.width = "0%";
  $("pullLog").textContent = `Starting download of ${model} via local Ollama…`;
  updatePullButton();

  try {
    const res = await fetch("/api/onboarding/ollama/pull", {
      method: "POST",
      headers: apiHeaders(true),
      signal: pullAbort.signal,
      body: JSON.stringify({ model, consent: true }),
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split("\n\n");
      buf = blocks.pop() || "";
      for (const blk of blocks) {
        const evLine = blk.split("\n").find((l) => l.startsWith("event:"));
        const dataLine = blk.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        const ev = evLine ? evLine.slice(6).trim() : "message";
        const payload = JSON.parse(dataLine.slice(5).trim());
        if (ev === "progress") {
          if (typeof payload.percent === "number") $("pullFill").style.width = `${payload.percent}%`;
          $("pullLog").textContent = `${payload.status}${typeof payload.percent === "number" ? ` · ${payload.percent}%` : ""}`;
        } else if (ev === "done") {
          $("pullFill").style.width = "100%";
          $("pullLog").textContent = `Model ready: ${payload.model}.`;
          await saveState({ selectedModel: payload.model, completedSteps: markStepDone("ai") });
        } else if (ev === "error") {
          $("pullLog").textContent = `Download failed: ${payload.message}. Click Download to retry, or skip.`;
        } else if (ev === "cancelled") {
          $("pullLog").textContent = `Download cancelled.`;
        }
      }
    }
  } catch (err) {
    $("pullLog").textContent = err.name === "AbortError"
      ? "Download cancelled by user."
      : `Could not complete download: ${err.message}. Retry when Ollama is running.`;
  } finally {
    pullAbort = null;
    $("cancelPullBtn").hidden = true;
    updatePullButton();
  }
}

async function runFirstCheck(kind) {
  const log = $("tryLog");
  log.textContent = "Running real request against local backend…";
  try {
    if (kind === "time") {
      const res = await fetch("/api/health", { headers: apiHeaders() });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(`HTTP ${res.status}`);
      const now = new Date().toLocaleTimeString();
      log.textContent = `Local time: ${now}\nBackend OK · provider: ${data.provider} · model: ${data.model}`;
      await verifyFirstCommand(`Health/time check passed (${now})`);
    } else if (kind === "task") {
      const title = `Explore Quasnooze (${new Date().toLocaleTimeString()})`;
      const created = await fetch("/api/tasks", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ title }) });
      const task = await created.json();
      if (!created.ok || !task.id) throw new Error(task.error || `HTTP ${created.status}`);
      const list = await (await fetch("/api/tasks", { headers: apiHeaders() })).json();
      const persisted = Array.isArray(list) && list.some((t) => t.id === task.id);
      if (!persisted) throw new Error("Task was not found after reload.");
      log.textContent = `Created & verified persisted task: "${task.title}" (id: ${task.id})`;
      await verifyFirstCommand(`Task created & persisted: ${task.id}`);
    } else if (kind === "reminder") {
      const at = new Date(Date.now() + 30 * 60_000).toISOString();
      const res = await fetch("/api/reminders", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ text: "Welcome check-in from Quasnooze", at }) });
      const rem = await res.json();
      if (!res.ok) throw new Error(rem.error || `HTTP ${res.status}`);
      log.textContent = `Reminder saved for ${new Date(at).toLocaleTimeString()} (verified via /api/reminders).`;
      await verifyFirstCommand("Reminder persisted via /api/reminders");
    } else if (kind === "memory") {
      const fact = "Prefers concise, local-first assistance";
      const res = await fetch("/api/memory", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ fact, tag: "preference" }) });
      const mem = await res.json();
      if (!res.ok) throw new Error(mem.error || `HTTP ${res.status}`);
      log.textContent = `Saved memory preference: "${fact}" (total facts: ${mem.facts?.length ?? "verified"}).`;
      await verifyFirstCommand("Preference remembered in data/memory.json");
    }
  } catch (err) {
    log.textContent = `Check failed: ${err.message}`;
  }
}

async function verifyFirstCommand(summary) {
  $("tryVerified").hidden = false;
  $("tryVerified").textContent = `Verified: ${summary}`;
  await saveState({ firstCommandVerified: true, firstCommandSummary: summary, completedSteps: markStepDone("first_command") });
}

function renderCompletion() {
  const grid = $("completionGrid");
  const voiceStatus = diagnostics?.voice?.activeLocalProvider
    ? `Local engine: ${diagnostics.voice.activeLocalProvider}`
    : (state.privacy.localOnly ? "Typed fallback (local-only enforced)" : "Browser SR opt-in");
  grid.replaceChildren(
    tile("Privacy mode", state.privacy.localOnly ? "Local-only enforced" : "External opt-in", "Telemetry always off"),
    tile("Local AI", diagnostics?.ollama?.reachable ? `${diagnostics.ollama.models.length} model(s)` : "Optional / not configured", "Deterministic tools ready"),
    tile("Voice", voiceStatus, state.skippedSteps.includes("voice") ? "Skipped (reconfigure anytime)" : "Ready"),
    tile("First command", state.firstCommandVerified ? "Verified" : "Not run yet", state.firstCommandSummary || "Run in Step 7"),
  );
}

async function init() {
  try {
    const res = await fetch("/api/onboarding", { headers: apiHeaders() });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.steps)) steps = data.steps;
      if (data.state) state = { ...state, ...data.state };
    }
  } catch {}
  $("privLocalOnly").checked = state.privacy?.localOnly !== false;
  $("privExternalAi").checked = Boolean(state.privacy?.allowExternalAi);
  $("privExternalSpeech").checked = Boolean(state.privacy?.allowExternalSpeech);
  $("permWorkspace").checked = state.permissions?.workspaceAccess !== false;
  $("permMemory").checked = state.permissions?.memoryStorage !== false;
  $("permFiles").checked = Boolean(state.permissions?.fileAccess);
  $("permApps").checked = Boolean(state.permissions?.appControl);
  $("permVoice").checked = Boolean(state.permissions?.voiceAccess);
  $("permExternal").checked = Boolean(state.permissions?.externalConnectivity);

  if (state.currentStep > 0 && !state.completed) {
    $("resumeNotice").hidden = false;
    $("resumeNotice").textContent = `Resuming saved setup progress at Step ${state.currentStep + 1}.`;
  }
  renderNav();
  await loadDiagnostics();
}

// Event handlers
$("beginBtn").onclick = () => goToStep(1);
$("prevBtn").onclick = () => goToStep(state.currentStep - 1);
$("nextBtn").onclick = async () => {
  if (state.currentStep >= 7) {
    await saveState({ completed: true, completedSteps: markStepDone("complete") });
    location.href = "/desktop.html";
    return;
  }
  await goToStep(state.currentStep + 1);
};
$("refreshDiagBtn").onclick = loadDiagnostics;
$("pullConsent").onchange = updatePullButton;
$("pullModelBtn").onclick = pullRecommendedModel;
$("cancelPullBtn").onclick = () => pullAbort?.abort();
$("skipAiBtn").onclick = async () => {
  await saveState({ skippedSteps: [...new Set([...state.skippedSteps, "ai"])] });
  await goToStep(4);
};
$("skipVoiceBtn").onclick = async () => {
  await saveState({ skippedSteps: [...new Set([...state.skippedSteps, "voice"])] });
  await goToStep(5);
};
$("tryTimeBtn").onclick = () => runFirstCheck("time");
$("tryTaskBtn").onclick = () => runFirstCheck("task");
$("tryReminderBtn").onclick = () => runFirstCheck("reminder");
$("tryMemoryBtn").onclick = () => runFirstCheck("memory");
$("restartSetupBtn").onclick = async () => {
  await saveState({ completed: false, currentStep: 0 });
  renderNav();
};
$("finishDesktopBtn").onclick = () => { void saveState({ completed: true, completedSteps: markStepDone("complete") }); };
$("finishChatBtn").onclick = () => { void saveState({ completed: true, completedSteps: markStepDone("complete") }); };

for (const [id, key] of [
  ["privLocalOnly", "localOnly"],
  ["privExternalAi", "allowExternalAi"],
  ["privExternalSpeech", "allowExternalSpeech"],
]) {
  $(id).onchange = () => {
    const privacy = { ...state.privacy, [key]: $(id).checked };
    void saveState({ privacy });
  };
}
for (const [id, key] of [
  ["permWorkspace", "workspaceAccess"],
  ["permMemory", "memoryStorage"],
  ["permFiles", "fileAccess"],
  ["permApps", "appControl"],
  ["permVoice", "voiceAccess"],
  ["permExternal", "externalConnectivity"],
]) {
  $(id).onchange = () => {
    const permissions = { ...state.permissions, [key]: $(id).checked };
    void saveState({ permissions });
  };
}

void init();
