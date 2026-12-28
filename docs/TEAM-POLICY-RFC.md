# RFC: Self-Hosted Policy Gateway & Redacted Audit Export

**Status:** RFC / Design Prototype Specification — extends [CONTROL-PLANE.md](CONTROL-PLANE.md)  
**Date:** 2026-12-28  
**Issue:** [#349](https://github.com/Quasynvo/Quasnooze/issues/349)  
**Standalone guarantee:** Single-user local Quasnooze **must remain fully functional** with zero policy gateway configured.

---

## 1. Non-Widening Policy Model

A team-operated, self-hosted policy gateway may **restrict** local permissions — it can **never widen** them.

| Condition | Required local behavior |
|---|---|
| Gateway says `allow: shell`, local config/gate says `deny` or `ask` | **Local wins** — tool stays denied or requires explicit local approval. |
| Gateway says `deny: write_file`, local allows `ask` | **Stricter rule wins** — tool is denied with typed refusal (`POLICY_DENIED`). |
| Gateway policy is stale (past TTL) | Fail closed on restricted tool classes; preserve local read-only / deterministic fast-path safety rules. |
| Gateway outage / unreachable | Standalone mode continues under local-only policy for already-authorized safe operations; remote-gated actions fail closed (`POLICY_UNREACHABLE`). |
| Owner kill switch armed (`src/control/killswitch.js`) | **Always overrides** both local and remote policy. Neither the model nor remote policy can disarm it. |

---

## 2. Named, Single-Use Durable Approvals

Builds directly on `src/control/hitl.js`:

- Every deferred approval record binds: `approvalId`, `action`, `argsDigest` (SHA-256 of canonical args — not raw secrets/paths), `subjectId` (from `src/control/identity.js`), `expiresAt`, and `status` (`pending | approved | denied | expired`).
- Replaying an already-consumed `approvalId` or submitting after `expiresAt` returns a typed refusal (`APPROVAL_REPLAY` / `APPROVAL_EXPIRED`).
- Denial is final for that `approvalId`; a new request requires a fresh approval record.

---

## 3. Redacted JSON Lines Audit Export (SIEM Collector Contract)

For two or more self-hosted instances exporting to an operator-owned local SIEM collector (one JSON object per line, UTF-8, `\n` terminated):

```json
{
  "schema": "quasnooze-audit/1",
  "eventId": "sha256:...",
  "prevEventHash": "sha256:...",
  "instanceId": "team-node-a",
  "occurredAt": "2026-12-28T15:00:00Z",
  "eventType": "tool.approval | tool.execution | policy.denial | killswitch.armed",
  "toolClass": "read | write | exec | network | control",
  "decision": "allowed | denied | expired | failed",
  "verificationStatus": "verified | contradicted | unverified | n/a",
  "reasonCode": "POLICY_DENIED | OWNER_KILLSWITCH | APPROVAL_EXPIRED | OK"
}
```

**Explicit exclusions (enforced by allowlist serializer):**
- No user messages, prompts, or assistant replies
- No raw tool arguments or outputs
- No secrets, tokens, or credentials
- No personal filesystem paths or document contents

**Integrity, deduplication, retention & deletion:**
- **Tamper detection:** Each line includes `prevEventHash` forming a SHA-256 hash chain per `instanceId`. Any deleted, reordered, or edited line breaks verification.
- **Deduplication:** Collector deduplicates strictly on `eventId`.
- **Retention & deletion:** Operator configures max age / max bytes locally; tombstone rotation preserves chain verification metadata without retaining deleted content.

---

## 4. Pilot Readiness Status

| Gate | Status |
|---|---|
| Local control plane (`killswitch`, `identity`, `acl`, `gateway`, `hitl`, `a2a`, `schema`) | Implemented & tested (`test/control-plane.test.js`) |
| Standalone operation unaffected | Verified |
| Remote non-widening policy gateway prototype | **Not yet implemented** |
| Two-instance local JSONL SIEM collector & hash-chain verifier test | **Not yet implemented** |
| Multi-tenant RBAC & enterprise SSO | Out of scope for `ENGINEERING_PREVIEW` |
| Pilot readiness verdict | **NOT PILOT-READY** — requires prototype tests & operator security review |
