/** Correction remains available when the built-in deterministic router is off. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = mkdtempSync(join(tmpdir(), "quasnooze-numeric-no-fast-"));
process.env.PINCH_WORKSPACE = join(base, "workspace");
process.env.PINCH_DATA = join(base, "data");
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_AUTO_APPROVE = "false";
process.env.PINCH_FAST_PATH = "off";

const { runAgent } = await import("../src/agent.js");
const { brain } = await import("../src/brain.js");
const { loadTasks } = await import("../src/store.js");
const originalChat = brain.chat;
after(() => {
  brain.chat = originalChat;
  rmSync(base, { recursive: true, force: true });
});

test("a model-selected numeric task can be corrected with the fast path disabled", async () => {
  let modelCalls = 0;
  brain.chat = async () => {
    modelCalls++;
    if (modelCalls === 1) {
      return { content: "", toolCalls: [{ id: "no-fast-task", name: "add_task", arguments: { title: "call 4471" } }] };
    }
    return { content: "Done.", toolCalls: [] };
  };
  const sessionId = "numeric-no-fast-path";
  const initial = await runAgent({ sessionId, text: "make that task", channel: "cli" });
  assert.equal(modelCalls, 2);
  assert.match(initial.text, /Read-back: add_task title="call 4471"/);
  const prompt = await runAgent({ sessionId, text: "wrong", channel: "cli" });
  assert.match(prompt.text, /What should the task title be/);
  const corrected = await runAgent({ sessionId, text: "4417", channel: "cli" });
  assert.equal(modelCalls, 2, "wrong and the correction are deterministic");
  assert.match(corrected.text, /Updated task: call 4417/);
  assert.equal(loadTasks().filter((task) => task.title === "call 4417").length, 1);
  assert.equal(loadTasks().filter((task) => task.title === "call 4471").length, 0);
});
