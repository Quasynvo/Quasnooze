import test from "node:test";
import assert from "node:assert/strict";

import { TRACKER_CODES, mintWriteApproval } from "../src/tracker/adapter.js";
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
