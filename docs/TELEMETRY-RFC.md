# RFC: Opt-In Aggregate Reliability Reporting (`metrics --preview`)

**Status:** RFC / Design Only — **NO upload service exists and NO telemetry leaves the device**  
**Date:** 2026-12-28  
**Issue:** [#347](https://github.com/Quasynvo/Quasnooze/issues/347)  
**Prerequisite:** Formal privacy review **must** be completed and documented before enabling any collection endpoint.

---

## 1. Principle & Default

Quasnooze's existing local beta metrics (`src/beta-metrics.js`) stay **strictly local on disk by default**. Declining, revoking opt-in, or running offline **must produce zero network requests** — enforced by both code gating and an independent loopback recording transport test (matching the pattern in `#357` / `test/phase1-reliability-trust.test.js`).

---

## 2. Planned Setup Choice & `metrics --preview` Contract

Before any future upload feature can exist:

1. **Unchecked-by-default setup prompt:** During onboarding/setup, users may explicitly choose *Keep metrics local only (default)* or *Share anonymous coarse counters*.
2. **Exact payload preview (`metrics --preview`):** Prints:
   - Exact destination HTTPS URL (or `DISABLED — local only`)
   - Exact serialized UTF-8 JSON payload
   - Byte length and SHA-256 digest (reusing `src/cloud-escalation.js` preview conventions)
   - Explicit opt-out confirmation (`revoking deletes queued payloads immediately and prevents all future sends`).

---

## 3. Strict Counter-Only Allowlist

**Allowed fields (coarse, non-identifying aggregates only):**

```json
{
  "schema": "quasnooze-aggregate-metrics/1",
  "window": "2026-W52",
  "appVersion": "engineering-preview",
  "osFamily": "win32 | darwin | linux",
  "hardwareTier": "low | standard | high",
  "counters": {
    "fastPathMatched": 0,
    "fastPathFallback": 0,
    "verificationVerified": 0,
    "verificationContradicted": 0,
    "verificationUnverified": 0,
    "approvalsGranted": 0,
    "approvalsDenied": 0,
    "returnEvents": {
      "day1": false,
      "day7": false,
      "day28": false
    }
  }
}
```

**Strictly prohibited fields (must be rejected by serialization tests against sensitive fixtures):**
- Prompts, assistant replies, tool arguments, tool output, or error stack traces
- Audio, transcripts, or microphone device names
- File paths, filenames, folder labels, URLs, or document text
- Usernames, emails, hostnames, IP addresses, API keys, or persistent device/user IDs
- Exact timestamps finer than an ISO week bucket (`YYYY-Www`)

---

## 4. Local Return Events, Sampling Bias & Small-Cohort Suppression

- **Local Day 1 / Day 7 / Day 28 return events:** Computed strictly inside the local install (`src/beta-metrics.js`) by comparing coarse calendar buckets relative to the local install date. No cross-session or persistent tracking identifier is transmitted.
- **Sampling bias:** Opt-in telemetry over-represents engaged, privacy-tolerant early adopters. Any published report must disclose sample size (`n`), collection window, and selection bias.
- **Small-cohort suppression:** In any quarterly trust report, buckets with fewer than `k = 20` reporting installs must be suppressed (`< 20`) or rolled into `"other"` to prevent re-identification.
- **Retention & deletion:** Proposed raw aggregate inbox retention: 90 days; rolled-up quarterly summaries retained without individual records. Local revocation wipes pending outbound bundles immediately.

---

## 5. Implementation & Review Gates (Not Yet Authorized)

- [ ] Complete privacy review sign-off by maintainer/reviewer.
- [ ] Implement allowlist serializer + negative tests with synthetic secret/path/prompt fixtures.
- [ ] Add `metrics --preview` CLI command and setup toggle (default: off).
- [ ] Add transport test proving zero requests when declined, revoked, or offline.
- [ ] Publish sample quarterly trust report demonstrating small-cohort suppression (`k < 20`).
