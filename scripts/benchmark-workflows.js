#!/usr/bin/env node
// Deterministic Workflow Studio benchmark: 1, 5, 10, 25, and 50 steps.
// Measures creation, validation, execution, independent verification, and JSON persistence
// strictly separately from real-model inference.
import { performance } from "node:perf_hooks";
import { createWorkflowEngine } from "../src/workflows.js";

const STEP_COUNTS = [1, 5, 10, 25, 50];
const results = [];

for (const count of STEP_COUNTS) {
  let state = null;
  const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, text: `Task ${i}`, done: i % 3 === 0 }));
  const engine = createWorkflowEngine({
    loadState: () => state,
    saveState: (s) => { state = s; },
    services: {
      loadTasks: () => tasks,
      pendingReminders: () => [{ id: "r1", text: "Check inbox", dueAt: new Date().toISOString() }],
      loadMemory: () => ({ facts: [{ text: "Concise mode" }] }),
      docSearch: async () => ({ hits: [{ title: "Spec.md", snippet: "ok" }] }),
    },
  });

  const actions = ["tasks.list", "reminders.list", "memory.list", "summary.build"];
  const steps = Array.from({ length: count }, (_, i) => ({
    id: `s${i + 1}`,
    action: actions[i % actions.length],
    label: `Step ${i + 1}`,
  }));

  const t0 = performance.now();
  const wf = engine.createWorkflow({ name: `Bench-${count}`, steps });
  const tCreate = performance.now() - t0;

  const t1 = performance.now();
  const exec = await engine.executeWorkflow({ workflowId: wf.id, approved: false });
  const tExec = performance.now() - t1;

  const stateBytes = Buffer.byteLength(JSON.stringify(state), "utf8");
  results.push({
    steps: count,
    createMs: Number(tCreate.toFixed(2)),
    execVerifyMs: Number(tExec.toFixed(2)),
    status: exec.status,
    verified: exec.verified,
    stepCountVerified: exec.stepResults.filter((r) => r.verified).length,
    stateBytes,
    rssMB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
  });
}

console.log(JSON.stringify({
  benchmark: "phase-5c-deterministic-workflows",
  mode: "deterministic (separate from real-model inference)",
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  results,
}, null, 2));
