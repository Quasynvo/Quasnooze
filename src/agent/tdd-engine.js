/**
 * tdd-engine.js — Opt-in red-green-refactor evidence state machine (#237).
 *
 * State flow (happy path):
 *   idle -> test-added -> red-witnessed -> green-verified -> refactor-verified
 * Escape / failure states:
 *   blocked               (setup/syntax/timeout/missing-runner/stale-revision/denied)
 *   exception-unverified  (explicit human exception with reason; NEVER TDD-complete)
 *
 * Security & honesty invariants:
 *  - No test command runs without explicit approval (`approval.allowed === true`)
 *    and never in unattended mode.
 *  - Caller supplies exact argv (`command`, `args`) — never a shell string.
 *  - Syntax errors, missing runners, timeouts, skipped suites, stale revisions,
 *    and unknown failures cannot count as witnessed RED or GREEN.
 *  - Evidence output is bounded and redacted before storage.
 *  - A refactor change invalidates prior GREEN until a fresh GREEN run passes.
 */
import { createHash } from "node:crypto";

export const TDD_STATES = Object.freeze([
  "idle",
  "test-added",
  "red-witnessed",
  "green-verified",
  "refactor-verified",
  "exception-unverified",
  "blocked",
]);

export const MAX_EVIDENCE_CHARS = 2_000;

export const FAILURE_KINDS = Object.freeze({
  ASSERTION_FAILURE: "assertion_failure",
  SYNTAX_ERROR: "syntax_error",
  MISSING_RUNNER: "missing_runner",
  TIMEOUT: "timeout",
  SKIPPED: "skipped",
  STALE_REVISION: "stale_revision",
  UNKNOWN_FAILURE: "unknown_failure",
  PASSED: "passed",
});

/** Redact bearer tokens, secret-looking assignments, and truncate output. */
export function redactTddEvidence(raw, maxChars = MAX_EVIDENCE_CHARS) {
  const text = String(raw ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:api[_-]?key|token|secret|password|passwd)\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[REDACTED]")
    .replace(/(?:sk|ghp|gho|glpat)-[A-Za-z0-9_-]{12,}/g, "[REDACTED_TOKEN]");
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...[truncated ${text.length - maxChars} chars]`;
}

/** Validate a structured argv command preview (no shell strings). */
export function buildTestCommandPreview({ command, args = [], cwd = "" } = {}) {
  const cmd = String(command ?? "").trim();
  if (!cmd || /\s/.test(cmd) || /[;&|`$<>]/.test(cmd)) {
    throw new TypeError("Test runner command must be a single executable name without shell operators.");
  }
  if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) {
    throw new TypeError("Test runner args must be an array of strings.");
  }
  return Object.freeze({
    command: cmd,
    args: Object.freeze([...args]),
    cwd: String(cwd || ""),
    display: [cmd, ...args].join(" "),
    risk: "execute-local-command",
    requiresApproval: true,
  });
}

/**
 * Classify a test run result honestly so setup/syntax/timeout/skipped failures
 * can never masquerade as a witnessed RED assertion failure or a valid GREEN.
 */
export function classifyTestRun({
  exitCode = null,
  stdout = "",
  stderr = "",
  timedOut = false,
  errorCode = null,
  skippedOnly = false,
  totalTests = null,
  passedTests = null,
  expectedTestRevision = null,
  actualTestRevision = null,
  expectedCodeRevision = null,
  actualCodeRevision = null,
} = {}) {
  if (
    (expectedTestRevision && actualTestRevision && expectedTestRevision !== actualTestRevision) ||
    (expectedCodeRevision && actualCodeRevision && expectedCodeRevision !== actualCodeRevision)
  ) {
    return FAILURE_KINDS.STALE_REVISION;
  }
  if (timedOut) return FAILURE_KINDS.TIMEOUT;
  if (errorCode === "ENOENT" || /command not found|not recognized as an internal/i.test(stderr)) {
    return FAILURE_KINDS.MISSING_RUNNER;
  }
  const combined = `${stdout}\n${stderr}`;
  if (/\b(?:SyntaxError|ReferenceError: Cannot access|Unexpected token|ERR_MODULE_NOT_FOUND|Cannot find module)\b/.test(combined)) {
    return FAILURE_KINDS.SYNTAX_ERROR;
  }
  if (exitCode === 0) {
    if (skippedOnly || (typeof totalTests === "number" && totalTests === 0)) {
      return FAILURE_KINDS.SKIPPED;
    }
    if (typeof passedTests === "number" && passedTests === 0) {
      return FAILURE_KINDS.SKIPPED;
    }
    if (/# skipped [1-9]/.test(combined) && /# pass 0\b/.test(combined)) {
      return FAILURE_KINDS.SKIPPED;
    }
    return FAILURE_KINDS.PASSED;
  }
  if (
    /\b(?:AssertionError|ERR_ASSERTION|Assertion failed|Expected .+ to (?:equal|match|be)|not ok \d+)\b/i.test(combined)
  ) {
    return FAILURE_KINDS.ASSERTION_FAILURE;
  }
  return FAILURE_KINDS.UNKNOWN_FAILURE;
}

function digestEvidence(entry) {
  return createHash("sha256").update(JSON.stringify(entry)).digest("hex").slice(0, 16);
}

/**
 * Create an opt-in TDD session for one coding task.
 * Disabled by default until `optIn: true` is passed.
 */
export function createTddSession({
  taskId,
  optIn = false,
  command,
  args = [],
  cwd = "",
  maxEvidenceChars = MAX_EVIDENCE_CHARS,
} = {}) {
  if (!optIn) {
    throw new Error("TDD engine is opt-in; pass optIn: true for coding tasks.");
  }
  const id = String(taskId ?? "").trim();
  if (!id) throw new TypeError("taskId is required.");
  const preview = buildTestCommandPreview({ command, args, cwd });

  let state = "idle";
  let testRevision = null;
  let codeRevision = null;
  let refactorPending = false;
  let exception = null;
  let blockedReason = null;
  let runCount = 0;
  const history = [];

  function pushRecord(record) {
    const sealed = Object.freeze({
      ...record,
      at: record.at || new Date().toISOString(),
      digest: digestEvidence(record),
    });
    history.push(sealed);
    return sealed;
  }

  return {
    previewCommand() {
      return preview;
    },

    recordTestAdded({ revision, targetFile = "" } = {}) {
      if (!revision) throw new TypeError("test revision is required.");
      testRevision = String(revision);
      state = "test-added";
      blockedReason = null;
      return pushRecord({ phase: "test-added", testRevision, targetFile: String(targetFile) });
    },

    markRefactor({ codeRevision: nextCodeRevision, note = "" } = {}) {
      if (!nextCodeRevision) throw new TypeError("next codeRevision is required.");
      if (state !== "green-verified" && state !== "refactor-verified") {
        throw new Error(`Cannot start refactor verification from state "${state}".`);
      }
      codeRevision = String(nextCodeRevision);
      refactorPending = true;
      return pushRecord({ phase: "refactor-started", codeRevision, note: redactTddEvidence(note, 200) });
    },

    markHumanException({ reason, actor = "human" } = {}) {
      const cleanReason = String(reason ?? "").trim();
      if (!cleanReason) {
        throw new TypeError("A human exception requires a non-empty reason.");
      }
      state = "exception-unverified";
      exception = Object.freeze({
        reason: redactTddEvidence(cleanReason, 300),
        actor: String(actor || "human"),
        at: new Date().toISOString(),
      });
      return pushRecord({ phase: "exception-unverified", reason: exception.reason, actor: exception.actor });
    },

    /**
     * Execute one approved test run through the caller-supplied `runner`.
     * Never invokes `runner` when denied or unattended.
     */
    async run({
      phase,
      approval,
      unattended = false,
      currentTestRevision = testRevision,
      currentCodeRevision = codeRevision,
      runner,
    } = {}) {
      if (phase !== "red" && phase !== "green" && phase !== "refactor") {
        throw new TypeError('phase must be "red", "green", or "refactor".');
      }
      if (typeof runner !== "function") {
        throw new TypeError("runner function is required.");
      }
      if (unattended) {
        blockedReason = "UNATTENDED_DENIED";
        state = "blocked";
        return pushRecord({ phase, status: "blocked", reason: blockedReason, executed: false });
      }
      if (!approval || approval.allowed !== true) {
        blockedReason = "APPROVAL_DENIED";
        state = "blocked";
        return pushRecord({ phase, status: "blocked", reason: blockedReason, executed: false });
      }
      if (!testRevision) {
        blockedReason = "NO_TEST_RECORDED";
        state = "blocked";
        return pushRecord({ phase, status: "blocked", reason: blockedReason, executed: false });
      }

      if (phase === "green" && state !== "red-witnessed") {
        blockedReason = "RED_NOT_WITNESSED";
        return pushRecord({ phase, status: "rejected", reason: blockedReason, executed: false });
      }
      if (phase === "refactor" && !refactorPending) {
        blockedReason = "NO_REFACTOR_PENDING";
        return pushRecord({ phase, status: "rejected", reason: blockedReason, executed: false });
      }

      const raw = await runner({ command: preview.command, args: [...preview.args], cwd: preview.cwd });
      runCount += 1;

      const kind = classifyTestRun({
        ...raw,
        expectedTestRevision: testRevision,
        actualTestRevision: currentTestRevision,
        expectedCodeRevision: phase === "refactor" ? codeRevision : null,
        actualCodeRevision: phase === "refactor" ? currentCodeRevision : null,
      });

      const evidence = Object.freeze({
        command: preview.display,
        exitCode: raw?.exitCode ?? null,
        classification: kind,
        testRevision: currentTestRevision,
        codeRevision: currentCodeRevision,
        stdout: redactTddEvidence(raw?.stdout, maxEvidenceChars),
        stderr: redactTddEvidence(raw?.stderr, maxEvidenceChars),
      });

      if (phase === "red") {
        if (kind === FAILURE_KINDS.ASSERTION_FAILURE) {
          state = "red-witnessed";
          codeRevision = currentCodeRevision || codeRevision;
          blockedReason = null;
          return pushRecord({ phase, status: "red-witnessed", executed: true, evidence });
        }
        blockedReason = `INVALID_RED_${kind.toUpperCase()}`;
        return pushRecord({ phase, status: "invalid-red", reason: blockedReason, executed: true, evidence });
      }

      if (phase === "green") {
        if (kind === FAILURE_KINDS.PASSED) {
          state = "green-verified";
          codeRevision = currentCodeRevision || codeRevision;
          blockedReason = null;
          return pushRecord({ phase, status: "green-verified", executed: true, evidence });
        }
        blockedReason = `INVALID_GREEN_${kind.toUpperCase()}`;
        return pushRecord({ phase, status: "invalid-green", reason: blockedReason, executed: true, evidence });
      }

      // phase === "refactor"
      if (kind === FAILURE_KINDS.PASSED) {
        state = "refactor-verified";
        refactorPending = false;
        blockedReason = null;
        return pushRecord({ phase, status: "refactor-verified", executed: true, evidence });
      }
      blockedReason = `INVALID_REFACTOR_${kind.toUpperCase()}`;
      state = "blocked";
      return pushRecord({ phase, status: "invalid-refactor", reason: blockedReason, executed: true, evidence });
    },

    snapshot() {
      const tddComplete = state === "green-verified" && !refactorPending
        ? true
        : state === "refactor-verified";
      return Object.freeze({
        taskId: id,
        state,
        tddComplete,
        unverified: state === "exception-unverified",
        refactorPending,
        runCount,
        testRevision,
        codeRevision,
        blockedReason,
        exception,
        history: Object.freeze([...history]),
      });
    },
  };
}
