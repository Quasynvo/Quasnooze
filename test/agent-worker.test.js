import test from "node:test";
import assert from "node:assert/strict";

import {
  ISOLATION_NOTICE,
  createSharedBudget,
  runScopedWorker,
} from "../src/agent/worker.js";

test("#245: scoped worker receives only allowlisted non-secret context and restricted tools", async () => {
  const budget = createSharedBudget({ maxRounds: 4, maxTokens: 5000, maxMs: 10_000 });
  let seen = null;
  const result = await runScopedWorker({
    stepId: "step-1",
    brief: "Summarize module exports",
    pinnedModel: "qwen3:4b",
    parentAllowedTools: ["read_file", "write_file"],
    requestedTools: ["read_file", "spawn_worker", "grant_permission", "delete_all"],
    context: { goal: "refactor", apiToken: "SECRET", unrelatedSession: "nope" },
    contextAllowlist: ["goal", "apiToken"],
    files: [
      { path: "src/a.js", content: "export const a = 1;" },
      { path: ".env", content: "TOKEN=LEAK" },
      { path: "other/b.js", content: "private" },
    ],
    allowedFiles: ["src/a.js", ".env"],
    budget,
    executor: async (env) => {
      seen = env;
      assert.throws(() => env.spawnWorker(), /RECURSIVE_DELEGATION_REFUSED/);
      return { status: "completed", rounds: 1, tokens: 200, evidence: [{ kind: "summary" }] };
    },
  });

  assert.equal(result.status, "completed");
  assert.equal(result.isolationNotice, ISOLATION_NOTICE);
  assert.deepEqual(seen.allowedTools, ["read_file"]);
  assert.deepEqual(seen.context, { goal: "refactor" });
  assert.equal(seen.files.length, 1);
  assert.equal(seen.files[0].path, "src/a.js");
  assert.equal(budget.snapshot().roundsUsed, 1);
  assert.equal(budget.snapshot().tokensUsed, 200);
});

test("#245: child writes require parent approval gate; denial, timeout, unattended mode execute zero writes", async () => {
  const budget = createSharedBudget({ maxRounds: 5, maxTokens: 5000 });
  const gateCalls = [];

  const denied = await runScopedWorker({
    stepId: "step-write",
    brief: "edit file",
    pinnedModel: "qwen3:4b",
    parentAllowedTools: ["write_file"],
    requestedTools: ["write_file"],
    budget,
    approvalGate: async (req) => {
      gateCalls.push(req);
      return { allowed: false };
    },
    executor: async ({ requestWrite }) => {
      const r = await requestWrite({ tool: "write_file", target: "src/a.js" });
      assert.equal(r.executed, false);
      assert.equal(r.reason, "APPROVAL_DENIED");
      return { status: "blocked", reason: r.reason, rounds: 1, tokens: 50 };
    },
  });
  assert.equal(denied.status, "blocked");
  assert.equal(gateCalls.length, 1);
  assert.equal(gateCalls[0].origin, "worker");

  const timedOut = await runScopedWorker({
    stepId: "step-timeout",
    brief: "edit file",
    pinnedModel: "qwen3:4b",
    parentAllowedTools: ["write_file"],
    requestedTools: ["write_file"],
    budget,
    approvalGate: async () => ({ allowed: false, timedOut: true }),
    executor: async ({ requestWrite }) => {
      const r = await requestWrite({ tool: "write_file", target: "src/a.js" });
      assert.equal(r.reason, "APPROVAL_TIMEOUT");
      return { status: "blocked", rounds: 1, tokens: 10 };
    },
  });
  assert.equal(timedOut.status, "blocked");

  const unattended = await runScopedWorker({
    stepId: "step-unattended",
    brief: "edit file",
    pinnedModel: "qwen3:4b",
    parentAllowedTools: ["write_file"],
    requestedTools: ["write_file"],
    unattended: true,
    budget,
    approvalGate: async () => { throw new Error("gate should not be hit unattended"); },
    executor: async ({ requestWrite }) => {
      const r = await requestWrite({ tool: "write_file", target: "src/a.js" });
      assert.equal(r.executed, false);
      assert.equal(r.reason, "UNATTENDED_DENIED");
      return { status: "blocked", rounds: 1, tokens: 10 };
    },
  });
  assert.equal(unattended.status, "blocked");
});

test("#245: recursive delegation, remote model fallback, cancellation and over-budget are refused", async () => {
  const budget = createSharedBudget({ maxRounds: 1, maxTokens: 100 });

  const nested = await runScopedWorker({
    stepId: "nested",
    pinnedModel: "qwen3:4b",
    depth: 1,
    budget,
    executor: async () => { throw new Error("must not run"); },
  });
  assert.equal(nested.status, "blocked");
  assert.equal(nested.reason, "RECURSIVE_DELEGATION_REFUSED");

  const remote = await runScopedWorker({
    stepId: "remote",
    pinnedModel: "qwen3:4b",
    requestedModel: "openai:gpt-5",
    budget,
    executor: async () => { throw new Error("must not run"); },
  });
  assert.equal(remote.status, "blocked");
  assert.equal(remote.reason, "REMOTE_MODEL_FALLBACK_REFUSED");

  const ac = new AbortController();
  ac.abort();
  const cancelled = await runScopedWorker({
    stepId: "cancelled",
    pinnedModel: "qwen3:4b",
    budget,
    signal: ac.signal,
    executor: async () => { throw new Error("must not run"); },
  });
  assert.equal(cancelled.status, "blocked");
  assert.equal(cancelled.reason, "CANCELLED");

  const over = await runScopedWorker({
    stepId: "over",
    pinnedModel: "qwen3:4b",
    budget,
    executor: async () => ({ status: "completed", rounds: 2, tokens: 150 }),
  });
  assert.equal(over.status, "blocked");
  assert.equal(over.reason, "BUDGET_ROUNDS_EXCEEDED");
});
