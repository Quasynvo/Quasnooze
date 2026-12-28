/**
 * worker.js — Scoped, sequential task workers with shared budgets (#245).
 *
 * Security & honesty invariants:
 *  - One sequential child context per approved plan step — no recursive delegation
 *    or spawning child workers.
 *  - Context is minimized to a brief and allowlisted non-secret keys/files; any
 *    credential/secret-looking field or protected file path is stripped.
 *  - Pinned local model only; remote router fallback is explicitly refused.
 *  - Child tools are strictly bounded to the intersection of parent-allowed tools
 *    and requested tools, excluding delegation, scheduling, and privilege tools.
 *  - Every child write goes through the parent's approval gate; denial, timeout,
 *    or unattended mode executes zero writes.
 *  - Context isolation is NOT process isolation; never claim an adversarial
 *    security boundary.
 */

export const ISOLATION_NOTICE =
  "Context isolation is not process isolation and must not be treated as an adversarial security boundary.";

const FORBIDDEN_CHILD_TOOLS = Object.freeze(
  new Set([
    "spawn_worker",
    "spawnWorker",
    "delegate",
    "grant_permission",
    "grantPermission",
    "modify_policy",
    "schedule_task",
    "scheduleTask",
    "create_cron",
  ]),
);

const SECRET_KEY_RE = /(?:token|secret|password|passwd|api[_-]?key|credential|auth|cookie|private[_-]?key|session[_-]?cookie)/i;
const PROTECTED_PATH_RE = /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.kube|\.env(?:\..+)?|\.netrc|\.git-credentials|\.npmrc)(?:$|\/)/i;
const REMOTE_MODEL_PREFIXES = Object.freeze(["openai:", "anthropic:", "gemini:", "https://", "http://", "cloud:"]);

export function isRemoteModelRef(model) {
  const lower = String(model ?? "").trim().toLowerCase();
  return REMOTE_MODEL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/** Create a shared mutable budget ledger shared across parent and sequential workers. */
export function createSharedBudget({ maxRounds = 8, maxTokens = 16_000, maxMs = 60_000 } = {}) {
  let roundsUsed = 0;
  let tokensUsed = 0;
  const startedAt = Date.now();

  return {
    check({ extraRounds = 0, extraTokens = 0, signal = null, now = Date.now() } = {}) {
      if (signal?.aborted) return { ok: false, reason: "CANCELLED" };
      if (roundsUsed + extraRounds > maxRounds) return { ok: false, reason: "BUDGET_ROUNDS_EXCEEDED" };
      if (tokensUsed + extraTokens > maxTokens) return { ok: false, reason: "BUDGET_TOKENS_EXCEEDED" };
      if (now - startedAt > maxMs) return { ok: false, reason: "BUDGET_TIME_EXCEEDED" };
      return { ok: true, reason: null };
    },
    consume({ rounds = 0, tokens = 0 } = {}) {
      roundsUsed += Math.max(0, Number(rounds) || 0);
      tokensUsed += Math.max(0, Number(tokens) || 0);
    },
    snapshot(now = Date.now()) {
      return Object.freeze({
        roundsUsed,
        maxRounds,
        tokensUsed,
        maxTokens,
        elapsedMs: Math.max(0, now - startedAt),
        maxMs,
      });
    },
  };
}

/** Build a minimized, non-secret child context strictly from allowlisted items. */
export function buildScopedContext({ brief = "", context = {}, allowlist = [], files = [], allowedFiles = [] } = {}) {
  const allowedKeySet = new Set(allowlist);
  const allowedFileSet = new Set(allowedFiles);
  const filteredContext = {};
  const stripped = [];

  for (const [k, v] of Object.entries(context || {})) {
    if (!allowedKeySet.has(k)) {
      stripped.push(`key:${k}`);
      continue;
    }
    if (SECRET_KEY_RE.test(k)) {
      stripped.push(`secret-key:${k}`);
      continue;
    }
    filteredContext[k] = v;
  }

  const filteredFiles = [];
  for (const file of files || []) {
    const name = String(file?.path ?? "");
    if (!allowedFileSet.has(name) || PROTECTED_PATH_RE.test(name)) {
      stripped.push(`file:${name}`);
      continue;
    }
    filteredFiles.push(Object.freeze({ path: name, content: String(file?.content ?? "") }));
  }

  return Object.freeze({
    brief: String(brief ?? "").slice(0, 1_500),
    context: Object.freeze(filteredContext),
    files: Object.freeze(filteredFiles),
    stripped: Object.freeze(stripped),
  });
}

/** Compute restricted child tools = (parentAllowed ∩ requested) \ forbidden. */
export function restrictWorkerTools(parentAllowedTools = [], requestedTools = []) {
  const parentSet = new Set(parentAllowedTools);
  const allowed = [];
  const rejected = [];
  for (const tool of requestedTools) {
    if (FORBIDDEN_CHILD_TOOLS.has(tool) || !parentSet.has(tool)) {
      rejected.push(tool);
      continue;
    }
    allowed.push(tool);
  }
  return Object.freeze({ allowed: Object.freeze(allowed), rejected: Object.freeze(rejected) });
}

/**
 * Execute one scoped, sequential child worker step.
 * Never allows recursive delegation, remote model fallback, budget overrun, or
 * unapproved writes.
 */
export async function runScopedWorker({
  stepId,
  brief,
  pinnedModel,
  requestedModel = pinnedModel,
  depth = 0,
  parentAllowedTools = [],
  requestedTools = [],
  context = {},
  contextAllowlist = [],
  files = [],
  allowedFiles = [],
  budget,
  signal = null,
  unattended = false,
  approvalGate = null,
  executor,
} = {}) {
  const baseResult = {
    stepId: String(stepId ?? ""),
    isolationNotice: ISOLATION_NOTICE,
  };

  if (depth >= 1) {
    return Object.freeze({
      ...baseResult,
      status: "blocked",
      reason: "RECURSIVE_DELEGATION_REFUSED",
      evidence: [],
      concerns: ["Child workers cannot spawn nested child workers."],
      budgetUsed: budget ? budget.snapshot() : null,
    });
  }

  if (!pinnedModel || isRemoteModelRef(pinnedModel) || requestedModel !== pinnedModel || isRemoteModelRef(requestedModel)) {
    return Object.freeze({
      ...baseResult,
      status: "blocked",
      reason: "REMOTE_MODEL_FALLBACK_REFUSED",
      evidence: [],
      concerns: ["Child workers must reuse the pinned local model with no remote fallback."],
      budgetUsed: budget ? budget.snapshot() : null,
    });
  }

  if (!budget || typeof budget.check !== "function" || typeof budget.consume !== "function") {
    return Object.freeze({
      ...baseResult,
      status: "blocked",
      reason: "SHARED_BUDGET_REQUIRED",
      evidence: [],
      concerns: ["A shared parent budget is required for scoped workers."],
      budgetUsed: null,
    });
  }

  const preBudget = budget.check({ signal });
  if (!preBudget.ok) {
    return Object.freeze({
      ...baseResult,
      status: "blocked",
      reason: preBudget.reason,
      evidence: [],
      concerns: [`Worker halted before execution: ${preBudget.reason}.`],
      budgetUsed: budget.snapshot(),
    });
  }

  if (typeof executor !== "function") {
    throw new TypeError("executor function is required.");
  }

  const toolScope = restrictWorkerTools(parentAllowedTools, requestedTools);
  const scopedContext = buildScopedContext({
    brief,
    context,
    allowlist: contextAllowlist,
    files,
    allowedFiles,
  });

  const evidence = [];
  const concerns = toolScope.rejected.length
    ? [`Refused tools outside child policy: ${toolScope.rejected.join(", ")}`]
    : [];

  async function requestWrite({ tool, target, summary = "" } = {}) {
    if (FORBIDDEN_CHILD_TOOLS.has(tool) || !toolScope.allowed.includes(tool)) {
      concerns.push(`Denied disallowed child tool "${tool}".`);
      return { executed: false, reason: "TOOL_NOT_ALLOWED" };
    }
    if (unattended) {
      concerns.push(`Unattended mode blocked write "${tool}" on "${target}".`);
      return { executed: false, reason: "UNATTENDED_DENIED" };
    }
    if (typeof approvalGate !== "function") {
      concerns.push(`Missing parent approval gate for write "${tool}".`);
      return { executed: false, reason: "NO_APPROVAL_GATE" };
    }
    const decision = await approvalGate({ stepId: baseResult.stepId, tool, target, summary, origin: "worker" });
    if (!decision || decision.allowed !== true) {
      const reason = decision?.timedOut ? "APPROVAL_TIMEOUT" : "APPROVAL_DENIED";
      concerns.push(`Parent gate blocked write "${tool}": ${reason}.`);
      return { executed: false, reason };
    }
    evidence.push({ kind: "write-approved", tool, target: String(target ?? "") });
    return { executed: true, reason: null };
  }

  const raw = await executor({
    stepId: baseResult.stepId,
    model: pinnedModel,
    brief: scopedContext.brief,
    context: scopedContext.context,
    files: scopedContext.files,
    allowedTools: toolScope.allowed,
    requestWrite,
    spawnWorker() {
      throw new Error("RECURSIVE_DELEGATION_REFUSED");
    },
  });

  budget.consume({ rounds: raw?.rounds ?? 1, tokens: raw?.tokens ?? 0 });
  const postBudget = budget.check({ signal });
  if (!postBudget.ok) {
    return Object.freeze({
      ...baseResult,
      status: "blocked",
      reason: postBudget.reason,
      evidence: Object.freeze([...evidence, ...(raw?.evidence || [])]),
      concerns: Object.freeze([...concerns, `Global budget exhausted: ${postBudget.reason}.`]),
      budgetUsed: budget.snapshot(),
    });
  }

  const status = raw?.status === "blocked" ? "blocked" : "completed";
  return Object.freeze({
    ...baseResult,
    status,
    reason: raw?.reason || null,
    evidence: Object.freeze([...evidence, ...(raw?.evidence || [])]),
    concerns: Object.freeze([...concerns, ...(raw?.concerns || [])]),
    strippedContext: scopedContext.stripped,
    budgetUsed: budget.snapshot(),
  });
}
