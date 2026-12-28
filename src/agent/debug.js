/**
 * debug.js — Structured local debugging & blocked-state handoff (#247).
 *
 * State flow:
 *   idle -> observing -> hypothesized -> awaiting-check-approval -> checked -> resolved | blocked
 *
 * Invariants:
 *  - Opt-in for coding tasks only; ordinary chat never activates this workflow.
 *  - Evidence entries are append-only and immutable — prior evidence is never
 *    rewritten and a root cause is never fabricated.
 *  - Fixed retry budget (default 3); recurring identical failure signature or
 *    exhausted retries transition cleanly to `blocked` with explicit uncertainty.
 *  - Denial or unattended mode executes zero diagnostic checks.
 *  - Strictly local (`noUpload: true`).
 */
import { createHash } from "node:crypto";
import { redactTddEvidence } from "./tdd-engine.js";

export const DEBUG_STATES = Object.freeze([
  "idle",
  "observing",
  "hypothesized",
  "awaiting-check-approval",
  "checked",
  "resolved",
  "blocked",
]);

const DEBUG_TRIGGER_RE =
  /\b(?:debug|stack\s*trace|failing test|test failed|crash(?:ed|ing)?|assertionerror|typeerror|syntaxerror|reproduce bug)\b/i;

/** Ordinary chat stays out of the debugging state machine. */
export function shouldActivateDebugWorkflow({ text = "", optIn = false } = {}) {
  if (!optIn) return false;
  return DEBUG_TRIGGER_RE.test(String(text ?? ""));
}

function signatureOf(text) {
  return createHash("sha256")
    .update(String(text ?? "").trim().toLowerCase().replace(/\s+/g, " "))
    .digest("hex")
    .slice(0, 12);
}

export function createDebugSession({ taskId, maxRetries = 3, optIn = false } = {}) {
  if (!optIn) {
    throw new Error("Debug workflow is opt-in; pass optIn: true for coding tasks.");
  }
  const id = String(taskId ?? "").trim();
  if (!id) throw new TypeError("taskId is required.");
  const retryLimit = Math.max(1, Math.floor(Number(maxRetries) || 3));

  let state = "idle";
  let retriesUsed = 0;
  let currentObservation = null;
  let currentHypothesis = null;
  let pendingCheck = null;
  let rootCauseConfirmed = null;
  let uncertainty = "No root cause has been verified yet.";
  const seenSignatures = new Set();
  const evidence = [];

  function appendEvidence(entry) {
    const frozen = Object.freeze({
      index: evidence.length,
      at: new Date().toISOString(),
      ...entry,
    });
    evidence.push(frozen);
    return frozen;
  }

  return {
    recordObservation({ summary, output = "" } = {}) {
      const cleanSummary = redactTddEvidence(summary, 300).trim();
      if (!cleanSummary) throw new TypeError("Observation summary is required.");
      const sig = signatureOf(`${cleanSummary}|${output}`);
      const recurring = seenSignatures.has(sig);
      seenSignatures.add(sig);

      currentObservation = Object.freeze({
        summary: cleanSummary,
        output: redactTddEvidence(output, 1_500),
        signature: sig,
      });
      if (recurring) {
        state = "blocked";
        uncertainty = "Recurring identical failure observed; escalating rather than repeating the same hypothesis.";
        return appendEvidence({ kind: "recurring-failure-blocked", observation: currentObservation });
      }
      state = "observing";
      return appendEvidence({ kind: "observation", observation: currentObservation });
    },

    proposeHypothesis({ hypothesis, falsifiableCheck, command = null, args = [] } = {}) {
      if (state !== "observing" && state !== "checked") {
        throw new Error(`Cannot propose hypothesis from state "${state}".`);
      }
      const cleanHyp = redactTddEvidence(hypothesis, 300).trim();
      const cleanCheck = redactTddEvidence(falsifiableCheck, 300).trim();
      if (!cleanHyp || !cleanCheck) {
        throw new TypeError("Both a falsifiable hypothesis and minimally invasive check description are required.");
      }
      currentHypothesis = Object.freeze({ hypothesis: cleanHyp, falsifiableCheck: cleanCheck });
      pendingCheck = Object.freeze({
        command: command ? String(command).trim() : null,
        args: Object.freeze(Array.isArray(args) ? args.map(String) : []),
      });
      state = "awaiting-check-approval";
      return appendEvidence({ kind: "hypothesis", hypothesis: currentHypothesis, proposedCheck: pendingCheck });
    },

    async runCheck({ approval, unattended = false, runner } = {}) {
      if (state !== "awaiting-check-approval") {
        throw new Error(`Cannot run check from state "${state}".`);
      }
      if (unattended || !approval || approval.allowed !== true) {
        state = "blocked";
        uncertainty = unattended
          ? "Diagnostic check blocked in unattended mode; human review required."
          : "Diagnostic check denied by user; halted without running command.";
        return appendEvidence({
          kind: "check-blocked",
          reason: unattended ? "UNATTENDED_DENIED" : "APPROVAL_DENIED",
          executed: false,
        });
      }
      if (typeof runner !== "function") {
        throw new TypeError("runner function is required.");
      }

      retriesUsed += 1;
      const result = await runner(pendingCheck);
      const outcome = {
        exitCode: result?.exitCode ?? null,
        output: redactTddEvidence(result?.output ?? result?.stdout ?? "", 1_500),
        confirmed: Boolean(result?.confirmed),
        resolved: Boolean(result?.resolved),
        nextDecision: String(result?.nextDecision ?? "review"),
      };
      appendEvidence({ kind: "check-result", attempt: retriesUsed, outcome: Object.freeze(outcome) });

      if (outcome.resolved && outcome.confirmed) {
        state = "resolved";
        rootCauseConfirmed = currentHypothesis.hypothesis;
        uncertainty = null;
        return this.snapshot();
      }

      if (retriesUsed >= retryLimit) {
        state = "blocked";
        uncertainty = `Retry budget (${retryLimit}) exhausted without a verified root cause.`;
        return this.snapshot();
      }

      state = "checked";
      uncertainty = "Latest check did not verify a root cause; hypothesis remains unconfirmed.";
      return this.snapshot();
    },

    snapshot() {
      return Object.freeze({
        taskId: id,
        state,
        noUpload: true,
        retriesUsed,
        maxRetries: retryLimit,
        rootCauseConfirmed,
        uncertainty,
        evidence: Object.freeze([...evidence]),
        handoff: state === "blocked"
          ? Object.freeze({
              status: "blocked",
              retriesUsed,
              uncertainty,
              evidenceCount: evidence.length,
              lastObservation: currentObservation,
              lastHypothesis: currentHypothesis,
            })
          : null,
      });
    },
  };
}
