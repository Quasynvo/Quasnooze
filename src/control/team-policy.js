/**
 * team-policy.js — Non-widening team policy evaluator & redacted hash-chained
 * JSON Lines audit exporter/collector prototype (issue #349 / docs/TEAM-POLICY-RFC.md).
 *
 * Preserves standalone local operation: without a remote policy document,
 * local rules apply directly. With a remote policy, the stricter rule ALWAYS
 * wins — remote policy can never widen local permissions, and the owner kill
 * switch overrides everything.
 */
import { createHash } from "node:crypto";
import { isArmed } from "./killswitch.js";

export const AUDIT_SCHEMA = "quasnooze-audit/1";
const GENESIS_HASH = "sha256:0000000000000000000000000000000000000000000000000000000000000000";

// Strictness ranking: higher number = more restrictive (always wins).
const STRICTNESS = Object.freeze({
  allow: 0,
  ask: 1,
  deny: 2,
});

const ALLOWED_TOOL_CLASSES = new Set(["read", "write", "exec", "network", "control"]);
const ALLOWED_EVENT_TYPES = new Set(["tool.approval", "tool.execution", "policy.denial", "killswitch.armed"]);
const ALLOWED_DECISIONS = new Set(["allowed", "denied", "expired", "failed"]);
const ALLOWED_VERIFICATION = new Set(["verified", "contradicted", "unverified", "n/a"]);
const RESTRICTED_CLASSES = new Set(["write", "exec", "network"]);

function normalizeDecision(val, fallback = "ask") {
  return Object.hasOwn(STRICTNESS, val) ? val : fallback;
}

/**
 * Evaluate the effective permission for a tool class.
 * Invariants:
 *   1. Owner kill switch always denies immediately (`OWNER_KILLSWITCH`).
 *   2. Remote policy can ONLY restrict local policy (stricter wins).
 *   3. Stale or unreachable remote policy fails closed on restricted classes.
 */
export function evaluateEffectivePolicy({
  toolClass = "read",
  localPolicy = {},
  remotePolicy = null,
  remoteRequired = false,
  remoteReachable = true,
  now = Date.now(),
  killSwitchArmed = isArmed(),
} = {}) {
  const cls = ALLOWED_TOOL_CLASSES.has(toolClass) ? toolClass : "exec";
  if (killSwitchArmed) {
    return { decision: "deny", reasonCode: "OWNER_KILLSWITCH", source: "killswitch", toolClass: cls };
  }

  const localRule = normalizeDecision(localPolicy?.[cls], cls === "read" ? "allow" : "ask");
  const hasRemote = remotePolicy && typeof remotePolicy === "object";

  if (!remoteReachable) {
    if (remoteRequired && RESTRICTED_CLASSES.has(cls)) {
      return { decision: "deny", reasonCode: "POLICY_UNREACHABLE", source: "fail-closed", toolClass: cls };
    }
    return { decision: localRule, reasonCode: "LOCAL_STANDALONE", source: "local", toolClass: cls };
  }

  if (!hasRemote) {
    return { decision: localRule, reasonCode: "LOCAL_STANDALONE", source: "local", toolClass: cls };
  }

  // Check remote policy staleness (expiresAt).
  const expiresMs = remotePolicy.expiresAt ? Date.parse(remotePolicy.expiresAt) : Infinity;
  if (Number.isFinite(expiresMs) && now > expiresMs) {
    if (RESTRICTED_CLASSES.has(cls)) {
      return { decision: "deny", reasonCode: "POLICY_STALE", source: "fail-closed", toolClass: cls };
    }
    return { decision: localRule, reasonCode: "LOCAL_STANDALONE", source: "local", toolClass: cls };
  }

  const remoteRule = normalizeDecision(remotePolicy.rules?.[cls], localRule);
  // Strictly non-widening: pick whichever rule has higher strictness rank.
  if (STRICTNESS[remoteRule] > STRICTNESS[localRule]) {
    return {
      decision: remoteRule,
      reasonCode: remoteRule === "deny" ? "POLICY_DENIED" : "POLICY_RESTRICTED",
      source: "remote-restricted",
      toolClass: cls,
    };
  }
  return {
    decision: localRule,
    reasonCode: localRule === "deny" ? "LOCAL_DENIED" : "OK",
    source: "local",
    toolClass: cls,
  };
}

function sha256Prefixed(text) {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

function hashEventBody(fields) {
  const canonical = JSON.stringify([
    fields.schema,
    fields.prevEventHash,
    fields.instanceId,
    fields.occurredAt,
    fields.eventType,
    fields.toolClass,
    fields.decision,
    fields.verificationStatus,
    fields.reasonCode,
  ]);
  return sha256Prefixed(canonical);
}

/**
 * Create a redacted, hash-chained JSON Lines audit log for one instance.
 * Explicitly excludes messages, prompts, raw tool arguments, secrets, and paths.
 */
export function createRedactedAuditLog({ instanceId = "node-local", maxEvents = 500 } = {}) {
  const safeInstanceId = String(instanceId || "node-local").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
  const events = [];
  let prevEventHash = GENESIS_HASH;

  function append({
    occurredAt = new Date().toISOString(),
    eventType = "tool.execution",
    toolClass = "read",
    decision = "allowed",
    verificationStatus = "n/a",
    reasonCode = "OK",
  } = {}) {
    const record = {
      schema: AUDIT_SCHEMA,
      prevEventHash,
      instanceId: safeInstanceId,
      occurredAt: new Date(occurredAt).toISOString(),
      eventType: ALLOWED_EVENT_TYPES.has(eventType) ? eventType : "tool.execution",
      toolClass: ALLOWED_TOOL_CLASSES.has(toolClass) ? toolClass : "exec",
      decision: ALLOWED_DECISIONS.has(decision) ? decision : "failed",
      verificationStatus: ALLOWED_VERIFICATION.has(verificationStatus) ? verificationStatus : "n/a",
      reasonCode: String(reasonCode || "OK").replace(/[^A-Z0-9_]/g, "_").slice(0, 48),
    };
    const eventId = hashEventBody(record);
    const full = { schema: record.schema, eventId, ...record };
    events.push(full);
    prevEventHash = eventId;
    while (events.length > maxEvents) events.shift();
    return full;
  }

  function toJsonLines() {
    return events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : "");
  }

  return { append, toJsonLines, events: () => [...events] };
}

/**
 * Verify hash-chain integrity across an ordered array of audit events
 * belonging to a single instance. Detects edits, deletions, and reordering.
 */
export function verifyAuditChain(events = [], { allowTruncatedHead = false } = {}) {
  if (!Array.isArray(events)) return { valid: false, reason: "events must be an array", brokenAt: 0 };
  let expectedPrev = allowTruncatedHead && events[0] ? events[0].prevEventHash : GENESIS_HASH;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== "object" || ev.schema !== AUDIT_SCHEMA) {
      return { valid: false, reason: "invalid schema", brokenAt: i };
    }
    if (ev.prevEventHash !== expectedPrev) {
      return { valid: false, reason: "broken prevEventHash link", brokenAt: i };
    }
    const recomputed = hashEventBody(ev);
    if (ev.eventId !== recomputed) {
      return { valid: false, reason: "eventId digest mismatch (tampered record)", brokenAt: i };
    }
    expectedPrev = ev.eventId;
  }
  return { valid: true, count: events.length, headHash: expectedPrev };
}

/**
 * Ingest JSON Lines from one or more instances into an in-memory collector,
 * deduplicating strictly on `eventId` and verifying per-instance hash chains.
 */
export function createAuditCollector() {
  const seen = new Set();
  const byInstance = new Map();

  function ingestJsonl(jsonlText = "") {
    const lines = String(jsonlText).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let accepted = 0;
    let duplicates = 0;
    const rejected = [];

    for (const line of lines) {
      let ev;
      try { ev = JSON.parse(line); } catch { rejected.push("invalid json"); continue; }
      if (!ev || ev.schema !== AUDIT_SCHEMA || typeof ev.eventId !== "string") {
        rejected.push("invalid schema");
        continue;
      }
      if (seen.has(ev.eventId)) {
        duplicates++;
        continue;
      }
      seen.add(ev.eventId);
      const list = byInstance.get(ev.instanceId) || [];
      list.push(ev);
      byInstance.set(ev.instanceId, list);
      accepted++;
    }
    return { accepted, duplicates, rejectedCount: rejected.length };
  }

  function verifyAll() {
    const results = {};
    let allValid = true;
    for (const [id, list] of byInstance.entries()) {
      const check = verifyAuditChain(list);
      results[id] = check;
      if (!check.valid) allValid = false;
    }
    return { allValid, instances: results };
  }

  return { ingestJsonl, verifyAll, count: () => seen.size };
}
