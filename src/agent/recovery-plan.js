/**
 * recovery-plan.js — Structured failure diagnosis and safe partial-rollback plans
 * for multi-step agent runs (issue #367).
 *
 * Strictly grounded in recorded step receipts:
 *   - never invents success for unrecorded steps
 *   - never marks uncertain or consequential mutations safe to auto-retry
 *   - always requires fresh explicit user confirmation before undo or retry
 *   - redacts likely secrets and local home-directory paths from failure messages
 */

const IDEMPOTENT_READ_TOOLS = new Set([
  "read_file",
  "list_dir",
  "search_files",
  "search_documents",
  "web_search",
  "calculate",
  "system_info",
]);

const UNDOABLE_ACTIONS = new Set([
  "write_file",
  "move_file",
  "rename_file",
  "organize_folder",
  "trash_file",
  "add_task",
  "add_reminder",
  "remember",
]);

/** Redact tokens, bearer strings, and user home directories before UI display. */
export function sanitizeFailureMessage(message) {
  let text = String(message ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "The step did not report a reason.";
  text = text
    .replace(/\b(?:sk|ghp|gho|AIza|xox[baprs])-[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/(?:\/(?:home|Users)\/[^/\s]+|[A-Za-z]:\\Users\\[^\\\s]+)/g, "~");
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

/**
 * Determine whether a failed step can be proposed for manual retry.
 * Only read-only or explicitly idempotent failures are marked safeToRetry;
 * uncertain/timeout/partial mutations are conservatively false.
 */
function isSafeToRetry(step) {
  const err = String(step?.error || "");
  if (/timeout|etimedout|aborted|unknown|partial|crash|interrupted|conflict/i.test(err)) {
    return false;
  }
  const tool = String(step?.tool || "").trim();
  if (IDEMPOTENT_READ_TOOLS.has(tool)) return true;
  return step?.idempotent === true && step?.outcomeCertain === true;
}

/**
 * Build a deterministic, actionable recovery plan from real step receipts.
 *
 * @param {object} [input]
 * @param {Array<object>} [input.receipts] ordered receipts from the executed run
 * @param {Array<object>} [input.plannedSteps] optional remaining planned steps
 * @param {boolean} [input.interrupted] true when the run paused after crash/restart
 * @returns {object}
 */
export function buildRecoveryPlan({ receipts = [], plannedSteps = [], interrupted = false } = {}) {
  const list = Array.isArray(receipts) ? receipts : [];
  const appliedSteps = [];
  let failedStep = null;
  const skippedSteps = [];

  for (let i = 0; i < list.length; i += 1) {
    const r = list[i] || {};
    const stepIndex = Number.isInteger(r.stepIndex) ? r.stepIndex : i;
    const tool = String(r.tool || "unknown_tool");
    const status = String(r.status || (r.ok === true ? "verified" : "failed")).toLowerCase();

    if (r.ok === true && status !== "contradicted" && !failedStep) {
      const canUndo = Boolean(r.journalId || r.recordId) && UNDOABLE_ACTIONS.has(tool);
      appliedSteps.push({
        stepIndex,
        tool,
        status,
        canUndo,
        journalId: r.journalId || null,
        recordId: r.recordId || null,
        label: String(r.label || tool),
      });
      continue;
    }

    if (!failedStep) {
      failedStep = {
        stepIndex,
        tool,
        status: status === "contradicted" ? "contradicted" : (interrupted ? "interrupted" : "failed"),
        reason: sanitizeFailureMessage(r.error || r.detail || "Execution stopped before completion."),
        safeToRetry: interrupted ? false : isSafeToRetry(r),
        label: String(r.label || tool),
      };
      continue;
    }

    skippedSteps.push({
      stepIndex,
      tool,
      label: String(r.label || tool),
      reason: "Never attempted after earlier failure.",
    });
  }

  // Fold any unstarted planned steps beyond recorded receipts into skippedSteps.
  if (Array.isArray(plannedSteps) && plannedSteps.length > list.length) {
    for (let j = list.length; j < plannedSteps.length; j += 1) {
      const p = plannedSteps[j] || {};
      skippedSteps.push({
        stepIndex: j,
        tool: String(p.tool || "unknown_tool"),
        label: String(p.label || p.tool || `Step ${j + 1}`),
        reason: interrupted ? "Paused after interruption — never replayed automatically." : "Skipped after earlier failure.",
      });
    }
  }

  const undoable = appliedSteps.filter((s) => s.canUndo);
  const recommendedActions = [];

  if (undoable.length > 0) {
    recommendedActions.push({
      id: "undo_applied",
      label: `Undo ${undoable.length} applied change${undoable.length === 1 ? "" : "s"}`,
      stepIndices: undoable.map((s) => s.stepIndex),
      journalIds: undoable.map((s) => s.journalId).filter(Boolean),
      requiresFreshApproval: true,
    });
  }
  if (failedStep && failedStep.safeToRetry) {
    recommendedActions.push({
      id: "retry_failed_step",
      label: `Retry failed step (${failedStep.label})`,
      stepIndices: [failedStep.stepIndex],
      requiresFreshApproval: true,
    });
  }
  recommendedActions.push({
    id: "dismiss",
    label: "Keep current state and review manually",
    stepIndices: [],
    requiresFreshApproval: false,
  });

  const outcome = interrupted
    ? "INTERRUPTED"
    : !failedStep
      ? (appliedSteps.length > 0 ? "COMPLETED" : "NO_STEPS")
      : appliedSteps.length > 0
        ? "PARTIALLY_COMPLETED"
        : "FAILED";

  return {
    outcome,
    interrupted: Boolean(interrupted),
    appliedSteps,
    failedStep,
    skippedSteps,
    undoableCount: undoable.length,
    recommendedActions,
    autoRetryAllowed: false,
  };
}
