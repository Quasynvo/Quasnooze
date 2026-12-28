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

// ── Clean Fluid Motion Voice Engine Preview ───────────────────────────
const demoSignal = createDemoSignal();
let activePhase = "idle";
const canvas = $("voiceCanvas");
const motion = canvas
  ? createVisualizer(canvas, { signalProvider: () => demoSignal(activePhase) })
  : null;

initSiteChrome({
  onMotionChange: (reduced) => {
    motion?.setReducedMotion(reduced);
  },
});

const PHASE_CAPTIONS = {
  idle: "Silent visual preview — no microphone is active here.",
  listening: "Listening state preview. Real mic stays muted until you opt in.",
  thinking: "Thinking state preview — choosing fast path or local model.",
  speaking: "Speaking state preview — zero audio plays on this website.",
  error: "Paused / interrupted preview — catches problems honestly.",
};

for (const button of document.querySelectorAll("button[data-phase]")) {
  button.addEventListener("click", () => {
    const phase = button.dataset.phase;
    activePhase = phase in PHASE_CAPTIONS ? phase : "idle";
    const engine = $("voiceEngine");
    if (engine) engine.dataset.phase = activePhase;
    motion?.setState(activePhase);
    if ($("phaseCopy")) $("phaseCopy").textContent = PHASE_CAPTIONS[activePhase];
    for (const b of document.querySelectorAll("button[data-phase]")) {
      b.setAttribute("aria-pressed", String(b === button));
    }
  });
}

// ── Signature 3-Case Interactive Verifier Demo ────────────────────────
const DEMO_COPY = {
  "write-ok": {
    claim: "“Saved full notes.”",
    claimSub: "Tool reported success.",
    check: "Read-back matches.",
    checkSub: "47 bytes match SHA-256.",
    verdictLabel: "✓ VERIFIED",
    verdictClass: "pill pill-ok",
    verdictSub: "Safe to tell you it worked.",
  },
  "write-mismatch": {
    claim: "“Saved full notes.”",
    claimSub: "Most assistants stop here and reply Done.",
    check: "Contents differ.",
    checkSub: "Expected 47 bytes, found 17 bytes.",
    verdictLabel: "✕ CONTRADICTED",
    verdictClass: "pill pill-fail",
    verdictSub: "Warns you instead of pretending it worked.",
  },
  "write-missing": {
    claim: "“Saved meeting.txt.”",
    claimSub: "Most assistants stop here and reply Done.",
    check: "File not found.",
    checkSub: "Read-back returned ENOENT (missing).",
    verdictLabel: "✕ CONTRADICTED",
    verdictClass: "pill pill-fail",
    verdictSub: "Refuses to claim success; offers retry.",
  },
};

async function runDemoScenario(id) {
  const scenario = PLAYGROUND_SCENARIOS.find((s) => s.id === id) || PLAYGROUND_SCENARIOS[1];
  const copy = DEMO_COPY[scenario.id] || DEMO_COPY["write-mismatch"];
  const result = await scenario.run();

  if ($("playgroundRequest")) $("playgroundRequest").textContent = scenario.request;
  if ($("pipeClaim")) $("pipeClaim").textContent = copy.claim;
  if ($("pipeClaimSub")) $("pipeClaimSub").textContent = copy.claimSub;
  if ($("pipeCheck")) $("pipeCheck").textContent = copy.check;
  if ($("pipeCheckSub")) $("pipeCheckSub").textContent = copy.checkSub;
  if ($("pipeVerdict")) {
    $("pipeVerdict").textContent =
      result.status === VERIFIED
        ? "✓ VERIFIED"
        : result.status === CONTRADICTED
          ? "✕ CONTRADICTED"
          : "⚠ UNVERIFIED";
    $("pipeVerdict").className = copy.verdictClass;
  }
  if ($("pipeVerdictSub")) $("pipeVerdictSub").textContent = copy.verdictSub;
  if ($("playgroundEvidence")) {
    $("playgroundEvidence").textContent = JSON.stringify(
      {
        engine: "verify-core.js (live, in-browser, zero network)",
        action: result.action,
        verdict: result.status,
        detail: result.detail,
        flags: result.flags,
        evidence: result.evidence,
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
  btn.addEventListener("click", () => void runDemoScenario(btn.dataset.scenario));
}
void runDemoScenario("write-mismatch");

// ── Simple Privacy Switches ───────────────────────────────────────────
const privacyState = { cloud: false, search: false, messaging: false };

function updatePrivacy() {
  const active = [];
  if (privacyState.cloud) active.push("Prompts go to your chosen cloud model");
  if (privacyState.search) active.push("Queries go to web search");
  if (privacyState.messaging) active.push("Replies travel via messaging apps");

  const label = $("externalBoxLabel");
  const summary = $("privacySummary");
  const box = $("externalBox");
  if (active.length === 0) {
    if (label) {
      label.textContent = "OFF BY DEFAULT";
      label.style.color = "var(--muted)";
    }
    if (summary) summary.textContent = "Nothing leaves your computer with default settings.";
    if (box) box.classList.remove("is-active");
  } else {
    if (label) {
      label.textContent = "LEAVES YOUR DEVICE";
      label.style.color = "var(--warn)";
    }
    if (summary) summary.textContent = active.join(" · ") + ".";
    if (box) box.classList.add("is-active");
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

// ── Quick Start OS Switcher ───────────────────────────────────────────
const INSTALL = {
  windows: {
    label: "WINDOWS 10/11 · POWERSHELL",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo      # instant preview (no model needed)\nnpm run desktop   # run full Windows assistant",
    note: "Run npm run setup first when you are ready to connect Ollama for real local AI.",
  },
  macos: {
    label: "MACOS · TERMINAL",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo   # instant preview (no model needed)\nnpm start      # run web UI, CLI & channels",
    note: "Run npm run setup first to configure Ollama. Native tray widget is Windows-only.",
  },
  linux: {
    label: "LINUX · BASH",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo   # instant preview (no model needed)\nnpm start      # run web UI, CLI & channels",
    note: "Run npm run setup first to configure Ollama. Works offline after setup.",
  },
};

function renderInstall(os) {
  const spec = INSTALL[os] || INSTALL.windows;
  if ($("installOsLabel")) $("installOsLabel").textContent = spec.label;
  if ($("installCommands")) $("installCommands").textContent = spec.cmd;
  if ($("installNote")) $("installNote").textContent = spec.note;
}

for (const btn of document.querySelectorAll("[data-install-os]")) {
  btn.addEventListener("click", () => {
    for (const b of document.querySelectorAll("[data-install-os]")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    renderInstall(btn.dataset.installOs);
  });
}
renderInstall("windows");

// ── Simple 1-row Model Picker ─────────────────────────────────────────
function updateModelPicker() {
  const select = $("advRam");
  const out = $("modelPickOut");
  if (!select || !out) return;
  const rec = computeHardwareRecommendation({ ramGb: Number(select.value) });
  out.textContent = `${rec.model} · ~${rec.approxDownloadGb} GB`;
}
$("advRam")?.addEventListener("change", updateModelPicker);
updateModelPicker();

// ── Hydrate suite count from site-data.json ───────────────────────────
async function hydrateSuiteCount() {
  try {
    const res = await fetch("data/site-data.json", { cache: "no-cache" });
    if (!res.ok) return;
    const data = await res.json();
    const s = data.benchmarks?.suite;
    if (s && $("suiteSummary")) {
      $("suiteSummary").textContent = `Full suite: ${s.pass}/${s.tests} passing (${s.files} files).`;
    }
  } catch {
    // static fallback stays visible
  }
}
void hydrateSuiteCount();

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
  if (!event.persisted) motion?.destroy();
});
