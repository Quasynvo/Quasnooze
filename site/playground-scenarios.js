/**
 * Interactive Verification Playground scenarios for the Quasnooze website.
 * Every scenario executes the real portable read-back verifier in
 * ./verify/verify-core.js against synthetic in-memory snapshots.
 */
import {
  verifyWithAdapter,
  evaluateWriteReadBack,
  evaluateRecordReadBack,
  resolveExecutionStatus,
  VERIFIED,
  CONTRADICTED,
  UNVERIFIED,
  EXECUTION_STATUS,
} from "./verify/verify-core.js";

export const PLAYGROUND_SCENARIOS = Object.freeze([
  {
    id: "write-ok",
    title: "Successful file write",
    short: "Clean read-back",
    request: "Save my meeting notes as meeting.txt.",
    action: "write_file",
    permission: "Approved (workspace file write)",
    toolClaim: "Tool reported success (46 bytes written)",
    recovery: "Not required — verified receipt stored.",
    failureId: "write-mismatch",
    run: () =>
      verifyWithAdapter({
        action: "write_file",
        args: { path: "meeting.txt", content: "Action items: finalize release notes by Friday." },
        claimed: { ok: true, bytes: 47 },
        adapter: (args) =>
          evaluateWriteReadBack({
            expected: args.content,
            actual: args.content,
            exists: true,
            readable: true,
            expectedSha: "7c4e9a2f",
            actualSha: "7c4e9a2f",
          }),
      }),
  },
  {
    id: "write-mismatch",
    title: "Incorrect file contents",
    short: "Silent truncation",
    request: "Save my meeting notes as meeting.txt.",
    action: "write_file",
    permission: "Approved (workspace file write)",
    toolClaim: "Tool reported success (claimed full notes saved)",
    recovery: "Available — keep draft, offer retry with full payload & diff review.",
    failureId: "write-missing",
    run: () =>
      verifyWithAdapter({
        action: "write_file",
        args: { path: "meeting.txt", content: "Action items: finalize release notes by Friday." },
        claimed: { ok: true, bytes: 47 },
        adapter: (args) =>
          evaluateWriteReadBack({
            expected: args.content,
            actual: "Action items: fin",
            exists: true,
            readable: true,
            expectedSha: "7c4e9a2f",
            actualSha: "10b3cc81",
          }),
      }),
  },
  {
    id: "write-missing",
    title: "Missing file",
    short: "ENOENT on read-back",
    request: "Save my meeting notes as meeting.txt.",
    action: "write_file",
    permission: "Approved (workspace file write)",
    toolClaim: "Tool reported success (saved meeting.txt)",
    recovery: "Available — refuse 'done' claim; prompt folder check or retry.",
    failureId: "reminder-missing",
    run: () =>
      verifyWithAdapter({
        action: "write_file",
        args: { path: "meeting.txt", content: "Action items: finalize release notes by Friday." },
        claimed: { ok: true },
        adapter: (args) =>
          evaluateWriteReadBack({
            expected: args.content,
            actual: "",
            exists: false,
            readable: false,
          }),
      }),
  },
  {
    id: "reminder-missing",
    title: "Failed reminder",
    short: "Record absent",
    request: "Remind me to send the invoice tomorrow at 9:00 AM.",
    action: "create_reminder",
    permission: "Approved (local reminder store)",
    toolClaim: "Tool reported success (reminder scheduled)",
    recovery: "Available — re-prompt confirmation; never claim reminder is active.",
    failureId: "reminder-dup",
    run: () =>
      verifyWithAdapter({
        action: "create_reminder",
        args: { title: "Send invoice", due: "tomorrow 09:00" },
        claimed: { ok: true },
        adapter: () =>
          evaluateRecordReadBack({
            expectedTitle: "Send invoice",
            found: false,
            duplicateCount: 0,
          }),
      }),
  },
  {
    id: "reminder-dup",
    title: "Duplicate operation",
    short: "2 identical copies",
    request: "Remind me to send the invoice tomorrow at 9:00 AM.",
    action: "create_reminder",
    permission: "Approved (local reminder store)",
    toolClaim: "Tool reported success (1 reminder created)",
    recovery: "Available — highlight duplicate IDs and offer one-click dedupe preview.",
    failureId: "perm-denied",
    run: () =>
      verifyWithAdapter({
        action: "create_reminder",
        args: { title: "Send invoice", due: "tomorrow 09:00" },
        claimed: { ok: true },
        adapter: () =>
          evaluateRecordReadBack({
            expectedTitle: "Send invoice",
            found: true,
            actualTitle: "Send invoice",
            expectedDue: "tomorrow 09:00",
            actualDue: "tomorrow 09:00",
            duplicateCount: 2,
          }),
      }),
  },
  {
    id: "perm-denied",
    title: "Permission denied",
    short: "Blocked before run",
    request: "Write notes to C:\\System\\meeting.txt outside my workspace.",
    action: "write_file",
    permission: "Denied — policy blocked path outside workspace",
    toolClaim: "Skipped — tool never executed",
    recovery: "Available — offer saving inside the approved workspace instead.",
    failureId: "incomplete-evidence",
    run: async () => ({
      action: "write_file",
      status: UNVERIFIED,
      executionStatus: resolveExecutionStatus({ ok: false, denied: true }),
      detail: "Blocked by permission gate before execution. Zero files modified.",
      evidence: { denied: true, pathAllowed: false, executed: false },
      flags: ["PERMISSION_DENIED"],
      ms: 0.1,
    }),
  },
  {
    id: "incomplete-evidence",
    title: "Incomplete evidence",
    short: "Adapter threw error",
    request: "Save my meeting notes as meeting.txt.",
    action: "write_file",
    permission: "Approved (workspace file write)",
    toolClaim: "Tool reported success (write finished)",
    recovery: "Available — marked UNVERIFIED (not done); user inspects file directly.",
    failureId: "interrupted",
    run: () =>
      verifyWithAdapter({
        action: "write_file",
        args: { path: "meeting.txt" },
        claimed: { ok: true },
        adapter: () => {
          throw new Error("read-back snapshot timed out");
        },
      }),
  },
  {
    id: "interrupted",
    title: "Interrupted execution",
    short: "Cancelled mid-flight",
    request: "Organize Downloads and save a summary.",
    action: "organize_files",
    permission: "Approved (previewed batch move)",
    toolClaim: "Interrupted by user before completion",
    recovery: "Available — rollback ledger retained for partial changes.",
    failureId: "write-mismatch",
    run: async () => ({
      action: "organize_files",
      status: UNVERIFIED,
      executionStatus: resolveExecutionStatus({ ok: false, cancelled: true }),
      detail: "Run cancelled by user. Partial state cannot be marked verified.",
      evidence: { cancelled: true, executionStatus: EXECUTION_STATUS.CANCELLED, rollbackAvailable: true },
      flags: ["CANCELLED"],
      ms: 0.1,
    }),
  },
]);

export { VERIFIED, CONTRADICTED, UNVERIFIED, EXECUTION_STATUS };
