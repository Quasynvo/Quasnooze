/**
 * recovery-executor.js — Verified execution of recovery-plan actions (Phase 2).
 *
 * This module closes the gap between planning and doing: `recovery-plan.js`
 * decides what *could* be done, and this module performs it — but only under
 * a short-lived, single-use, plan-bound approval grant issued by the server
 * after analyzing the *stored* execution (never a client-supplied plan).
 *
 * Safety invariants:
 *   - The grant is bound to a SHA-256 digest of the plan's structural facts.
 *     If the stored execution changed since analysis, the digest no longer
 *     matches and execution is refused (stale-resource safety).
 *   - The grant is consumed before any side effect, so a failed execution
 *     cannot be replayed with the same token (idempotency).
 *   - Undo is refused unless the newest restorable journal batch is one the
 *     plan covers — undoing a *different* batch is never acceptable.
 *   - Every execution attempt that passes grant checks writes a server-side
 *     receipt (persisted by the injected dependency) so the outcome is
 *     auditable after the fact.
 *   - `retry_failed_step` delegates to the workflow engine's own resume,
 *     which never repeats completed steps; the server-side wiring also
 *     refuses resume when a remaining step is consequential or an approval
 *     gate (see server.js).
 *
 * All side-effecting operations are injected dependencies, keeping this
 * module deterministic and unit-testable.
 */

import { createHash, randomBytes } from "node:crypto";
import { validateRecoveryAction } from "./recovery-plan.js";

export const RECOVERY_GRANT_TTL_MS = 5 * 60 * 1000;
const MAX_GRANTS = 256;

/** Actions that may be executed (dismiss = record-only receipt). */
export const EXECUTABLE_RECOVERY_ACTIONS = new Set(["undo_applied", "retry_failed_step", "dismiss"]);

/**
 * Structural digest of a recovery plan. Deliberately covers only stable,
 * decision-relevant facts (outcome, step tools/journal bindings, offered
 * actions) so it is reproducible when the plan is rebuilt from the same
 * stored execution, and changes whenever the underlying execution does.
 */
export function recoveryPlanDigest(plan) {
  if (!plan || typeof plan !== "object") return null;
  const canonical = {
    outcome: plan.outcome ?? null,
    interrupted: Boolean(plan.interrupted),
    failed: plan.failedStep
      ? [plan.failedStep.stepIndex, plan.failedStep.tool, Boolean(plan.failedStep.safeToRetry)]
      : null,
    applied: (plan.appliedSteps || []).map((s) => [s.stepIndex, s.tool, s.journalId ?? null, s.recordId ?? null]),
    actions: (plan.recommendedActions || []).map((a) => a?.id ?? null),
    undoableCount: plan.undoableCount ?? 0,
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/* ───────────────────────── approval grants (server-side) ───────────────────────── */

const grants = new Map();

function pruneGrants(nowMs) {
  for (const [token, grant] of grants) {
    if (grant.expiresAt <= nowMs) grants.delete(token);
  }
  while (grants.size >= MAX_GRANTS) {
    const oldest = grants.keys().next().value;
    if (oldest === undefined) break;
    grants.delete(oldest);
  }
}

/**
 * Issue a single-use approval grant for the executable actions a plan
 * actually offers. Returns null when nothing in the plan may be executed.
 */
export function issueRecoveryApproval(plan, { ttlMs = RECOVERY_GRANT_TTL_MS, now = Date.now } = {}) {
  const digest = recoveryPlanDigest(plan);
  if (!digest) return null;
  const actionIds = (plan.recommendedActions || [])
    .map((a) => a?.id)
    .filter((id) => EXECUTABLE_RECOVERY_ACTIONS.has(id) && validateRecoveryAction(plan, id).allowed);
  if (actionIds.length === 0) return null;
  const nowMs = now();
  pruneGrants(nowMs);
  const token = `rec_${randomBytes(24).toString("hex")}`;
  const ttl = Math.max(1_000, Math.min(Number(ttlMs) || RECOVERY_GRANT_TTL_MS, 15 * 60 * 1000));
  grants.set(token, { digest, actionIds: new Set(actionIds), expiresAt: nowMs + ttl, used: false });
  return { token, digest, expiresInMs: ttl, actionIds };
}

/**
 * Consume a grant for exactly one action. Consumption happens on success —
 * before any side effect — so the same token can never execute twice.
 */
export function consumeRecoveryApproval(token, digest, actionId, { now = Date.now } = {}) {
  const grant = grants.get(String(token || ""));
  if (!grant) return { ok: false, reason: "Unknown recovery approval token. Analyze the execution again." };
  if (grant.used) return { ok: false, reason: "This recovery approval was already used. Analyze the execution again for a fresh approval." };
  if (grant.expiresAt <= now()) {
    grants.delete(String(token));
    return { ok: false, reason: "Recovery approval expired. Analyze the execution again." };
  }
  if (!digest || digest !== grant.digest) {
    return { ok: false, reason: "The execution changed since it was analyzed. Re-analyze before recovering." };
  }
  if (!grant.actionIds.has(actionId)) {
    return { ok: false, reason: `Approval does not cover action "${actionId}".` };
  }
  grant.used = true;
  return { ok: true };
}

/** Test/diagnostic helper: number of live grants. */
export function recoveryGrantCount() {
  return grants.size;
}

/* ───────────────────────── verified execution ───────────────────────── */

/**
 * Execute one approved recovery action.
 *
 * @param {object} input
 * @param {object} input.plan rebuilt server-side from the stored execution
 * @param {string} input.executionId
 * @param {string} input.actionId undo_applied | retry_failed_step | dismiss
 * @param {string} input.approvalToken grant token from issueRecoveryApproval
 * @param {object} input.deps injected side effects (see module header)
 * @returns {Promise<{ok:boolean,status:string,detail:string,reason?:string,receipt:object|null,receiptPersisted:boolean}>}
 */
export async function executeVerifiedRecovery({ plan, executionId, actionId, approvalToken, deps = {}, now = Date.now }) {
  const at = new Date(now()).toISOString();
  const refuse = (reason) => ({ ok: false, status: "refused", reason, detail: reason, receipt: null, receiptPersisted: false });

  const decision = validateRecoveryAction(plan, actionId);
  if (!decision.allowed) return refuse(decision.reason);

  const digest = recoveryPlanDigest(plan);
  const grant = consumeRecoveryApproval(approvalToken, digest, actionId, { now });
  if (!grant.ok) return refuse(grant.reason);

  let status = "blocked";
  let detail = "";

  if (actionId === "dismiss") {
    status = "dismissed";
    detail = "Owner chose to keep the current state; this receipt records that decision. No changes were made.";
  } else if (actionId === "undo_applied") {
    const covered = Array.isArray(decision.action.journalIds) ? decision.action.journalIds.filter(Boolean) : [];
    const newest = typeof deps.newestRestorableBatchId === "function" ? deps.newestRestorableBatchId() : null;
    if (!newest || !covered.includes(newest)) {
      detail = newest
        ? `Refused: the newest restorable journal batch is ${newest}, but this plan covers ${covered.join(", ") || "none"}. Undoing a different batch was not attempted.`
        : "Refused: no restorable journal batch exists any more. Nothing was undone.";
    } else {
      const res = await deps.undoNewestBatch({ turnId: `recovery:${executionId}` });
      const receipt = res?.receipt || {};
      if (receipt.batchId !== newest) {
        detail = `Undo reported batch ${receipt.batchId || "unknown"} instead of the expected ${newest}; treating the result as unverified and not claiming recovery.`;
      } else {
        const verify = typeof deps.verifyRestored === "function"
          ? deps.verifyRestored(newest, receipt)
          : { verified: receipt.applied ?? 0, missing: [] };
        const missing = Array.isArray(verify?.missing) ? verify.missing : [];
        if ((receipt.applied ?? 0) > 0 && missing.length === 0) {
          status = (receipt.failed ?? 0) > 0 ? "partial" : "undone";
          detail = `Restored ${receipt.applied} of ${receipt.requested} operation(s) from batch ${newest}; filesystem verification confirmed ${verify.verified} path(s) back in place.`
            + ((receipt.failed ?? 0) > 0 ? ` ${receipt.failed} operation(s) could not be restored — see the journal receipt.` : "");
        } else if ((receipt.applied ?? 0) > 0 && missing.length > 0) {
          status = "partial";
          detail = `Undo reported ${receipt.applied} restored, but filesystem verification could not confirm: ${missing.join("; ")}. Treat those paths as unverified.`;
        } else {
          detail = `Nothing was restored from batch ${newest} (requested ${receipt.requested ?? 0}, failed ${receipt.failed ?? 0}). The journal's own safety checks refused every rollback; no files were moved.`;
        }
      }
    }
  } else if (actionId === "retry_failed_step") {
    const res = await deps.resumeExecution({
      executionId,
      workflowId: plan.workflowId || null,
      failedStepIndex: plan.failedStep?.stepIndex ?? null,
    });
    if (res?.blocked) {
      detail = `Resume refused: ${res.reason || "the remaining steps are not safe to replay automatically."}`;
    } else if (res?.execution) {
      const execStatus = res.execution.status || "UNKNOWN";
      status = execStatus === "VERIFIED" ? "recovered" : "resumed";
      detail = execStatus === "VERIFIED"
        ? "Workflow resumed and verified end to end."
        : `Workflow resumed; current status is ${execStatus}. Completed steps were not repeated.`;
    } else {
      detail = "Resume did not return an execution; nothing is claimed recovered.";
    }
  }

  const receipt = {
    id: `rec_${randomBytes(9).toString("hex")}`,
    executionId: executionId || plan.executionId || null,
    actionId,
    at,
    planDigest: digest,
    status,
    detail,
  };
  let receiptPersisted = false;
  if (typeof deps.persistReceipt === "function") {
    try {
      await deps.persistReceipt(receipt);
      receiptPersisted = true;
    } catch {
      receiptPersisted = false;
    }
  }

  return {
    // ok means "processed and honestly recorded" — the precise outcome is in
    // `status` (undone | partial | recovered | resumed | dismissed | blocked).
    ok: ["undone", "partial", "recovered", "resumed", "dismissed"].includes(status),
    status,
    detail,
    ...(receiptPersisted ? {} : { reason: "Execution finished, but the server-side recovery receipt could not be persisted. Check workflows state before relying on this record." }),
    receipt,
    receiptPersisted,
  };
}
