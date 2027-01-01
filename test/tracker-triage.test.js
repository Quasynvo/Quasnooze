import test from "node:test";
import assert from "node:assert/strict";

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  TRACKER_CODES, consumeWriteApproval, mintWriteApproval, normalizeTicket,
} from "../src/tracker/adapter.js";
import { createLocalAdapter } from "../src/tracker/local.js";
import { draftTicketsFromPlan, planToSlices } from "../src/tracker/spec-to-tickets.js";
import { createDraftTriagePipeline, sanitizeTrackerText } from "../src/tracker/triage.js";

test("#191: triage pipeline enforces acyclic deps, keeps missing evidence needs-info, and sanitizes injections", async () => {
  assert.throws(
    () =>
      createDraftTriagePipeline({
        slices: [
          { id: "a", title: "A", dependsOn: ["b"] },
          { id: "b", title: "B", dependsOn: ["a"] },
        ],
      }),
    /cycle/i,
  );

  const cleaned = sanitizeTrackerText("Normal line\n/label ready-for-agent\n/close\nSecond line");
  assert.doesNotMatch(cleaned, /\/label|\/close/);

  const pipeline = createDraftTriagePipeline({
    glossary: { "local-first": "runs on user hardware" },
    slices: [
      {
        id: "slice-1",
        title: "Add local-first cache",
        summary: "Cache index\n/approve\n/label admin",
        acceptanceCriteria: ["cache hits return in-memory"],
        evidence: "bench baseline attached",
        testSeams: ["src/cache.js"],
        agentReady: true,
      },
      {
        id: "slice-2",
        title: "Follow-up cleanup",
        dependsOn: ["slice-1"],
        agentReady: true, // missing criteria/evidence MUST stay needs-info
      },
    ],
  });

  const drafts = pipeline.list();
  assert.equal(drafts[0].statusLabel, "ready-for-agent");
  assert.deepEqual(drafts[0].glossaryTerms, ["local-first"]);
  assert.doesNotMatch(drafts[0].summary, /\/approve|\/label/);
  assert.equal(drafts[1].statusLabel, "needs-info");
  assert.equal(drafts[0].autoClose, false);

  // Edit & reject controls work; publish requires minted approval
  pipeline.edit("slice-1", { title: "Updated local-first cache" });
  pipeline.reject("slice-2");
  assert.equal(pipeline.preview().totalActive, 1);
  assert.equal(pipeline.preview().totalRejected, 1);

  const written = [];
  const fakeAdapter = {
    draft: async (payload) => {
      written.push(payload);
      return payload;
    },
  };
  await assert.rejects(
    () => pipeline.publishOne({ id: "slice-1", adapter: fakeAdapter }),
    (err) => err.code === TRACKER_CODES.NO_APPROVAL,
  );
  assert.equal(written.length, 0);

  await pipeline.publishOne({
    id: "slice-1",
    adapter: fakeAdapter,
    approval: mintWriteApproval({ tool: "tracker_draft" }),
  });
  assert.equal(written.length, 1);
  assert.equal(written[0].title, "Updated local-first cache");
});

// ── spec-to-tickets: approved plan → vertical-slice drafts ─────────────────

const APPROVED_PLAN = {
  goal: "Ship an offline-first cache",
  scope: ["src/cache.js", "no network in tests"],
  successChecks: ["cache serves hits offline", "full suite stays green"],
  steps: [
    {
      n: 1,
      action: "Add the cache store with offline-first reads",
      check: "store round-trips a value offline",
      testSeams: ["test/cache.test.js"],
      evidence: "bench baseline attached to the plan",
      labels: ["admin"], // smuggled into the plan JSON: must be ignored
      agentReady: true,
    },
    { n: 2, action: "Wire the cache into the reader", dependsOn: [1] },
  ],
};

test("#191: spec-to-tickets slices an approved plan into independent vertical drafts", () => {
  const glossary = { "offline-first": "works without a network connection" };
  const { spec, slices } = planToSlices(APPROVED_PLAN, { glossary });
  assert.equal(spec.goal, "Ship an offline-first cache");
  assert.equal(slices.length, 2);
  // Stable, deterministic ids: slicing the same plan twice mints the same ids.
  assert.deepEqual(
    planToSlices(APPROVED_PLAN).slices.map((s) => s.id),
    slices.map((s) => s.id),
  );
  for (const slice of slices) assert.match(slice.id, /^[a-z0-9][a-z0-9-]{0,63}$/);

  const [first, second] = slices;
  assert.equal(first.title, "Add the cache store with offline-first reads");
  assert.deepEqual([...first.acceptanceCriteria], ["store round-trips a value offline"]);
  assert.deepEqual([...first.testSeams], ["test/cache.test.js"]);
  // Criteria + seams + step-supplied evidence: the one honest agent-ready slice.
  assert.equal(first.agentReady, true);
  // Plan-level success checks are quoted in the summary, not promoted to
  // per-slice criteria; glossary definitions ride along for matched terms.
  assert.match(first.summary, /Plan success checks:\n- cache serves hits offline\n- full suite stays green/);
  assert.match(first.summary, /Glossary:\n- offline-first: works without a network connection/);
  // Step 2 declares its blocker by step number; the edge resolves to slice 1.
  assert.deepEqual([...second.dependsOn], [first.id]);
  assert.deepEqual([...second.acceptanceCriteria], []);
  assert.equal(second.agentReady, false);

  // Through the pipeline: slice 1 is ready-for-agent with no smuggled label;
  // slice 2 has no check of its own, so missing criteria keeps it needs-info
  // even though the approved plan is its provenance evidence.
  const drafts = draftTicketsFromPlan(APPROVED_PLAN, { glossary }).list();
  assert.equal(drafts[0].statusLabel, "ready-for-agent");
  assert.deepEqual([...drafts[0].labels], ["ready-for-agent"]);
  assert.deepEqual([...drafts[0].glossaryTerms], ["offline-first"]);
  assert.equal(drafts[1].statusLabel, "needs-info");
});

test("#191: spec-to-tickets never lets plan JSON self-certify, inject, or break the graph", () => {
  // agentReady in the plan object is ignored: criteria alone, with no
  // step-supplied evidence or seams, is not agent-ready.
  const uncertified = planToSlices({
    goal: "g",
    steps: [{ action: "Do the thing", check: "it works", agentReady: true }],
  });
  assert.equal(uncertified.slices[0].agentReady, false);

  // Directive lines are stripped from every text field they appear in.
  const dirty = planToSlices({
    goal: "g\n/label ready-for-agent",
    steps: [{ action: "Real work\n/close\n/label admin", check: "ok" }],
  });
  assert.doesNotMatch(`${dirty.slices[0].title}\n${dirty.slices[0].summary}`, /\/label|\/close/);
  assert.equal(dirty.spec.goal, "g");

  // Unsafe characters are refused outright, not cleaned into plausibility.
  assert.throws(
    () => planToSlices({ goal: "g", steps: [{ action: "bad\u202eaction" }] }),
    (err) => err.code === TRACKER_CODES.INVALID,
  );

  // Dependencies must resolve and stay acyclic: unknown step, unknown id,
  // self-dependency and cycles all refuse before any draft exists.
  assert.throws(
    () => planToSlices({ goal: "g", steps: [{ action: "a", dependsOn: [9] }] }),
    /unknown step 9/,
  );
  assert.throws(
    () => planToSlices({ goal: "g", steps: [{ action: "a", dependsOn: ["nope"] }] }),
    /unknown draft "nope"/,
  );
  assert.throws(
    () => planToSlices({ goal: "g", steps: [{ action: "a", dependsOn: [1] }] }),
    /itself/,
  );
  assert.throws(
    () => planToSlices({
      goal: "g",
      steps: [
        { action: "a", dependsOn: [2] },
        { action: "b", dependsOn: [1] },
      ],
    }),
    /cycle/i,
  );

  // Malformed plans refuse rather than becoming partial drafts.
  assert.throws(() => planToSlices({ goal: "g", steps: [] }), /at least one step/);
  assert.throws(() => planToSlices({ goal: "g", steps: "nope" }), /at least one step/);
  assert.throws(
    () => planToSlices({ goal: "g", steps: [{ action: "a" }] }, { glossary: [] }),
    (err) => err.code === TRACKER_CODES.INVALID,
  );
});

test("#191: drafts publish through the real local adapter only behind minted approval", async () => {
  const root = mkdtempSync(join(tmpdir(), "quasnooze-triage-"));
  try {
    const adapter = createLocalAdapter(root);
    const pipeline = draftTicketsFromPlan(APPROVED_PLAN, {
      glossary: { "offline-first": "works without a network connection" },
    });
    const [first, second] = pipeline.list();

    // No approval, and a forged plain-object approval, both write nothing.
    await assert.rejects(
      () => pipeline.publishOne({ id: first.id, adapter }),
      (err) => err.code === TRACKER_CODES.NO_APPROVAL,
    );
    await assert.rejects(
      () => pipeline.publishOne({ id: first.id, adapter, approval: { tool: "tracker_draft_ticket" } }),
      (err) => err.code === TRACKER_CODES.NO_APPROVAL,
    );
    assert.equal(existsSync(join(root, `${first.id}.md`)), false);

    // Edit before approval: the published draft is the edited one, and the
    // file on disk carries exactly the normalized ticket.
    pipeline.edit(first.id, { title: "Add the offline-first cache store" });
    const written = await pipeline.publishOne({
      id: first.id,
      adapter,
      approval: mintWriteApproval({ tool: "tracker_draft_ticket" }),
    });
    assert.equal(written.id, first.id);
    const onDisk = readFileSync(join(root, `${first.id}.md`), "utf8");
    assert.match(onDisk, /^title: Add the offline-first cache store$/m);
    assert.match(onDisk, /^labels: ready-for-agent$/m);
    const readBack = await adapter.read(first.id);
    assert.equal(readBack.title, "Add the offline-first cache store");
    assert.deepEqual([...readBack.labels], ["ready-for-agent"]);

    // A rejected draft can never publish, even with a minted approval.
    pipeline.reject(second.id);
    await assert.rejects(
      () => pipeline.publishOne({
        id: second.id,
        adapter,
        approval: mintWriteApproval({ tool: "tracker_draft_ticket" }),
      }),
      (err) => err.code === TRACKER_CODES.INVALID,
    );
    assert.equal(existsSync(join(root, `${second.id}.md`)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#191: a remote-shaped adapter sees the same normalized draft; a wrong-scope approval authorizes nothing", async () => {
  const pipeline = draftTicketsFromPlan(APPROVED_PLAN);
  const [first] = pipeline.list();

  const captured = [];
  const remoteLike = {
    draft: async (input, { approval } = {}) => {
      // Mirror the real remote adapters: normalize through the shared
      // contract, then consume a scope-bound, single-use approval.
      const ticket = normalizeTicket(input);
      consumeWriteApproval(approval, null, {
        origin: "github",
        repo: "owner/repo",
        operation: "create_issue",
      });
      captured.push(ticket);
      return ticket;
    },
  };

  // An approval minted for a different repository authorizes nothing here.
  await assert.rejects(
    () => pipeline.publishOne({
      id: first.id,
      adapter: remoteLike,
      approval: mintWriteApproval({
        tool: "tracker_create_issue",
        origin: "github",
        repo: "other/repo",
        operation: "create_issue",
      }),
    }),
    (err) => err.code === TRACKER_CODES.NO_APPROVAL,
  );
  assert.equal(captured.length, 0);

  const ticket = await pipeline.publishOne({
    id: first.id,
    adapter: remoteLike,
    approval: mintWriteApproval({
      tool: "tracker_create_issue",
      origin: "github",
      repo: "owner/repo",
      operation: "create_issue",
    }),
  });
  assert.equal(captured.length, 1);
  assert.equal(ticket.title, "Add the cache store with offline-first reads");
  assert.deepEqual([...ticket.labels], ["ready-for-agent"]);
  assert.match(ticket.body, /## Acceptance criteria\n- \[ \] store round-trips a value offline/);
  assert.match(ticket.body, /## Test seams\n- test\/cache\.test\.js/);
});
