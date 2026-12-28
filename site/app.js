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

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("data-") || k.startsWith("aria-") || k === "role" || k === "type" || k === "href") {
      node.setAttribute(k, String(v));
    } else if (k in node) {
      node[k] = v;
    }
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

// ── Visualizer / Living Intelligence Core ─────────────────────────────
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

const PHASE_COPY = {
  idle: [
    "Here, with you.",
    "Quiet local presence. No microphone or model is active on this website.",
  ],
  listening: [
    "Listening, in motion.",
    "Silent synthetic preview. Real voice input stays opt-in inside the local host.",
  ],
  thinking: [
    "Following the thread.",
    "Synthetic reasoning state — routing decides fast path vs local model.",
  ],
  speaking: [
    "A thought, out loud.",
    "Silent animation preview. Zero audio playback or capture on this page.",
  ],
  approval: [
    "Your call. Always.",
    "Permission gate active — sensitive tools pause until you explicitly approve.",
  ],
  error: [
    "Caught before claiming done.",
    "Interrupted or contradicted state — honest status replaces silent success.",
  ],
};

function setCorePhase(phase) {
  const copy = PHASE_COPY[phase] || PHASE_COPY.idle;
  activePhase = phase in PHASE_COPY ? phase : "idle";
  const engine = $("voiceEngine");
  if (engine) engine.dataset.phase = activePhase;
  motion?.setState(activePhase);
  if ($("phaseTitle")) $("phaseTitle").textContent = copy[0];
  if ($("phaseCopy")) $("phaseCopy").textContent = copy[1];
  for (const b of document.querySelectorAll("button[data-phase]")) {
    b.setAttribute("aria-pressed", String(b.dataset.phase === activePhase));
  }
}

for (const button of document.querySelectorAll("button[data-phase]")) {
  button.addEventListener("click", () => setCorePhase(button.dataset.phase));
}

const NODE_INFO = {
  request: ["Request", "idle", "User asks in English, Tamil, or Hindi via web UI, CLI, or Windows voice host."],
  documents: ["Documents", "thinking", "Bounded local search finds grounded passages with source provenance — zero upload."],
  model: ["Local Model", "thinking", "Ollama runs qwen3:4b (or your chosen model). Simple fast-path intents skip the model."],
  memory: ["Memory", "idle", "Saved preferences and notes stay in local state. Style never overrides safety rules."],
  permission: ["Permission", "approval", "Risk classifier checks every action; sensitive edits pause for your explicit decision."],
  verify: ["Verifier", "speaking", "Independent read-back confirms disk/store state before replying 'done'."],
};

for (const node of document.querySelectorAll("[data-node]")) {
  node.addEventListener("click", () => {
    const info = NODE_INFO[node.dataset.node];
    if (!info) return;
    for (const n of document.querySelectorAll("[data-node]")) {
      n.setAttribute("aria-pressed", String(n === node));
    }
    setCorePhase(info[1]);
    if ($("phaseTitle")) $("phaseTitle").textContent = `${info[0]} node active`;
    if ($("phaseCopy")) $("phaseCopy").textContent = info[2];
  });
}

// ── Execution Journey Strip ───────────────────────────────────────────
const JOURNEY_STEPS = [
  ["01", "You ask", "Web, CLI, messaging, or Windows voice hotkey captures your request.", "listening", "Step 1: Zero hidden wake-word recording; microphone starts muted until opt-in."],
  ["02", "Route", "Deterministic fast path handles time, status, reminders & Indic commands in ~4.3 ms median.", "thinking", "Step 2: Ambiguous or open-ended requests fall back to your configured Ollama model."],
  ["03", "Retrieve", "Local documents and saved memory attach grounded context without leaving your machine.", "thinking", "Step 3: Coverage gating rejects unsupported no-answer queries (3/3 empty, 0 false positives)."],
  ["04", "Approve", "Permission gate pauses sensitive writes, commands, or external sends for explicit review.", "approval", "Step 4: Read-only checks stay smooth; denied or out-of-workspace paths stay blocked."],
  ["05", "Execute", "Tool runs inside workspace boundaries and logs an immutable action ledger entry.", "speaking", "Step 5: Tool output is treated as a CLAIM — never as final proof."],
  ["06", "Verify", "Independent read-back compares expected vs actual state; recovery stays ready on mismatch.", "error", "Step 6: 20/20 injected verification faults caught with 0 silent wrong-successes."],
];

const journeyStrip = $("journeyStrip");
const journeyDetail = $("journeyDetail");
if (journeyStrip && journeyDetail) {
  JOURNEY_STEPS.forEach(([num, label, short, phase, detail], idx) => {
    const btn = el(
      "button",
      { type: "button", class: "journey-step", "aria-pressed": String(idx === 0) },
      el("span", { class: "num", text: num }),
      el("strong", { text: label }),
      el("span", { text: short })
    );
    btn.addEventListener("click", () => {
      for (const s of journeyStrip.querySelectorAll(".journey-step")) {
        s.setAttribute("aria-pressed", String(s === btn));
      }
      journeyDetail.replaceChildren(
        el("span", { text: detail }),
        el("span", { class: "pill pill-cyan", text: `State: ${phase}` })
      );
      setCorePhase(phase);
    });
    journeyStrip.append(btn);
  });
}

// ── Interactive Verification Playground (Real verify-core.js) ─────────
let currentScenario = PLAYGROUND_SCENARIOS[1]; // Default to "Incorrect file contents" — the wow moment!
let showEvidence = true;

function statusPill(status) {
  if (status === VERIFIED) return el("span", { class: "pill pill-ok", text: "✓ VERIFIED" });
  if (status === CONTRADICTED) return el("span", { class: "pill pill-fail", text: "✕ CONTRADICTED" });
  return el("span", { class: "pill pill-warn", text: "⚠ UNVERIFIED" });
}

function renderScenarioButtons() {
  const list = $("scenarioList");
  if (!list) return;
  const frag = document.createDocumentFragment();
  for (const sc of PLAYGROUND_SCENARIOS) {
    const isFail = sc.id !== "write-ok";
    const btn = el(
      "button",
      { type: "button", class: "scenario-btn", "aria-pressed": String(sc.id === currentScenario.id) },
      el("div", {}, el("strong", { text: sc.title }), el("small", { text: sc.short })),
      el("span", {
        class: `pill ${isFail ? "pill-warn" : "pill-ok"}`,
        text: isFail ? "Fault" : "Clean",
      })
    );
    btn.addEventListener("click", () => {
      currentScenario = sc;
      renderScenarioButtons();
      void runCurrentScenario();
    });
    frag.append(btn);
  }
  list.replaceChildren(frag);
}

async function runCurrentScenario() {
  const trace = $("playgroundTrace");
  const reqEl = $("playgroundRequest");
  const evEl = $("playgroundEvidence");
  const announce = $("playgroundStatus");
  if (!trace || !reqEl || !evEl) return;

  reqEl.textContent = currentScenario.request;
  const result = await currentScenario.run();

  const rows = [
    ["Request understood", el("span", { class: "pill pill-ok", text: "Completed" })],
    [
      "Permission requested",
      el("span", {
        class: `pill ${currentScenario.id === "perm-denied" ? "pill-fail" : "pill-ok"}`,
        text: currentScenario.permission,
      }),
    ],
    [
      "Tool operation",
      el("span", {
        class: `pill ${currentScenario.id === "perm-denied" || currentScenario.id === "interrupted" ? "pill-warn" : "pill-cyan"}`,
        text: currentScenario.toolClaim,
      }),
    ],
    [
      "Independent verification",
      el("span", { text: result.detail }),
    ],
    ["Final result", statusPill(result.status)],
    ["Recovery", el("span", { class: "muted", text: currentScenario.recovery })],
  ];

  const frag = document.createDocumentFragment();
  for (const [label, right] of rows) {
    frag.append(
      el(
        "div",
        { class: "trace-row" },
        el("div", { class: "step-name", text: label }),
        el("div", { class: "step-status" }, right)
      )
    );
  }
  trace.replaceChildren(frag);

  evEl.hidden = !showEvidence;
  evEl.textContent = JSON.stringify(
    {
      engine: "verify-core.js (live in browser, zero network)",
      action: result.action,
      verdict: result.status,
      executionStatus: result.executionStatus,
      flags: result.flags,
      evidence: result.evidence,
      readBackMs: result.ms,
    },
    null,
    2
  );

  if (announce) {
    announce.textContent = `${currentScenario.title}: ${result.status.toUpperCase()} — ${result.detail}`;
  }
}

$("btnRunExample")?.addEventListener("click", () => void runCurrentScenario());
$("btnInjectFailure")?.addEventListener("click", () => {
  const next = PLAYGROUND_SCENARIOS.find((s) => s.id === currentScenario.failureId) || PLAYGROUND_SCENARIOS[1];
  currentScenario = next;
  renderScenarioButtons();
  void runCurrentScenario();
});
$("btnInspectEvidence")?.addEventListener("click", () => {
  showEvidence = !showEvidence;
  const ev = $("playgroundEvidence");
  if (ev) ev.hidden = !showEvidence;
});
$("btnResetPlayground")?.addEventListener("click", () => {
  currentScenario = PLAYGROUND_SCENARIOS[0];
  showEvidence = true;
  renderScenarioButtons();
  void runCurrentScenario();
});

renderScenarioButtons();
void runCurrentScenario();

// ── Performance & Evidence Dashboard ──────────────────────────────────
let siteData = null;

function buildBenchTabs(data) {
  const fp = data?.benchmarks?.fastPath || { matched: 31, positives: 31, negatives: 28, wrong_routes: 0, medianLatencyMs: 4.3, p95LatencyMs: 7.9, latencySamples: 50, corpus: 59 };
  const ver = data?.benchmarks?.verification || { injectedFaults: 20, detectedFaults: 20, silentWrongSuccesses: 0, readBackMedianMs: 0.28, readBackP95Ms: 0.69, readBackSamples: 100 };
  const ret = data?.benchmarks?.retrieval || { answerable: 7, no_answer: 3, no_answer_empty: 3, false_positives: 0, recall_at_1: 0.9286, recall_at_5: 1, mrr_at_5: 1 };
  const sp = data?.benchmarks?.speech || { utterances: 48, overall_accuracy: 0.7917, wer: 0.0974, clean: 1, accented: 0.75, noisy: 0.6667, numbers_names: 0.7 };
  const suite = data?.benchmarks?.suite || { tests: 1667, pass: 1667, fail: 0, files: 170 };
  const date = data?.measuredDate || "2026-12-28";

  return {
    execution: {
      title: "Verified execution & read-back safety",
      intro: "Every side-effect tool claim is checked by an independent read-back evaluator before Quasnooze reports success.",
      bars: [
        ["Injected faults detected", (ver.detectedFaults / ver.injectedFaults) * 100, `${ver.detectedFaults}/${ver.injectedFaults}`, "ok"],
        ["Silent wrong-successes", (ver.silentWrongSuccesses / ver.injectedFaults) * 100, `${ver.silentWrongSuccesses}/${ver.injectedFaults}`, "ok"],
        ["Full regression suite", (suite.pass / suite.tests) * 100, `${suite.pass}/${suite.tests}`, "ok"],
      ],
      meta: [
        ["Sample size", `${ver.injectedFaults} injected faults + ${ver.readBackSamples} timed writes`],
        ["Read-back latency", `p50 ${ver.readBackMedianMs} ms / p95 ${ver.readBackP95Ms} ms`],
        ["Last measured", date],
        ["Dataset", "public/verify-core.js + test/verify.test.js"],
        ["Environment", "Node.js >=22, offline sandbox"],
        ["Limitations", "Tests contract evaluators & local adapters; external apps without read-back report UNVERIFIED."],
      ],
      cmd: "node --test test/verify.test.js",
      source: "https://github.com/Quasynvo/Quasnooze/blob/main/docs/VERIFIED-EXECUTION.md",
    },
    reasoning: {
      title: "Deterministic fast-path routing & conversation bench",
      intro: "Simple high-confidence commands skip model inference altogether. Ambiguous phrasings must NOT trigger accidental actions.",
      bars: [
        ["Labelled intents matched", (fp.matched / fp.positives) * 100, `${fp.matched}/${fp.positives}`, "ok"],
        ["Wrong routes on negatives", (fp.wrong_routes / fp.negatives) * 100, `${fp.wrong_routes}/${fp.negatives}`, "ok"],
        ["Conversation bench gated", 100, `${data?.benchmarks?.conversation?.passed ?? 60}/${data?.benchmarks?.conversation?.gated ?? 60}`, "ok"],
      ],
      meta: [
        ["Sample size", `${fp.corpus} fast-path utterances; ${fp.latencySamples} latency turns; 60 conv turns`],
        ["Median / p95 latency", `${fp.medianLatencyMs} ms / ${fp.p95LatencyMs} ms`],
        ["Last measured", date],
        ["Dataset", "test-fixtures/fast-path-corpus.json"],
        ["Environment", "Offline deterministic router + in-process mock brain"],
        ["Limitations", "Conversation bench tests the pipeline, NOT raw LLM IQ or cloud model quality."],
      ],
      cmd: "node scripts/fast-path-eval.js",
      source: "https://github.com/Quasynvo/Quasnooze/blob/main/docs/FAST-PATH-EVAL.md",
    },
    retrieval: {
      title: "Local document retrieval & no-answer rejection",
      intro: "Coverage gating refuses weak matches so Quasnooze says 'not found' instead of fabricating citations.",
      bars: [
        ["Recall@1", ret.recall_at_1 * 100, `${(ret.recall_at_1 * 100).toFixed(1)}%`, "ok"],
        ["Recall@5", ret.recall_at_5 * 100, `${(ret.recall_at_5 * 100).toFixed(0)}%`, "ok"],
        ["No-answer properly empty", (ret.no_answer_empty / ret.no_answer) * 100, `${ret.no_answer_empty}/${ret.no_answer}`, "ok"],
      ],
      meta: [
        ["Sample size", `${ret.answerable} answerable + ${ret.no_answer} no-answer queries`],
        ["MRR@5 / false positives", `${ret.mrr_at_5.toFixed(2)} / ${ret.false_positives}`],
        ["Last measured", date],
        ["Dataset", "Versioned synthetic fixtures in test-fixtures/documents/"],
        ["Environment", "Local keyword + coverage gate, zero vector cloud"],
        ["Limitations", "Small corpus (n=10); does not guarantee citation accuracy on noisy scans or OCR errors."],
      ],
      cmd: "node scripts/evaluate-retrieval.js",
      source: "https://github.com/Quasynvo/Quasnooze/blob/main/docs/RETRIEVAL-BASELINE-V1.md",
    },
    voice: {
      title: "Speech command accuracy (synthetic text hypotheses)",
      intro: "Reported separately from WER because one wrong digit turns a 15-minute reminder into 50 minutes. Weakest slice kept visible on purpose.",
      bars: [
        ["Clean transcripts (n=14)", sp.clean * 100, `${(sp.clean * 100).toFixed(0)}%`, "ok"],
        ["Accented transcripts (n=12)", sp.accented * 100, `${(sp.accented * 100).toFixed(0)}%`, "warn"],
        ["Numbers & names (n=10)", sp.numbers_names * 100, `${(sp.numbers_names * 100).toFixed(0)}%`, "warn"],
        ["Noisy transcripts (n=12)", sp.noisy * 100, `${(sp.noisy * 100).toFixed(1)}%`, "fail"],
      ],
      meta: [
        ["Sample size", `${sp.utterances} synthetic utterances (CC0-1.0)`],
        ["Overall accuracy / WER", `${(sp.overall_accuracy * 100).toFixed(1)}% / ${(sp.wer * 100).toFixed(1)}%`],
        ["Physical Windows mic", "WITHHELD — not yet run on real hardware"],
        ["Last measured", date],
        ["Dataset", "Hand-authored text hypotheses"],
        ["Limitations", "NOT a measurement of real microphones, acoustic noise, or wake-word false accepts."],
      ],
      cmd: "node scripts/evaluate-speech.js",
      source: "https://github.com/Quasynvo/Quasnooze/blob/main/docs/SPEECH-BASELINE-V1.md",
    },
    privacy: {
      title: "Zero-egress defaults & audit controls",
      intro: "Local telemetry preview is allowlist-only with willSend: false. Optional cloud/network features require explicit opt-in.",
      bars: [
        ["Default outbound telemetry", 0, "0 bytes", "ok"],
        ["Mandatory third-party trackers", 0, "0", "ok"],
        ["Static website CDN scripts", 0, "0", "ok"],
      ],
      meta: [
        ["Telemetry contract", "src/telemetry-preview.js (allowlist-only, disabled by default)"],
        ["API proof", "GET /api/telemetry/preview → willSend: false"],
        ["Policy engine", "src/control/team-policy.js (non-widening)"],
        ["Last measured", date],
        ["Environment", "Automated audit + Trust Center Chromium E2E"],
        ["Limitations", "Local store is not automatically encrypted; JS plugins run with process privileges."],
      ],
      cmd: "node scripts/audit.js",
      source: "https://github.com/Quasynvo/Quasnooze/blob/main/docs/AUDIT.md",
    },
    hardware: {
      title: "Hardware profile & model tiering",
      intro: "Pure RAM/disk thresholds from src/model-choice.js avoid swapping on everyday laptops. Physical GPU/audio benches remain pending.",
      bars: [
        ["Compact <6 GB (qwen3:1.7b)", 28, "~1.4 GB", "ok"],
        ["Balanced 6–11 GB (qwen3:4b)", 50, "~2.6 GB", "ok"],
        ["Capable 12+ GB (qwen3:8b)", 100, "~5.2 GB", "cyan"],
      ],
      meta: [
        ["Default model", "qwen3:4b (numCtx: 8192)"],
        ["Disk safety margin", "Warns when free disk < download + 2.0 GB"],
        ["Hardware acceptance", "NOT RUN (Windows mic, wake-word, screen reader)"],
        ["Last measured", date],
        ["Source module", "src/model-choice.js"],
        ["Limitations", "Download sizes are estimates for listed Ollama tags; custom model tags show 'size unknown'."],
      ],
      cmd: "node bin/quasnooze.js capabilities",
      source: "https://github.com/Quasynvo/Quasnooze/blob/main/src/model-choice.js",
    },
  };
}

let activeBenchTab = "execution";

function renderBenchPanel() {
  const panel = $("benchPanel");
  if (!panel) return;
  const tabs = buildBenchTabs(siteData);
  const spec = tabs[activeBenchTab] || tabs.execution;

  const barsWrap = el("div", { style: "display:grid;gap:12px" });
  for (const [label, pct, val, tone] of spec.bars) {
    const fill = el("div", { class: `bar-fill ${tone === "cyan" ? "" : tone}` });
    fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    barsWrap.append(
      el(
        "div",
        { class: "bar-row" },
        el("span", { text: label }),
        el("div", { class: "bar-track" }, fill),
        el("strong", { class: "tabular", style: "text-align:right", text: val })
      )
    );
  }

  const metaWrap = el("div", { class: "meta-grid" });
  for (const [k, v] of spec.meta) {
    metaWrap.append(el("div", {}, el("strong", { text: k }), el("span", { text: v })));
  }

  const cmdCode = el("code", { id: "benchCmdCode", text: spec.cmd });
  const copyBtn = el("button", { type: "button", class: "btn btn-sm", text: "Copy" });
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(spec.cmd);
      copyBtn.textContent = "Copied";
      setTimeout(() => { copyBtn.textContent = "Copy"; }, 1600);
    } catch {
      copyBtn.textContent = "Select text";
    }
  });

  panel.replaceChildren(
    el("div", {}, el("h3", { text: spec.title }), el("p", { class: "muted", style: "margin:6px 0 0", text: spec.intro })),
    barsWrap,
    el("div", { class: "cmd-inline" }, cmdCode, copyBtn),
    metaWrap,
    el("div", {}, el("a", { class: "text-link", href: spec.source, text: "Inspect methodology & source report ↗" }))
  );
}

for (const btn of document.querySelectorAll("[data-bench]")) {
  btn.addEventListener("click", () => {
    activeBenchTab = btn.dataset.bench;
    for (const b of document.querySelectorAll("[data-bench]")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    renderBenchPanel();
  });
}
renderBenchPanel();

// ── Interactive Product Showcase (8 capabilities) ─────────────────────
const memoryState = { note: "Prefer concise bullet summaries." };
let fileOrgApplied = false;
let permissionDecision = "pending";
const taskList = ["Review PR #384 Trust Center panels"];

const SHOWCASE_ITEMS = {
  conversation: {
    tag: "01 / CONVERSATION",
    title: "Ask follow-ups without losing context.",
    copy: "Multi-turn local conversation remembers the active thread while keeping clear boundaries between chat and executable tools.",
    render: () =>
      el(
        "div",
        { class: "showcase-sim" },
        el("div", { class: "pill pill-cyan", text: "User: Summarize Friday's launch checklist." }),
        el("div", { class: "card", style: "padding:12px", text: "Quasnooze: 1) Tag v1.0.0, 2) Verify npm tarball smokes, 3) Confirm docs/RESULTS.md matches baseline." }),
        el("div", { class: "pill pill-violet", text: "User: Turn item 3 into a quick command." }),
        el("div", { class: "evidence-box", text: "npm run bench:check\n→ bench: fresh" })
      ),
  },
  documents: {
    tag: "02 / DOCUMENTS",
    title: "Find grounded evidence inside local files.",
    copy: "Retrieval stays on your device and attaches source provenance. When files do not contain an answer, coverage gating returns empty instead of guessing.",
    render: () => {
      const out = el("div", { class: "evidence-box", text: "Query: 'Where is the hardware status documented?'\n\nMatch 1 · docs/RESULTS.md (§1 row 9)\n  \"Physical-microphone acceptance: withheld — not yet run on hardware\"\n\nCoverage: 100% · External upload: 0 bytes" });
      const b1 = el("button", { type: "button", class: "btn btn-sm", text: "Query: hardware status" });
      const b2 = el("button", { type: "button", class: "btn btn-sm", text: "Query: unrelated topic" });
      b1.addEventListener("click", () => {
        out.textContent = "Query: 'Where is the hardware status documented?'\n\nMatch 1 · docs/RESULTS.md (§1 row 9)\n  \"Physical-microphone acceptance: withheld — not yet run on hardware\"\n\nCoverage: 100% · External upload: 0 bytes";
      });
      b2.addEventListener("click", () => {
        out.textContent = "Query: 'What was last week's stock price?'\n\nNo grounded match met coverage threshold (>=50% query terms).\nReturning empty rather than fabricating a citation.";
      });
      return el("div", { class: "showcase-sim" }, el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, b1, b2), out);
    },
  },
  files: {
    tag: "03 / FILE MANAGEMENT",
    title: "Preview changes first. Reverse them anytime.",
    copy: "File organization plans show every source and destination before moving a single byte, storing SHA-256 hashes for rollback.",
    render: () => {
      const status = el("div", {
        class: "evidence-box",
        text: fileOrgApplied
          ? "APPLIED (2 files moved, SHA-256 verified):\n  Downloads/invoice-2026.pdf → Finance/invoice-2026.pdf\n  Downloads/notes.md         → Work/notes.md"
          : "PREVIEW (0 files modified yet):\n  Downloads/invoice-2026.pdf → Finance/invoice-2026.pdf\n  Downloads/notes.md         → Work/notes.md",
      });
      const toggle = el("button", {
        type: "button",
        class: "btn btn-sm btn-primary",
        text: fileOrgApplied ? "Undo / reverse plan" : "Apply previewed plan",
      });
      toggle.addEventListener("click", () => {
        fileOrgApplied = !fileOrgApplied;
        toggle.textContent = fileOrgApplied ? "Undo / reverse plan" : "Apply previewed plan";
        status.textContent = fileOrgApplied
          ? "APPLIED (2 files moved, SHA-256 verified):\n  Downloads/invoice-2026.pdf → Finance/invoice-2026.pdf\n  Downloads/notes.md         → Work/notes.md"
          : "REVERSED (rollback verified):\n  Finance/invoice-2026.pdf → Downloads/invoice-2026.pdf\n  Work/notes.md            → Downloads/notes.md";
      });
      return el("div", { class: "showcase-sim" }, status, toggle);
    },
  },
  memory: {
    tag: "04 / MEMORY",
    title: "Save, recall, and forget preferences locally.",
    copy: "Your memory entries stay local and transparent. Preferences shape tone and formatting — never permissions or safety boundaries.",
    render: () => {
      const out = el("div", { class: "evidence-box", text: memoryState.note ? `Stored locally:\n  preference.style = "${memoryState.note}"` : "Memory empty — forgotten." });
      const saveBtn = el("button", { type: "button", class: "btn btn-sm", text: "Save preference" });
      const forgetBtn = el("button", { type: "button", class: "btn btn-sm", text: "Forget preference" });
      saveBtn.addEventListener("click", () => {
        memoryState.note = "Prefer concise bullet summaries.";
        out.textContent = `Stored locally:\n  preference.style = "${memoryState.note}"`;
      });
      forgetBtn.addEventListener("click", () => {
        memoryState.note = "";
        out.textContent = "Memory empty — forgotten locally.";
      });
      return el("div", { class: "showcase-sim" }, out, el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, saveBtn, forgetBtn));
    },
  },
  voice: {
    tag: "05 / VOICE",
    title: "Explore voice states & barge-in interruption.",
    copy: "The Fluid Motion Voice Engine reflects real state transitions. On this website, previews stay silent with zero microphone access.",
    render: () => {
      const wrap = el("div", { class: "showcase-sim" });
      const info = el("div", { class: "evidence-box", text: `Current core state: ${activePhase}\nMicrophone on this site: OFF (synthetic preview only).` });
      const row = el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" });
      for (const p of ["idle", "listening", "thinking", "speaking", "error"]) {
        const b = el("button", { type: "button", class: "btn btn-sm", text: p === "error" ? "Interrupt" : p });
        b.addEventListener("click", () => {
          setCorePhase(p);
          info.textContent = `Current core state: ${p}\nMicrophone on this site: OFF (synthetic preview only).`;
        });
        row.append(b);
      }
      wrap.append(row, info);
      return wrap;
    },
  },
  dev: {
    tag: "06 / DEVELOPER TOOLS",
    title: "Inspect repo capabilities & verification MCP.",
    copy: "Drop portable read-back verification into any Node.js or MCP agent workflow without adopting the whole desktop assistant.",
    render: () =>
      el(
        "div",
        { class: "showcase-sim" },
        el("div", { class: "evidence-box", text: "$ node bin/quasnooze.js capabilities\n  maturity: ENGINEERING_PREVIEW (productionReady: false)\n  capabilities: 21 registered modules\n  verify-mcp: stdio MCP server (bin/verify-mcp.js)" }),
        el("a", { class: "text-link", href: "developers/", text: "Explore SDK, MCP & CLI docs ↗" })
      ),
  },
  productivity: {
    tag: "07 / PRODUCTIVITY",
    title: "Create tasks & reminders with read-back.",
    copy: "Deterministic task & reminder tools work completely offline — and confirm the stored record rather than trusting a blind success return.",
    render: () => {
      const list = el("div", { class: "evidence-box", text: taskList.map((t, i) => `${i + 1}. [ ] ${t}`).join("\n") });
      const add = el("button", { type: "button", class: "btn btn-sm btn-primary", text: "Add sample reminder" });
      add.addEventListener("click", () => {
        if (taskList.length < 4) taskList.push("Backup local notes at 18:00");
        list.textContent = taskList.map((t, i) => `${i + 1}. [ ] ${t}`).join("\n") + "\n\nRead-back: single matching record confirmed.";
      });
      return el("div", { class: "showcase-sim" }, list, add);
    },
  },
  permissions: {
    tag: "08 / PERMISSIONS",
    title: "Inspect, approve, or deny sensitive actions.",
    copy: "High-impact actions pause with plain-language previews before running. Denying leaves zero side effects on disk.",
    render: () => {
      const box = el("div", { class: "evidence-box", text: `Pending request: overwrite settings.json\nRisk tier: WRITE · Decision: ${permissionDecision.toUpperCase()}` });
      const approve = el("button", { type: "button", class: "btn btn-sm", text: "Approve once" });
      const deny = el("button", { type: "button", class: "btn btn-sm", text: "Deny action" });
      approve.addEventListener("click", () => {
        permissionDecision = "approved (read-back required)";
        box.textContent = `Request: overwrite settings.json\nDecision: ${permissionDecision}\nNext step: write + verify SHA-256 read-back.`;
      });
      deny.addEventListener("click", () => {
        permissionDecision = "denied — zero files changed";
        box.textContent = `Request: overwrite settings.json\nDecision: ${permissionDecision}\nAudit receipt: BLOCKED_BY_USER.`;
      });
      return el("div", { class: "showcase-sim" }, box, el("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, approve, deny));
    },
  },
};

function renderShowcase(key) {
  const host = $("showcaseBody");
  const item = SHOWCASE_ITEMS[key] || SHOWCASE_ITEMS.conversation;
  if (!host) return;
  host.replaceChildren(
    el(
      "div",
      {},
      el("span", { class: "pill pill-cyan", text: item.tag }),
      el("h3", { style: "margin:14px 0 10px;font-size:1.5rem", text: item.title }),
      el("p", { class: "muted", style: "margin:0", text: item.copy }),
      el("p", { class: "muted", style: "margin:14px 0 0;font-size:12.5px", text: "Synthetic interactive preview — zero file uploads, zero microphone access." })
    ),
    item.render()
  );
}

for (const btn of document.querySelectorAll("[data-showcase]")) {
  btn.addEventListener("click", () => {
    for (const b of document.querySelectorAll("[data-showcase]")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    renderShowcase(btn.dataset.showcase);
  });
}
renderShowcase("conversation");

// ── Privacy Boundary Diagram ──────────────────────────────────────────
const privacyState = {
  ollama: true,
  docs: true,
  cloud: false,
  search: false,
  messaging: false,
  browserSpeech: false,
};

function updatePrivacyDiagram() {
  const egressItems = [];
  if (privacyState.cloud) egressItems.push("Prompts/context sent to configured cloud LLM provider");
  if (privacyState.search) egressItems.push("Search queries sent to external search endpoint");
  if (privacyState.messaging) egressItems.push("Replies transmitted through configured messaging channel");
  if (privacyState.browserSpeech) egressItems.push("Audio/speech may be processed by browser vendor");

  const setPath = (id, on, warn = false) => {
    const node = $(id);
    if (!node) return;
    node.setAttribute("stroke-opacity", on ? "1" : "0.14");
    node.setAttribute("stroke-width", on ? "3" : "1.5");
    if (warn) node.classList.toggle("flow-active", on);
  };
  setPath("pathOllama", privacyState.ollama, false);
  setPath("pathDocs", privacyState.docs, false);
  setPath("pathCloud", privacyState.cloud, true);
  setPath("pathSearch", privacyState.search, true);
  setPath("pathMessaging", privacyState.messaging, true);
  setPath("pathBrowserSpeech", privacyState.browserSpeech, true);

  const badge = $("privacyBadge");
  const summary = $("privacySummary");
  if (badge) {
    if (egressItems.length === 0) {
      badge.className = "pill pill-ok";
      badge.textContent = "On-device only — 0 external paths enabled";
    } else {
      badge.className = "pill pill-warn";
      badge.textContent = `${egressItems.length} optional external path${egressItems.length === 1 ? "" : "s"} active`;
    }
  }
  if (summary) {
    if (egressItems.length === 0) {
      summary.textContent = "With default local settings (Ollama + local doc search), prompts, documents, memory, and tool receipts stay on your computer.";
    } else {
      summary.textContent = "Active external boundaries: " + egressItems.join(" · ") + ".";
    }
  }
}

for (const sw of document.querySelectorAll("[data-privacy-toggle]")) {
  sw.addEventListener("click", () => {
    const key = sw.dataset.privacyToggle;
    privacyState[key] = !privacyState[key];
    sw.setAttribute("aria-checked", String(privacyState[key]));
    updatePrivacyDiagram();
  });
}
updatePrivacyDiagram();

// ── OS Install Tabs ───────────────────────────────────────────────────
const INSTALL_CMDS = {
  windows: {
    label: "WINDOWS 10/11 · POWERSHELL",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo     # scripted preview — no model, no keys\nnpm run setup    # guided config & Ollama check\nnpm run doctor   # verify local runtime\nnpm run desktop  # native Windows tray + web UI",
    note: "Requires Node.js 22+ and Git. Ollama optional for demo, needed for real local reasoning. Git checkout is recommended until an npm release is published and verified.",
  },
  macos: {
    label: "MACOS · TERMINAL",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo     # scripted preview — no model, no keys\nnpm run setup\nnpm run doctor\nnpm start        # web UI, CLI & local API",
    note: "Requires Node.js 22+. The native Windows tray/voice host is Windows-only; macOS runs the full local web UI, CLI, documents, verification & channels.",
  },
  linux: {
    label: "LINUX · BASH",
    cmd: "git clone https://github.com/Quasynvo/Quasnooze.git\ncd Quasnooze\nnpm run demo     # scripted preview — no model, no keys\nnpm run setup\nnpm run doctor\nnpm start        # web UI, CLI & local API",
    note: "Requires Node.js 22+. Works offline after dependencies install; add Ollama for local model inference.",
  },
};

function renderInstallTab(os) {
  const spec = INSTALL_CMDS[os] || INSTALL_CMDS.windows;
  if ($("installOsLabel")) $("installOsLabel").textContent = spec.label;
  if ($("installCommands")) $("installCommands").textContent = spec.cmd;
  if ($("installNote")) $("installNote").textContent = spec.note;
}

for (const btn of document.querySelectorAll("[data-install-os]")) {
  btn.addEventListener("click", () => {
    for (const b of document.querySelectorAll("[data-install-os]")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    renderInstallTab(btn.dataset.installOs);
  });
}
renderInstallTab("windows");

// ── Personalized Hardware Recommendation ──────────────────────────────
function updateAdvisor() {
  const out = $("advisorOutput");
  if (!out) return;
  const rec = computeHardwareRecommendation({
    os: $("advOs")?.value || "windows",
    ramGb: Number($("advRam")?.value || 8),
    freeDiskGb: Number($("advDisk")?.value || 25),
    gpu: $("advGpu")?.value || "integrated",
    language: $("advLang")?.value || "en",
    task: $("advTask")?.value || "everyday",
    offlineOnly: $("advOffline")?.value !== "hybrid",
  });

  const children = [
    el(
      "div",
      { style: "display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap" },
      el("div", {}, el("span", { class: "pill pill-cyan", text: `Tier: ${rec.tier}` }), el("h3", { style: "margin-top:10px;font-size:1.45rem", text: `Recommended: ${rec.model}` })),
      el("span", { class: "pill pill-violet tabular", text: `~${rec.approxDownloadGb} GB download` })
    ),
    el("p", { class: "muted", style: "margin:8px 0 0", text: rec.reason }),
  ];

  if (rec.diskWarning) {
    children.push(el("div", { class: "pill pill-warn", style: "margin-top:12px;border-radius:12px;padding:10px 12px", text: rec.diskWarning }));
  }

  const pullCode = el("code", { text: rec.pullCommand });
  const copyPull = el("button", { type: "button", class: "btn btn-sm", text: "Copy" });
  copyPull.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(rec.pullCommand);
      copyPull.textContent = "Copied";
      setTimeout(() => { copyPull.textContent = "Copy"; }, 1600);
    } catch {
      copyPull.textContent = "Select text";
    }
  });
  children.push(el("div", { class: "cmd-inline", style: "margin-top:14px" }, pullCode, copyPull));

  const setupBox = el("div", { class: "evidence-box", style: "margin-top:12px", text: rec.setupCmd });
  children.push(setupBox);

  const limList = el("ul", { style: "margin:12px 0 0;padding-left:18px;font-size:13.2px;color:var(--muted)" });
  for (const item of rec.limitations) limList.append(el("li", { text: item }));
  children.push(el("strong", { style: "display:block;margin-top:14px;font-size:13px", text: "Expected limitations" }), limList);

  const tipList = el("ul", { style: "margin:8px 0 0;padding-left:18px;font-size:13.2px;color:var(--muted)" });
  for (const item of rec.perfTips) tipList.append(el("li", { text: item }));
  children.push(el("strong", { style: "display:block;margin-top:12px;font-size:13px", text: "Performance notes" }), tipList);

  out.replaceChildren(...children);
}

for (const id of ["advOs", "advRam", "advDisk", "advGpu", "advLang", "advTask", "advOffline"]) {
  $(id)?.addEventListener("change", updateAdvisor);
  $(id)?.addEventListener("input", updateAdvisor);
}
updateAdvisor();

// ── Hydrate real metrics & community snapshot from site-data.json ─────
async function hydrateSiteData() {
  try {
    const res = await fetch("data/site-data.json", { cache: "no-cache" });
    if (!res.ok) return;
    siteData = await res.json();

    const suite = siteData.benchmarks?.suite;
    if (suite && $("kpiSuite")) {
      $("kpiSuite").textContent = `${suite.pass}/${suite.tests}`;
      if ($("kpiSuiteSub")) $("kpiSuiteSub").textContent = `${suite.files} test files · ${siteData.measuredDate}`;
    }
    const ann = $("announcementText");
    if (ann && suite) {
      ann.textContent = `v${siteData.package?.version || "1.0.0"} source · ${suite.pass}/${suite.tests} tests passing · Living Intelligence website live (#386)`;
    }
    const comm = siteData.community;
    if (comm) {
      if ($("statStars")) $("statStars").textContent = String(comm.stars);
      if ($("statForks")) $("statForks").textContent = String(comm.forks);
      if ($("statIssues")) $("statIssues").textContent = String(comm.openIssues);
      if ($("statUpdated")) $("statUpdated").textContent = `Snapshot updated ${comm.fetchedAt}`;

      const contribHost = $("contributorGrid");
      if (contribHost && Array.isArray(comm.contributors)) {
        const frag = document.createDocumentFragment();
        for (const c of comm.contributors) {
          frag.append(
            el(
              "a",
              { class: "contributor-chip", href: `https://github.com/${c.login}` },
              el("span", { text: `@${c.login}` }),
              el("small", { class: "tabular", text: `${c.contributions}` })
            )
          );
        }
        contribHost.replaceChildren(frag);
      }

      const prHost = $("recentPrList");
      if (prHost && Array.isArray(comm.recentPrs)) {
        const frag = document.createDocumentFragment();
        for (const pr of comm.recentPrs) {
          frag.append(
            el(
              "a",
              {
                class: "card",
                style: "padding:14px 16px;display:flex;justify-content:space-between;align-items:center;gap:12px",
                href: `https://github.com/Quasynvo/Quasnooze/pull/${pr.number}`,
              },
              el("div", {}, el("strong", { style: "font-size:13.8px", text: pr.title }), el("div", { class: "muted", style: "font-size:12px;margin-top:2px", text: `Merged ${pr.mergedAt}` })),
              el("span", { class: "pill pill-ok tabular", text: `#${pr.number}` })
            )
          );
        }
        prHost.replaceChildren(frag);
      }
    }

    renderBenchPanel();
  } catch {
    // Graceful offline / file:// fallback: static HTML defaults remain visible
  }
}

void hydrateSiteData();

// ── Multilingual UI switcher (EN / தமிழ் / हिन्दी) ────────────────────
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
  const note = $("langNote");
  if (note) note.textContent = dict.langNote;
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
  const savedLang = localStorage.getItem("qz-lang");
  if (savedLang && savedLang in SITE_LANGS) applyLanguage(savedLang);
} catch {
  // ignore
}

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) motion?.destroy();
});
