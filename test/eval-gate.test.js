import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EVAL_GATE_MEMBERS, runEvalGate, renderEvalGate, summarize } from "../scripts/evaluate-all.js";

test("the gate roster names the offline evaluators and their scripts exist", () => {
  const ids = EVAL_GATE_MEMBERS.map((m) => m.id);
  for (const id of ["voice-scenarios", "conversation", "retrieval", "fast-path-latency", "acceptance", "bench-check"]) {
    assert.ok(ids.includes(id), `roster includes ${id}`);
  }
});

test("summarize picks obvious numeric headlines, else stays generic", () => {
  assert.equal(summarize({ overallRate: 0.95 }), "95%");
  assert.equal(summarize({ recallAt5: 1 }), "R@5 1");
  assert.equal(summarize({}), "ran");
  assert.equal(summarize(null), "ran");
});

test("a failing member fails the gate without masking the others", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-evalgate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "pass.js"), "console.log(JSON.stringify({ok:true}));\n");
  writeFileSync(join(dir, "fail.js"), "console.error('boom'); process.exit(1);\n");
  const gate = await runEvalGate({
    cwd: dir,
    members: [
      { id: "pass", script: "pass.js", why: "fixture" },
      { id: "fail", script: "fail.js", why: "fixture" },
    ],
  });
  assert.equal(gate.ok, false);
  assert.deepEqual(gate.failed, ["fail"]);
  assert.equal(gate.members.length, 2);
  assert.match(renderEvalGate(gate), /GATE FAIL \(fail\)/);
});

test("a hanging member is timed out, not waited on forever", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-evalgate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "hang.js"), "setTimeout(() => {}, 30000);\n");
  const gate = await runEvalGate({
    cwd: dir,
    timeoutMs: 400,
    members: [{ id: "hang", script: "hang.js", why: "fixture" }],
  });
  assert.equal(gate.ok, false);
  assert.ok(gate.members[0].ms < 10_000, `timed out promptly (${gate.members[0].ms}ms)`);
});

test("an all-pass fixture gate reports PASS", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qn-evalgate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "pass.js"), "console.log(JSON.stringify({rate:1}));\n");
  const gate = await runEvalGate({ cwd: dir, members: [{ id: "pass", script: "pass.js", why: "fixture" }] });
  assert.equal(gate.ok, true);
  assert.match(renderEvalGate(gate), /GATE PASS/);
});
