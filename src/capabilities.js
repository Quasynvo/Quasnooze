/**
 * capabilities.js — Unified, honest local capability & readiness registry.
 *
 * Single machine-readable inventory of Quasnooze's shipped local modules,
 * opt-in contracts, and pending external/hardware/human gates. Never claims
 * production readiness or hardware validation where evidence does not exist.
 */

export const MATURITY = "ENGINEERING_PREVIEW";
export const PRODUCTION_READY = false;

export const CAPABILITIES = Object.freeze([
  Object.freeze({
    id: "verify-sdk",
    issue: "#339",
    status: "implemented",
    module: "sdk/quasnooze-verify/verify-core.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Standalone zero-dependency read-back verifier SDK.",
  }),
  Object.freeze({
    id: "verify-mcp",
    issue: "PR #379",
    status: "implemented",
    module: "src/verifier-mcp.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Portable MCP verifier server and 10-second proof demo.",
  }),
  Object.freeze({
    id: "trust-center",
    issue: "#342",
    status: "implemented",
    module: "public/trust-center.html",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Browser Trust Center and 20-fault verification replay UI.",
  }),
  Object.freeze({
    id: "cloud-escalation",
    issue: "#343",
    status: "implemented-contract",
    module: "src/cloud-escalation.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Single-turn opt-in consent & byte preview; live cloud turn still pending.",
  }),
  Object.freeze({
    id: "telemetry-preview",
    issue: "#347",
    status: "implemented",
    module: "src/telemetry-preview.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Counter-only allowlist serializer, small-cohort suppression (k<20), willSend=false preview.",
  }),
  Object.freeze({
    id: "team-policy",
    issue: "#349",
    status: "implemented",
    module: "src/control/team-policy.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Non-widening policy evaluator, fail-closed staleness, kill switch & hash-chained audit log.",
  }),
  Object.freeze({
    id: "local-ocr",
    issue: "#364",
    status: "implemented-wrapper",
    module: "src/ocr-adapter.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "execFile (shell:false) wrapper; real OCR binary installation remains optional/external.",
  }),
  Object.freeze({
    id: "hardware-profile",
    issue: "#365",
    status: "implemented",
    module: "src/hardware-profile.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "RAM tier classifier; preserves default tool-schema numCtx=8192.",
  }),
  Object.freeze({
    id: "multilingual-packs",
    issue: "#366",
    status: "implemented-synthetic",
    module: "src/i18n/locale-pack.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "en, en-IN, hi-IN, ta-IN negation guards, time/number tokens & separate synthetic eval split.",
  }),
  Object.freeze({
    id: "indic-fast-path",
    issue: "PR #379",
    status: "implemented-synthetic",
    module: "src/indic-fast-path.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Tamil & Hindi fast-path matcher with negation safety.",
  }),
  Object.freeze({
    id: "recovery-plans",
    issue: "#367",
    status: "implemented",
    module: "src/agent/recovery-plan.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Structured partial recovery plans with secret/path redaction.",
  }),
  Object.freeze({
    id: "skill-catalog",
    issue: "#368",
    status: "implemented",
    module: "src/skills/catalog.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Ed25519 manifest signing and local reviewed catalog verifier.",
  }),
  Object.freeze({
    id: "sync-bundle-cli",
    issue: "#369",
    status: "implemented",
    module: "scripts/sync-bundle.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "AES-256-GCM encrypted export/inspect/preview-merge CLI without vendor cloud.",
  }),
  Object.freeze({
    id: "tdd-engine",
    issue: "#237",
    status: "implemented-opt-in",
    module: "src/agent/tdd-engine.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Opt-in red-green-refactor state machine with approval-gated argv runs.",
  }),
  Object.freeze({
    id: "scoped-workers",
    issue: "#245",
    status: "implemented-opt-in",
    module: "src/agent/worker.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Sequential allowlisted workers with shared budgets; context isolation is not process isolation.",
  }),
  Object.freeze({
    id: "debug-handoff",
    issue: "#247",
    status: "implemented-opt-in",
    module: "src/agent/debug.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Append-only redacted debugging state machine with retry cap & blocked handoff.",
  }),
  Object.freeze({
    id: "remote-trackers",
    issue: "#189",
    status: "implemented-opt-in",
    module: "src/tracker/remote.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "GitHub/GitLab adapters require explicit host/repo setup, HTTPS, bounded responses, and single-use origin/session/preview approvals; local tools remain offline.",
  }),
  Object.freeze({
    id: "draft-triage",
    issue: "#191",
    status: "implemented-opt-in",
    module: "src/tracker/triage.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Acyclic draft-only spec-to-ticket pipeline with injection sanitization.",
  }),
  Object.freeze({
    id: "os-vocabulary",
    issue: "#209",
    status: "implemented-contract",
    module: "src/os-vocabulary.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Native-API dictation, clipboard SHA-256 & window read-back; shutdown/restart refused.",
  }),
  Object.freeze({
    id: "native-voice-hosts",
    issue: "#348",
    status: "contract-only",
    module: "src/voice/native-hosts.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Loopback-only contracts for win32/darwin/linux; macOS/Linux binaries & physical mic pending (#340).",
  }),
  Object.freeze({
    id: "packaging-templates",
    issue: "#338",
    status: "template-only",
    module: "scripts/verify-packaging.js",
    hardwareValidated: false,
    cloudEgress: false,
    note: "Homebrew/WinGet templates match package.json; placeholder SHA-256 until signed release.",
  }),
]);

export function listCapabilities() {
  return CAPABILITIES;
}

export function capabilitySummary() {
  const byStatus = {};
  for (const cap of CAPABILITIES) {
    byStatus[cap.status] = (byStatus[cap.status] || 0) + 1;
  }
  return Object.freeze({
    maturity: MATURITY,
    productionReady: PRODUCTION_READY,
    total: CAPABILITIES.length,
    hardwareValidatedCount: CAPABILITIES.filter((c) => c.hardwareValidated).length,
    defaultCloudEgressCount: CAPABILITIES.filter((c) => c.cloudEgress).length,
    byStatus: Object.freeze(byStatus),
  });
}
