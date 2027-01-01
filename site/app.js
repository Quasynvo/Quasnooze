import { createVisualizer } from "./assets/visualizer.js";
import { createDemoSignal } from "./assets/demo-signal.js";
import { initSiteChrome } from "./site-nav.js";
import {
  PLAYGROUND_SCENARIOS,
  VERIFIED,
  CONTRADICTED,
} from "./playground-scenarios.js";
import { computeHardwareRecommendation } from "./hardware-advisor.js";
import { SITE_LANGS } from "./i18n-strings.js";

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, text = "") {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    node.setAttribute(k, String(v));
  }
  if (text) node.textContent = text;
  return node;
}

function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

// ── Motion state, Architecture refs & Voice Engine indicator ──────────
// Declare architecture state BEFORE initSiteChrome() because initSiteChrome
// invokes onMotionChange synchronously during initialization.
const archSection = $("architecture");
const archCards = [...document.querySelectorAll("[data-layer-card]")];
const archRows = [...document.querySelectorAll("[data-layer]")];
const archToggleBtn = $("archToggleBtn");
const archProgressLabel = $("archProgressLabel");
let archAssembled = false;
let archActiveLayer = 0;

let reducedMotion =
  document.body.classList.contains("reduce-motion") ||
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function applyArchitectureState(explodeFactor, activeIdx) {
  archActiveLayer = activeIdx;
  // The spread is a layout, not an animation, so reduced motion keeps it.
  const maxStep = 44;
  for (const card of archCards) {
    const idx = Number(card.dataset.layerCard);
    const depth = (5 - idx - 2.5) * maxStep * explodeFactor;
    card.style.setProperty("--layer-offset", `${depth.toFixed(1)}px`);
    card.classList.toggle("is-active", idx === activeIdx);
    card.style.opacity =
      explodeFactor < 0.15 ? (idx === 0 ? "1" : "0.28") : idx === activeIdx ? "1" : idx < activeIdx ? "0.14" : "0.78";
  }
  for (const row of archRows) {
    row.classList.toggle("is-active", Number(row.dataset.layer) === activeIdx);
  }
  if (archProgressLabel) {
    const label = archAssembled ? "Assembled" : "Exploded";
    archProgressLabel.textContent = `${label} · Layer 0${activeIdx + 1} / 06`;
  }
  if (archToggleBtn) {
    archToggleBtn.textContent = archAssembled ? "Explode layers" : "Assemble layers";
  }
}

function updateArchitecture() {
  if (!archSection) return;
  if (archAssembled) {
    applyArchitectureState(0, archActiveLayer);
    return;
  }
  if (reducedMotion || window.innerWidth < 1024) {
    applyArchitectureState(0.68, archActiveLayer);
    return;
  }
  const rect = archSection.getBoundingClientRect();
  const scrollable = Math.max(1, archSection.offsetHeight - window.innerHeight);
  const progress = Math.min(1, Math.max(0, -rect.top / scrollable));
  const explode =
    progress < 0.86
      ? 0.35 + 0.65 * Math.sin(Math.min(1, progress / 0.72) * (Math.PI / 2))
      : 0.35 + 0.65 * Math.max(0, 1 - (progress - 0.86) / 0.14);
  const idx = Math.min(5, Math.floor(progress * 6));
  applyArchitectureState(explode, idx);
}

const demoSignal = createDemoSignal();
let activePhase = "idle";
const canvas = $("voiceCanvas");
const voiceMotion = canvas
  ? createVisualizer(canvas, { signalProvider: () => demoSignal(activePhase) })
  : null;

function showToast(message) {
  const toast = $("crToast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.remove("is-visible"), 2400);
}

initSiteChrome({
  onMotionChange: (reduced) => {
    reducedMotion = reduced;
    voiceMotion?.setReducedMotion(reduced);
    if (reduced && $("desktopWindow")) {
      $("desktopWindow").style.transform = "";
    }
    updateArchitecture();
  },
});

const PHASE_LABELS = {
  idle: "Idle · muted",
  listening: "Listening (preview)",
  thinking: "Thinking (preview)",
  speaking: "Speaking (silent)",
};

for (const button of document.querySelectorAll("button[data-phase]")) {
  button.addEventListener("click", () => {
    const phase = button.dataset.phase;
    activePhase = phase in PHASE_LABELS ? phase : "idle";
    const engine = $("voiceEngine");
    if (engine) engine.dataset.phase = activePhase;
    voiceMotion?.setState(activePhase);
    if ($("phaseCopy")) $("phaseCopy").textContent = PHASE_LABELS[activePhase];
    for (const b of document.querySelectorAll("button[data-phase]")) {
      b.setAttribute("aria-pressed", String(b === button));
    }
  });
}

// ── Subtle Mouse-Responsive 3D Perspective on Desktop Window ──────────
const desktopWindow = $("desktopWindow");
if (desktopWindow) {
  desktopWindow.addEventListener("pointermove", (e) => {
    if (reducedMotion || window.innerWidth < 1024) return;
    const rect = desktopWindow.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    desktopWindow.style.transform = `rotateY(${(x * 3.2).toFixed(2)}deg) rotateX(${(-y * 2.4).toFixed(2)}deg)`;
  });
  desktopWindow.addEventListener("pointerleave", () => {
    desktopWindow.style.transform = "";
  });
}

// ── 03 · Interactive Workspace Workflows & Files ──────────────────────
const WORKFLOWS = {
  save: {
    user: "Save packing.txt with: Passport, charger, tickets.",
    tier: "ACT · APPROVAL REQUIRED",
    approval: "Proposed write: packing.txt (26 bytes)",
    assistant: "Read back packing.txt and compared SHA-256 bytes. Contents match.",
    verdict: "VERIFIED",
    verdictClass: "pill pill-ok",
    verdictNote: "Fresh read-back SHA-256 matches the proposed write.",
    latency: "18 ms",
    receipt: {
      tool: "write_file",
      path: "packing.txt",
      expectedBytes: 26,
      observedBytes: 26,
      sha256Match: true,
      verdict: "VERIFIED",
    },
  },
  search: {
    user: "What is our hotel reimbursement limit in travel-policy.md?",
    tier: "READ · AUTO-ALLOWED",
    approval: null,
    assistant: "travel-policy.md (line 14): Lodging capped at $190/night domestic. Cited locally with zero cloud calls.",
    verdict: "VERIFIED",
    verdictClass: "pill pill-ok",
    verdictNote: "Passage located directly in local index (Recall@5 = 1.00).",
    latency: "11 ms",
    receipt: {
      tool: "search_docs",
      source: "travel-policy.md:14",
      mode: "on-device",
      citations: 1,
      verdict: "VERIFIED",
    },
  },
  remind: {
    user: "Remind me to call Priya in 15 minutes.",
    tier: "FAST PATH · DETERMINISTIC",
    approval: null,
    assistant: "Saved reminder and read it back from reminders.json. Note: assistant must stay running at due time.",
    verdict: "VERIFIED",
    verdictClass: "pill pill-ok",
    verdictNote: "Confirmed exactly 1 matching reminder exists in storage.",
    latency: "4.3 ms",
    receipt: {
      tool: "add_reminder",
      text: "Call Priya",
      duplicatesFound: 0,
      readBackCount: 1,
      verdict: "VERIFIED",
    },
  },
  tamil: {
    user: "ippo mani enna",
    tier: "FAST PATH · TANGLISH",
    approval: null,
    assistant: "Handled deterministically in English/Tamil/Hindi without waking Ollama. Instant clock lookup.",
    verdict: "VERIFIED",
    verdictClass: "pill pill-ok",
    verdictNote: "Skipped ≥700 ms model call via deterministic intent router.",
    latency: "3.9 ms",
    receipt: {
      route: "fast_path",
      language: "ta-Latn",
      modelInvoked: false,
      verdict: "VERIFIED",
    },
  },
  undo: {
    user: "Undo my last Downloads cleanup batch.",
    tier: "ACT · ROLLBACK JOURNAL",
    approval: "Restore 4 moved files to original paths using SHA-256 journal",
    assistant: "Restored 4 files and verified checksums match pre-move snapshots.",
    verdict: "VERIFIED",
    verdictClass: "pill pill-ok",
    verdictNote: "All 4 journal hashes match restored file bytes.",
    latency: "24 ms",
    receipt: {
      tool: "undo_last",
      restored: 4,
      hashMismatches: 0,
      verdict: "VERIFIED",
    },
  },
};

const WORKSPACE_FILES = {
  "packing.txt": "Passport, charger, tickets\n\n[receipt] VERIFIED · SHA-256 matched · 26 bytes",
  "travel-policy.md": "# Travel Policy (Local)\n\n- Domestic lodging cap: $190/night\n- Receipts required above $25\n- Keep copies on-device",
  "meeting.txt": "Q4 roadmap review\n\n[receipt] CONTRADICTED\nExpected 47 bytes, read back 17 bytes (truncated write caught).",
  "reminders.json": '[\n  { "id": "rem-104", "text": "Call Priya", "inMinutes": 15, "verified": true }\n]',
  "receipts.log": "09:12:04Z write_file packing.txt     VERIFIED      26/26B\n09:14:21Z add_reminder rem-104     VERIFIED      1/1\n09:18:55Z write_file meeting.txt     CONTRADICTED  17/47B",
};

function renderWorkflow(id) {
  const wf = WORKFLOWS[id] || WORKFLOWS.save;
  const stream = $("wsStream");
  if (!stream) return;
  clear(stream);

  const userMsg = el("div", { class: "ws-msg is-user" });
  userMsg.append(el("div", { class: "ws-msg-head" }, "YOU"));
  userMsg.append(el("div", {}, wf.user));
  stream.append(userMsg);

  if (wf.approval) {
    const gate = el("div", { class: "ws-approval" });
    const left = el("div");
    left.append(el("div", { class: "mono", style: "font-size:10.5px;color:var(--amber);font-weight:700" }, wf.tier));
    left.append(el("div", {}, wf.approval));
    const badge = el("span", { class: "pill pill-ok" }, "APPROVED ONCE");
    gate.append(left, badge);
    stream.append(gate);
  }

  const botMsg = el("div", { class: "ws-msg" });
  const head = el("div", { class: "ws-msg-head" });
  head.append(el("span", {}, "QUASNOOZE"));
  // The approval card above already shows the tier; the reply reports the outcome.
  head.append(el("span", { style: "color:var(--emerald)" }, wf.approval ? wf.verdict : wf.tier));
  botMsg.append(head, el("div", {}, wf.assistant));
  stream.append(botMsg);

  if ($("wsVerdictBadge")) {
    $("wsVerdictBadge").textContent = wf.verdict;
    $("wsVerdictBadge").className = wf.verdictClass;
  }
  if ($("wsVerdictNote")) $("wsVerdictNote").textContent = wf.verdictNote;
  if ($("wsLatency")) $("wsLatency").textContent = wf.latency;
  if ($("wsReceipt")) $("wsReceipt").textContent = JSON.stringify(wf.receipt, null, 2);

  for (const btn of document.querySelectorAll("[data-wf]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.wf === id));
  }
}

function previewWorkspaceFile(name) {
  const content = WORKSPACE_FILES[name];
  const stream = $("wsStream");
  if (!content || !stream) return;
  clear(stream);

  const header = el("div", { class: "ws-msg-head" });
  header.append(el("span", {}, `FILE PREVIEW · ${name}`));
  header.append(el("span", { style: "color:var(--ice)" }, "READ-ONLY"));
  const box = el("div", { class: "ws-file-preview" }, content);
  stream.append(header, box);

  for (const btn of document.querySelectorAll("[data-file]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.file === name));
  }
}

for (const btn of document.querySelectorAll("[data-wf]")) {
  btn.addEventListener("click", () => renderWorkflow(btn.dataset.wf));
}
for (const btn of document.querySelectorAll("[data-file]")) {
  btn.addEventListener("click", () => previewWorkspaceFile(btn.dataset.file));
}
renderWorkflow("save");

// ── 04 · Signature WOW: Architecture Scroll & Layer Controls ──────────
let archRaf = 0;
window.addEventListener(
  "scroll",
  () => {
    if (archRaf) return;
    archRaf = requestAnimationFrame(() => {
      archRaf = 0;
      updateArchitecture();
    });
  },
  { passive: true }
);

for (const row of archRows) {
  row.addEventListener("click", () => {
    archAssembled = false;
    applyArchitectureState(0.95, Number(row.dataset.layer));
  });
}
for (const card of archCards) {
  card.addEventListener("click", () => {
    archAssembled = false;
    applyArchitectureState(0.95, Number(card.dataset.layerCard));
  });
}
archToggleBtn?.addEventListener("click", () => {
  archAssembled = !archAssembled;
  applyArchitectureState(archAssembled ? 0 : 0.95, archActiveLayer);
});
applyArchitectureState(0.85, 0);

// ── 05 · Experience 01: Make AI Fail (8 real verify-core.js cases) ────
const FAIL_COPY = {
  "write-ok": {
    claim: "“Saved full notes.”",
    claimSub: "Tool returned ok: true.",
    check: "SHA-256 matches.",
    checkSub: "47 / 47 bytes match.",
    expected: "Q4 notes: ship verified execution v1",
    actual: "Q4 notes: ship verified execution v1",
    actualOk: true,
  },
  "write-mismatch": {
    claim: "“Saved full notes.”",
    claimSub: "Most assistants stop here and reply Done.",
    check: "Bytes disagree.",
    checkSub: "Expected 47 bytes, found 17 bytes.",
    expected: "Q4 notes: ship verified execution v1\nOwner: Priya\nDue: Friday",
    actual: "Q4 notes: ship ve  [TRUNCATED]",
    actualOk: false,
  },
  "write-missing": {
    claim: "“Saved meeting.txt.”",
    claimSub: "Tool returned ok without throwing.",
    check: "ENOENT — missing.",
    checkSub: "File does not exist on disk.",
    expected: "File present at workspace/meeting.txt",
    actual: "null (file not found on read-back)",
    actualOk: false,
  },
  "reminder-missing": {
    claim: "“Reminder scheduled.”",
    claimSub: "Tool returned ok: true.",
    check: "0 matching items.",
    checkSub: "Read-back found empty store.",
    expected: '[{ text: "Take medicine", count: 1 }]',
    actual: "[] (0 items persisted)",
    actualOk: false,
  },
  "reminder-dup": {
    claim: "“Added 1 reminder.”",
    claimSub: "Retry accidentally double-wrote.",
    check: "2 duplicates found.",
    checkSub: "Expected exactly 1 entry.",
    expected: "count === 1",
    actual: "count === 2 (duplicate detected)",
    actualOk: false,
  },
  "perm-denied": {
    claim: "“Updated protected file.”",
    claimSub: "Cannot verify without permission.",
    check: "Access denied.",
    checkSub: "Fails closed instead of guessing.",
    expected: "Verified read-back hash",
    actual: "EACCES — unreadable (marked UNVERIFIED)",
    actualOk: false,
  },
  "incomplete-evidence": {
    claim: "“Completed action.”",
    claimSub: "Partial receipt returned.",
    check: "Missing fields.",
    checkSub: "Cannot establish proof.",
    expected: "Full receipt with read-back bytes",
    actual: "Incomplete evidence (marked UNVERIFIED)",
    actualOk: false,
  },
  interrupted: {
    claim: "“Running file write…”",
    claimSub: "Process canceled mid-flight.",
    check: "Run interrupted.",
    checkSub: "Outcome unknown — inspect file.",
    expected: "Completed atomic write",
    actual: "ABORTED (marked UNVERIFIED)",
    actualOk: false,
  },
};

let currentCaseId = "write-mismatch";

async function runFailCase(id) {
  const scenario = PLAYGROUND_SCENARIOS.find((s) => s.id === id) || PLAYGROUND_SCENARIOS[1];
  currentCaseId = scenario.id;
  const copy = FAIL_COPY[scenario.id] || FAIL_COPY["write-mismatch"];
  const res = await scenario.run();

  if ($("playgroundRequest")) $("playgroundRequest").textContent = scenario.request;
  if ($("failClaim")) $("failClaim").textContent = copy.claim;
  if ($("failClaimSub")) $("failClaimSub").textContent = copy.claimSub;
  if ($("failCheck")) $("failCheck").textContent = copy.check;
  if ($("failCheckSub")) $("failCheckSub").textContent = copy.checkSub;
  if ($("failDetail")) $("failDetail").textContent = res.detail;

  if ($("failVerdict")) {
    const v = res.status;
    $("failVerdict").textContent = v === VERIFIED ? "✓ VERIFIED" : v === CONTRADICTED ? "✕ CONTRADICTED" : "⚠ UNVERIFIED";
    $("failVerdict").className =
      v === VERIFIED ? "pill pill-ok" : v === CONTRADICTED ? "pill pill-fail" : "pill pill-warn";
  }

  if ($("diffExpected")) $("diffExpected").textContent = copy.expected;
  if ($("diffActual")) $("diffActual").textContent = copy.actual;
  if ($("diffActualBox")) {
    $("diffActualBox").className = copy.actualOk ? "diff-box is-ok" : "diff-box is-bad";
  }
  if ($("playgroundEvidence")) {
    $("playgroundEvidence").textContent = JSON.stringify(
      {
        engine: "verify-core.js (live, zero network)",
        scenario: scenario.id,
        verdict: res.status,
        executionStatus: res.executionStatus,
        flags: res.flags,
        detail: res.detail,
        evidence: res.evidence,
      },
      null,
      2
    );
  }
  for (const btn of document.querySelectorAll("[data-scenario]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.scenario === scenario.id));
  }
}

for (const btn of document.querySelectorAll("[data-scenario]")) {
  btn.addEventListener("click", () => void runFailCase(btn.dataset.scenario));
}

const urlCase = new URLSearchParams(window.location.search).get("case");
void runFailCase(urlCase && FAIL_COPY[urlCase] ? urlCase : "write-mismatch");

$("shareCaseBtn")?.addEventListener("click", async () => {
  const url = `${window.location.origin}${window.location.pathname}?case=${encodeURIComponent(currentCaseId)}#verify-playground`;
  try {
    await navigator.clipboard.writeText(url);
    if ($("shareCaseStatus")) $("shareCaseStatus").textContent = `Copied shareable link for "${currentCaseId}".`;
  } catch {
    if ($("shareCaseStatus")) $("shareCaseStatus").textContent = url;
  }
});

// ── 07 · Experience 03: Follow Your Data SVG Toggles ──────────────────
const privacyState = { cloud: false, search: false, messaging: false, voice: false };

function setNode(lineId, nodeId, textId, active) {
  const line = $(lineId);
  const node = $(nodeId);
  const text = $(textId);
  if (line) {
    line.setAttribute("opacity", active ? "1" : "0.14");
    line.classList.toggle("is-active", active);
  }
  if (node) node.classList.toggle("is-active", active);
  if (text) text.classList.toggle("is-active", active);
}

function updatePrivacy() {
  setNode("lineCloud", "nodeCloud", "textCloud", privacyState.cloud);
  setNode("lineSearch", "nodeSearch", "textSearch", privacyState.search);
  setNode("lineMsg", "nodeMsg", "textMsg", privacyState.messaging);
  if ($("lineVoice")) $("lineVoice").setAttribute("opacity", privacyState.voice ? "1" : "0.45");

  const egress = [];
  if (privacyState.cloud) egress.push("prompts to your chosen cloud model");
  if (privacyState.search) egress.push("queries to web search");
  if (privacyState.messaging) egress.push("replies via messaging apps");

  if ($("extBoundaryLabel")) {
    $("extBoundaryLabel").textContent = egress.length ? "EXTERNAL (OPTED IN)" : "EXTERNAL (OFF)";
    $("extBoundaryLabel").classList.toggle("is-active", egress.length > 0);
  }
  if ($("extBoundary")) {
    $("extBoundary").classList.toggle("is-active", egress.length > 0);
  }
  if ($("privacySummary")) {
    $("privacySummary").textContent = egress.length
      ? `External traffic enabled: ${egress.join(", ")}. Local files & verification remain on-device.`
      : privacyState.voice
        ? "Native Windows voice is local System.Speech (starts muted). Nothing leaves your computer."
        : "Default posture: nothing leaves your computer. Cloud models, web search, and messaging stay off until you opt in.";
  }
}

for (const sw of document.querySelectorAll("[data-privacy-toggle]")) {
  sw.addEventListener("click", () => {
    const key = sw.dataset.privacyToggle;
    privacyState[key] = !privacyState[key];
    sw.setAttribute("aria-checked", String(privacyState[key]));
    updatePrivacy();
  });
}
updatePrivacy();

// ── 08 · Experience 04: Performance Laboratory ────────────────────────
const BENCH_ITEMS = [
  { group: "routing", label: "Fast-path routing (n=59)", value: 100, text: "31/31", warn: false },
  { group: "routing", label: "Negative misroutes avoided (n=28)", value: 100, text: "0/28 err", warn: false },
  { group: "routing", label: "Verified fault-injection (n=20)", value: 100, text: "20/20", warn: false },
  { group: "routing", label: "Conversation bench (n=60)", value: 100, text: "60/60", warn: false },
  { group: "retrieval", label: "Retrieval Recall@1 (n=10)", value: 92.86, text: "0.93", warn: false },
  { group: "retrieval", label: "Retrieval Recall@5 (n=10)", value: 100, text: "1.00", warn: false },
  { group: "retrieval", label: "Retrieval MRR@5 (n=10)", value: 100, text: "1.00", warn: false },
  { group: "speech", label: "Synthetic speech — clean", value: 100, text: "100%", warn: false },
  { group: "speech", label: "Synthetic speech — accented", value: 75, text: "75.0%", warn: true },
  { group: "speech", label: "Synthetic speech — numbers & names", value: 70, text: "70.0%", warn: true },
  { group: "speech", label: "Synthetic speech — noisy", value: 66.7, text: "66.7%", warn: true },
];

const BENCH_CMDS = {
  all: "node --test test/verify.test.js",
  routing: "node scripts/fast-path-eval.js",
  retrieval: "node scripts/evaluate-retrieval.js",
  speech: "npm run speech",
};

function renderBenchTab(group) {
  const host = $("benchBars");
  if (!host) return;
  clear(host);
  const rows = group === "all" ? BENCH_ITEMS : BENCH_ITEMS.filter((i) => i.group === group);
  for (const item of rows) {
    const row = el("div", { class: "bar-row" });
    row.append(el("span", { style: "color:var(--text-soft)" }, item.label));
    const track = el("div", { class: "bar-track" });
    const fill = el("div", { class: item.warn ? "bar-fill is-warn" : "bar-fill" });
    fill.style.width = `${item.value}%`;
    track.append(fill);
    row.append(track, el("span", { class: "mono tabular", style: "text-align:right;color:var(--text)" }, item.text));
    host.append(row);
  }
  if ($("benchCmd")) $("benchCmd").textContent = BENCH_CMDS[group] || BENCH_CMDS.all;
  for (const btn of document.querySelectorAll("[data-bench-tab]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.benchTab === group));
  }
}

for (const btn of document.querySelectorAll("[data-bench-tab]")) {
  btn.addEventListener("click", () => renderBenchTab(btn.dataset.benchTab));
}
renderBenchTab("all");

// ── 09 · Experience 05: Hardware Configurator ─────────────────────────
function updateHardwareAdvisor() {
  const ram = Number($("advRam")?.value || 8);
  const disk = Number($("advDisk")?.value || 20);
  const os = $("advOs")?.value || "windows";
  const rec = computeHardwareRecommendation({ ramGb: ram, freeDiskGb: disk });

  if ($("advRamVal")) $("advRamVal").textContent = `${ram} GB`;
  if ($("advDiskVal")) $("advDiskVal").textContent = `${disk} GB`;
  if ($("hwModel")) $("hwModel").textContent = rec.model;
  if ($("hwDetails")) {
    const voiceNote = os === "windows" ? "Native Windows voice supported (starts muted)." : "Web UI & CLI supported (native tray is Windows-only).";
    $("hwDetails").textContent = `Tier: ${rec.tier} · ~${rec.approxDownloadGb} GB download. ${voiceNote}`;
  }
  if ($("hwWarning")) {
    $("hwWarning").textContent = rec.diskWarning
      ? `Heads up: free disk (${disk} GB) is tight for ~${rec.approxDownloadGb} GB + 2 GB buffer.`
      : "Comfortable headroom for model weights, local index, and receipts.";
    $("hwWarning").style.color = rec.diskWarning ? "var(--amber)" : "var(--emerald)";
  }
  if ($("hwPullCmd")) $("hwPullCmd").textContent = `ollama pull ${rec.model}`;
}

$("advRam")?.addEventListener("input", updateHardwareAdvisor);
$("advDisk")?.addEventListener("input", updateHardwareAdvisor);
$("advOs")?.addEventListener("change", updateHardwareAdvisor);
updateHardwareAdvisor();

// ── 10 · Platform-Specific Installation ───────────────────────────────
const INSTALL = {
  npm: {
    label: "NPM · FASTEST (NODE 22+)",
    cmd: "npm i -g @quasynvo/quasnooze\nquasnooze verify   # 10-second fault-injection proof\nquasnooze demo     # scripted browser preview",
    note: "Published on npm via OIDC trusted publishing. Zero runtime dependencies.",
  },
  windows: {
    label: "WINDOWS 10/11 · POWERSHELL",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo       # preview with zero model needed\nnpm run desktop    # native tray & local voice host",
    note: "Run npm run setup first to connect local Ollama. Native voice starts muted.",
  },
  macos: {
    label: "MACOS · TERMINAL",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo       # preview with zero model needed\nnpm start          # web panel, CLI & channels",
    note: "Run npm run setup to configure Ollama locally.",
  },
  linux: {
    label: "LINUX · BASH",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo       # preview with zero model needed\nnpm start          # web panel, CLI & channels",
    note: "Fully offline after Ollama model download.",
  },
};

function renderInstall(os) {
  const spec = INSTALL[os] || INSTALL.npm;
  if ($("installOsLabel")) $("installOsLabel").textContent = spec.label;
  if ($("installCommands")) $("installCommands").textContent = spec.cmd;
  if ($("installNote")) $("installNote").textContent = spec.note;
  for (const btn of document.querySelectorAll("[data-install-os]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.installOs === os));
  }
}

for (const btn of document.querySelectorAll("[data-install-os]")) {
  btn.addEventListener("click", () => renderInstall(btn.dataset.installOs));
}
renderInstall("npm");

// ── 12 · Hydrate Repo Stats & PRs from site-data.json ─────────────────
async function hydrateSiteData() {
  try {
    const res = await fetch("data/site-data.json", { cache: "no-cache" });
    if (!res.ok) return;
    const data = await res.json();
    const s = data.benchmarks?.suite;
    if (s && $("suiteSummary")) {
      $("suiteSummary").textContent = `Regression suite: ${s.pass}/${s.tests} passing (${s.files} files).`;
    }
    const comm = data.community;
    if (comm) {
      if ($("statStars") && comm.stars != null) $("statStars").textContent = String(comm.stars);
      if ($("statForks") && comm.forks != null) $("statForks").textContent = String(comm.forks);
      if ($("statIssues") && comm.openIssues != null) $("statIssues").textContent = String(comm.openIssues);
      if ($("statContribs") && Array.isArray(comm.contributors)) {
        $("statContribs").textContent = String(comm.contributors.length);
      }
      const prs = Array.isArray(comm.recentPrs) ? comm.recentPrs : [];
      const list = $("recentPrs");
      if (list && prs.length) {
        clear(list);
        for (const pr of prs.slice(0, 4)) {
          const row = el("a", {
            class: "pr-row",
            href: pr.url || `https://github.com/Quasynvo/Quasnooze/pull/${pr.number}`,
          });
          row.append(el("span", {}, pr.title));
          row.append(
            el("span", { class: "mono", style: "color:var(--emerald);flex-shrink:0" }, `#${pr.number}`)
          );
          list.append(row);
        }
      }
    }
  } catch {
    // static fallbacks stay visible
  }
}
void hydrateSiteData();

// ── Functional Ctrl + K Command Palette ───────────────────────────────
const CMDK_ITEMS = [
  { label: "Jump to Interactive Workspace", hint: "#workspace", action: () => (location.hash = "#workspace") },
  { label: "Jump to Hey Quasnooze Voice Assistant", hint: "#voice-assistant", action: () => (location.hash = "#voice-assistant") },
  { label: "Jump to Exploded Architecture", hint: "#architecture", action: () => (location.hash = "#architecture") },
  { label: "Make AI fail — Truncated write", hint: "verify-core.js", action: () => { void runFailCase("write-mismatch"); location.hash = "#verify-playground"; } },
  { label: "Make AI fail — Missing file", hint: "verify-core.js", action: () => { void runFailCase("write-missing"); location.hash = "#verify-playground"; } },
  { label: "Make AI fail — Duplicate reminder", hint: "verify-core.js", action: () => { void runFailCase("reminder-dup"); location.hash = "#verify-playground"; } },
  { label: "Take the AI Trust Challenge", hint: "challenge/", action: () => (location.href = "challenge/") },
  { label: "Follow your data (privacy boundary)", hint: "#privacy", action: () => (location.hash = "#privacy") },
  { label: "Performance laboratory", hint: "#benchmarks", action: () => (location.hash = "#benchmarks") },
  { label: "Hardware model recommender", hint: "#hardware", action: () => (location.hash = "#hardware") },
  {
    label: "Copy: npm i -g @quasynvo/quasnooze",
    hint: "Clipboard",
    action: async () => {
      try {
        await navigator.clipboard.writeText("npm i -g @quasynvo/quasnooze");
        showToast("Copied: npm i -g @quasynvo/quasnooze");
      } catch {
        showToast("Clipboard unavailable — copy from Quick Start.");
      }
    },
  },
  { label: "Open Documentation Hub", hint: "docs/", action: () => (location.href = "docs/") },
  { label: "Open 24-Case Verifier Lab", hint: "demo/verify.html", action: () => (location.href = "demo/verify.html") },
  { label: "Open Compare Alternatives", hint: "compare/", action: () => (location.href = "compare/") },
  { label: "Open Trust Center", hint: "trust/", action: () => (location.href = "trust/") },
  { label: "Toggle Light / Dark theme", hint: "Theme", action: () => $("themeToggle")?.click() },
  { label: "Toggle Reduce motion", hint: "Accessibility", action: () => $("motion")?.click() },
  { label: "View source on GitHub", hint: "External", action: () => window.open("https://github.com/Quasynvo/Quasnooze", "_blank", "noopener") },
];

// Interactive "Hey Quasnooze" silent voice simulation
const VOICE_DEMOS = {
  armed: {
    mode: "armed",
    phase: "idle",
    title: "HEY QUASNOOZE · READY",
    detail: "Compact privacy indicator while local wake is armed.",
    status: "Standby — local wake armed",
    note: "A slim top-center indicator confirms the mic is armed. Zero cloud streaming; hides completely when muted.",
    stop: false,
    allow: false,
    deny: false,
    deck: true,
  },
  wake: {
    mode: "listening",
    phase: "listening",
    title: "LISTENING LOCALLY",
    detail: "Hey Quasnooze — listening without stealing focus…",
    status: "Listening… (silent preview)",
    note: "Single-utterance “Hey Quasnooze, <command>” wakes locally on Windows without forcing a pause. Zero cloud fallback.",
    stop: false,
    allow: false,
    deny: false,
    deck: true,
  },
  working: {
    mode: "working",
    phase: "thinking",
    title: "WORKING",
    detail: "Running local tool chain with read-back check…",
    status: "Working — Ice Blue phase scanner",
    note: "Shows live progress and a one-click Stop button without pulling focus from your active app.",
    stop: true,
    allow: false,
    deny: false,
    deck: true,
  },
  time: {
    mode: "speaking",
    phase: "speaking",
    title: "SPEAKING",
    detail: "“It’s 9:14 AM.” · 4.3 ms local fast path",
    status: "Speaking: “It’s 9:14 AM.”",
    note: "4.3 ms deterministic fast path (EN / TA / HI) — skipped waking Ollama. Click Stop anytime for instant barge-in.",
    stop: true,
    allow: false,
    deny: false,
    deck: true,
  },
  open: {
    mode: "approval",
    phase: "thinking",
    title: "ACTION REQUIRES APPROVAL",
    detail: "Write meeting.txt in workspace (explicit click required)",
    status: "Checked tier: WRITE / APPROVAL",
    note: "File writes & risky commands require clicking Allow or Deny on the desktop ribbon — a spoken “yes” can never approve them.",
    stop: false,
    allow: true,
    deny: true,
    deck: false,
  },
};
for (const btn of document.querySelectorAll("[data-voice-demo]")) {
  btn.addEventListener("click", () => {
    const spec = VOICE_DEMOS[btn.dataset.voiceDemo] || VOICE_DEMOS.wake;
    activePhase = spec.phase;
    const engine = $("voiceEngine");
    if (engine) engine.dataset.phase = spec.phase;
    voiceMotion?.setState(spec.phase);
    const ribbon = $("signalRibbon");
    if (ribbon) ribbon.dataset.mode = spec.mode;
    if ($("ribbonTitle")) $("ribbonTitle").textContent = spec.title;
    if ($("ribbonDetail")) $("ribbonDetail").textContent = spec.detail;
    if ($("ribbonStop")) $("ribbonStop").hidden = !spec.stop;
    if ($("ribbonAllow")) $("ribbonAllow").hidden = !spec.allow;
    if ($("ribbonDeny")) $("ribbonDeny").hidden = !spec.deny;
    if ($("ribbonDeck")) $("ribbonDeck").hidden = !spec.deck;
    if ($("phaseCopy")) $("phaseCopy").textContent = spec.status;
    if ($("voiceDemoOut")) $("voiceDemoOut").textContent = `${spec.status} — ${spec.note}`;
    for (const b of document.querySelectorAll("[data-voice-demo]")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
  });
}

const cmdkBackdrop = $("cmdkBackdrop");
const cmdkInput = $("cmdkInput");
const cmdkList = $("cmdkList");
let cmdkFiltered = [...CMDK_ITEMS];
let cmdkIdx = 0;

function renderCmdk() {
  if (!cmdkList) return;
  clear(cmdkList);
  cmdkFiltered.forEach((item, i) => {
    const btn = el("button", {
      type: "button",
      role: "option",
      class: i === cmdkIdx ? "cmdk-item is-selected" : "cmdk-item",
      "aria-selected": String(i === cmdkIdx),
    });
    btn.append(el("span", {}, item.label), el("small", {}, item.hint));
    btn.addEventListener("click", () => {
      closeCmdk();
      item.action();
    });
    cmdkList.append(btn);
  });
}

function openCmdk() {
  if (!cmdkBackdrop) return;
  cmdkBackdrop.classList.add("is-open");
  cmdkFiltered = [...CMDK_ITEMS];
  cmdkIdx = 0;
  if (cmdkInput) {
    cmdkInput.value = "";
    cmdkInput.focus();
  }
  renderCmdk();
}

function closeCmdk() {
  cmdkBackdrop?.classList.remove("is-open");
}

$("openCmdk")?.addEventListener("click", openCmdk);
$("closeCmdk")?.addEventListener("click", closeCmdk);
cmdkBackdrop?.addEventListener("click", (e) => {
  if (e.target === cmdkBackdrop) closeCmdk();
});
cmdkInput?.addEventListener("input", () => {
  const q = cmdkInput.value.trim().toLowerCase();
  cmdkFiltered = CMDK_ITEMS.filter(
    (item) => item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q)
  );
  cmdkIdx = 0;
  renderCmdk();
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (cmdkBackdrop?.classList.contains("is-open")) closeCmdk();
    else openCmdk();
    return;
  }
  if (!cmdkBackdrop?.classList.contains("is-open")) return;
  if (e.key === "Escape") {
    closeCmdk();
  } else if (e.key === "ArrowDown") {
    e.preventDefault();
    cmdkIdx = (cmdkIdx + 1) % Math.max(1, cmdkFiltered.length);
    renderCmdk();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    cmdkIdx = (cmdkIdx - 1 + Math.max(1, cmdkFiltered.length)) % Math.max(1, cmdkFiltered.length);
    renderCmdk();
  } else if (e.key === "Enter" && cmdkFiltered[cmdkIdx]) {
    e.preventDefault();
    const chosen = cmdkFiltered[cmdkIdx];
    closeCmdk();
    chosen.action();
  }
});

// ── Optional Language Preview Switcher (EN / தமிழ் / हिन्दी) ──────────
function applyLanguage(lang) {
  const dict = SITE_LANGS[lang] || SITE_LANGS.en;
  document.documentElement.lang = lang;
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const key = node.dataset.i18n;
    if (key in dict) node.textContent = dict[key];
  }
  for (const btn of document.querySelectorAll("[data-lang]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.lang === lang));
  }
  if ($("langNote")) $("langNote").textContent = lang === "en" ? "" : dict.langNote;
  try {
    localStorage.setItem("qz-lang", lang);
  } catch {
    // ignore
  }
}
for (const btn of document.querySelectorAll("[data-lang]")) {
  btn.addEventListener("click", () => applyLanguage(btn.dataset.lang));
}
try {
  const saved = localStorage.getItem("qz-lang");
  if (saved && saved in SITE_LANGS) applyLanguage(saved);
} catch {
  // ignore
}

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) voiceMotion?.destroy();
});
