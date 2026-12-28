import test from "node:test";
import assert from "node:assert/strict";

import {
  FAILURE_KINDS,
  classifyTestRun,
  createTddSession,
  redactTddEvidence,
} from "../src/agent/tdd-engine.js";

test("#237: TDD engine is opt-in and runs full red -> green -> refactor cycle with approved argv", async () => {
  assert.throws(() => createTddSession({ taskId: "t1", command: "node", args: ["--test"] }), /opt-in/);

  const session = createTddSession({
    taskId: "task-tdd-1",
    optIn: true,
    command: "node",
    args: ["--test", "test/sample.test.js"],
    cwd: "/workspace/demo",
  });
  const preview = session.previewCommand();
  assert.equal(preview.command, "node");
  assert.equal(preview.risk, "execute-local-command");
  assert.equal(preview.requiresApproval, true);

  session.recordTestAdded({ revision: "rev-test-1", targetFile: "test/sample.test.js" });

  // RED witnessed on assertion failure, with secret redacted
  const red = await session.run({
    phase: "red",
    approval: { allowed: true },
    currentTestRevision: "rev-test-1",
    currentCodeRevision: "rev-code-0",
    runner: async () => ({
      exitCode: 1,
      stdout: "not ok 1 - fails as expected\nAssertionError [ERR_ASSERTION]: 1 !== 2\nBearer abcdef1234567890",
      stderr: "",
    }),
  });
  assert.equal(red.status, "red-witnessed");
  assert.doesNotMatch(red.evidence.stdout, /abcdef1234567890/);
  assert.match(red.evidence.stdout, /Bearer \[REDACTED\]/);
  assert.equal(session.snapshot().state, "red-witnessed");
  assert.equal(session.snapshot().tddComplete, false);

  // GREEN verified
  const green = await session.run({
    phase: "green",
    approval: { allowed: true },
    currentTestRevision: "rev-test-1",
    currentCodeRevision: "rev-code-1",
    runner: async () => ({ exitCode: 0, stdout: "# tests 1\n# pass 1", stderr: "" }),
  });
  assert.equal(green.status, "green-verified");
  assert.equal(session.snapshot().tddComplete, true);

  // Refactor invalidates completion until fresh run passes
  session.markRefactor({ codeRevision: "rev-code-2", note: "extract helper" });
  assert.equal(session.snapshot().refactorPending, true);
  assert.equal(session.snapshot().tddComplete, false);

  const refactor = await session.run({
    phase: "refactor",
    approval: { allowed: true },
    currentTestRevision: "rev-test-1",
    currentCodeRevision: "rev-code-2",
    runner: async () => ({ exitCode: 0, stdout: "# tests 1\n# pass 1", stderr: "" }),
  });
  assert.equal(refactor.status, "refactor-verified");
  assert.equal(session.snapshot().state, "refactor-verified");
  assert.equal(session.snapshot().tddComplete, true);
});

test("#237: syntax, missing runner, timeout, skipped, stale revision and unknown failures cannot count as RED or GREEN", async () => {
  assert.equal(classifyTestRun({ exitCode: 1, stderr: "SyntaxError: Unexpected token" }), FAILURE_KINDS.SYNTAX_ERROR);
  assert.equal(classifyTestRun({ errorCode: "ENOENT", stderr: "command not found" }), FAILURE_KINDS.MISSING_RUNNER);
  assert.equal(classifyTestRun({ timedOut: true }), FAILURE_KINDS.TIMEOUT);
  assert.equal(classifyTestRun({ exitCode: 0, totalTests: 0 }), FAILURE_KINDS.SKIPPED);
  assert.equal(classifyTestRun({ exitCode: 0, stdout: "# pass 0\n# skipped 2" }), FAILURE_KINDS.SKIPPED);
  assert.equal(
    classifyTestRun({ exitCode: 1, expectedTestRevision: "r1", actualTestRevision: "r2", stdout: "AssertionError" }),
    FAILURE_KINDS.STALE_REVISION,
  );
  assert.equal(classifyTestRun({ exitCode: 1, stdout: "something broke mysteriously" }), FAILURE_KINDS.UNKNOWN_FAILURE);

  const session = createTddSession({ taskId: "task-tdd-2", optIn: true, command: "node", args: ["--test"] });
  session.recordTestAdded({ revision: "r1" });
  const badRed = await session.run({
    phase: "red",
    approval: { allowed: true },
    currentTestRevision: "r1",
    runner: async () => ({ exitCode: 1, stderr: "SyntaxError: Unexpected token" }),
  });
  assert.equal(badRed.status, "invalid-red");
  assert.equal(session.snapshot().state, "test-added");

  // Green rejected because RED was never witnessed
  const rejectedGreen = await session.run({
    phase: "green",
    approval: { allowed: true },
    runner: async () => ({ exitCode: 0, stdout: "# pass 1" }),
  });
  assert.equal(rejectedGreen.status, "rejected");
  assert.equal(rejectedGreen.executed, false);
});

test("#237: denial and unattended mode execute zero commands, and human exception is explicitly unverified", async () => {
  let calls = 0;
  const session = createTddSession({ taskId: "task-tdd-3", optIn: true, command: "node", args: ["--test"] });
  session.recordTestAdded({ revision: "r1" });

  const denied = await session.run({
    phase: "red",
    approval: { allowed: false },
    runner: async () => { calls += 1; return { exitCode: 1, stdout: "AssertionError" }; },
  });
  assert.equal(denied.executed, false);
  assert.equal(denied.reason, "APPROVAL_DENIED");

  const unattended = await session.run({
    phase: "red",
    approval: { allowed: true },
    unattended: true,
    runner: async () => { calls += 1; return { exitCode: 1, stdout: "AssertionError" }; },
  });
  assert.equal(unattended.executed, false);
  assert.equal(unattended.reason, "UNATTENDED_DENIED");
  assert.equal(calls, 0);

  session.markHumanException({ reason: "legacy fixture lacks deterministic runner", actor: "owner" });
  const snap = session.snapshot();
  assert.equal(snap.state, "exception-unverified");
  assert.equal(snap.unverified, true);
  assert.equal(snap.tddComplete, false);
  assert.equal(redactTddEvidence("api_key=supersecret123"), "api_key=[REDACTED]");
});
