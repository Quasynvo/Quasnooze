/**
 * numeric-confirmation.test.js — wrong digits stay visible and correctable.
 *
 * The corpus is never edited to make these pass. The contract is narrower:
 * successful numeric remind/add_task/remember calls read back exactly what was
 * stored, "wrong" opens a session-scoped edit prompt, and a correction updates
 * the original record through the same tool pipeline instead of duplicating it.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = mkdtempSync(join(tmpdir(), "quasnooze-numeric-confirmation-"));
const workspace = join(base, "workspace");
const data = join(base, "data");
process.env.PINCH_WORKSPACE = workspace;
process.env.PINCH_DATA = data;
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_AUTO_APPROVE = "false";
process.env.PINCH_FAST_PATH = "on";

const { runAgent } = await import("../src/agent.js");
const { brain } = await import("../src/brain.js");
const { loadReminders, removeReminder, loadTasks, loadMemory } = await import("../src/store.js");
const {
  NUMERIC_CONFIRMATION_TTL_MS,
  formatNumericReadback,
  numericArguments,
  prepareNumericTurn,
  recordNumericConfirmation,
} = await import("../src/numeric-confirmation.js");

const originalChat = brain.chat;
after(() => {
  brain.chat = originalChat;
  rmSync(base, { recursive: true, force: true });
});

function noModel() {
  let calls = 0;
  brain.chat = async () => {
    calls++;
    throw new Error("the model must not run");
  };
  return () => calls;
}

function remindersFor(text) {
  return loadReminders().filter((reminder) => reminder.text === text);
}

test("numeric read-backs name the exact interpreted fields and ignore non-numeric calls", () => {
  const args = { text: "call 4417", when: "in 50 minutes" };
  assert.deepEqual(numericArguments("remind", args).map(({ field }) => field), ["text", "when"]);
  const line = formatNumericReadback("remind", args);
  assert.match(line, /text="call 4417"/);
  assert.match(line, /when="in 50 minutes"/);
  assert.match(line, /say wrong to fix/);
  assert.equal(formatNumericReadback("remind", { text: "call mom", when: "tomorrow" }), null);
  assert.equal(formatNumericReadback("add_task", { title: "buy milk" }), null);
  assert.equal(formatNumericReadback("remember", { fact: "likes tea" }), null);
});

test("a fast numeric reminder reads back without inference and a non-numeric reminder is unchanged", async () => {
  const calls = noModel();
  const numeric = await runAgent({ sessionId: "numeric-fast-reminder", text: "remind me to call priya correction in 50 minutes", channel: "cli" });
  assert.equal(calls(), 0);
  assert.match(numeric.text, /Reminder set/);
  assert.match(numeric.text, /Read-back: remind/);
  assert.match(numeric.text, /when="in 50 minutes"/);
  assert.match(numeric.text, /say wrong to fix/);
  assert.equal(remindersFor("call priya correction").length, 1);

  const plain = await runAgent({ sessionId: "numeric-fast-reminder-plain", text: "remind me to call mom tomorrow", channel: "cli" });
  assert.equal(calls(), 0);
  assert.match(plain.text, /Reminder set/);
  assert.doesNotMatch(plain.text, /Read-back|say wrong/);
});

test("wrong reopens a reminder and a bare number corrects the original timer", async () => {
  const calls = noModel();
  const sessionId = "numeric-reminder-correction";
  await runAgent({ sessionId, text: "remind me to call priya edit in 50 minutes", channel: "cli" });
  const before = remindersFor("call priya edit");
  assert.equal(before.length, 1);

  const prompt = await runAgent({ sessionId, text: "wrong", channel: "cli" });
  assert.match(prompt.text, /What should the reminder time be/);
  assert.match(prompt.text, /corrected value/);
  assert.equal(remindersFor("call priya edit").length, 1, "opening edit mode does not create a second reminder");

  const corrected = await runAgent({ sessionId, text: "15", channel: "cli" });
  assert.equal(calls(), 0);
  assert.match(corrected.text, /Reminder set/);
  assert.match(corrected.text, /when="in 15 minutes"/);
  const after = remindersFor("call priya edit");
  assert.equal(after.length, 1, "correction updates the original reminder");
  assert.equal(after[0].id, before[0].id);
  const minutes = (Date.parse(after[0].at) - Date.now()) / 60_000;
  assert.ok(minutes > 14 && minutes < 16, `corrected timer is about 15 minutes away, got ${minutes}`);
});

test("a numeric task correction updates the same task instead of adding a duplicate", async () => {
  noModel();
  const sessionId = "numeric-task-correction";
  await runAgent({ sessionId, text: "add a task to call 4471", channel: "cli" });
  assert.equal(loadTasks().filter((task) => task.title === "call 4471").length, 1);
  await runAgent({ sessionId, text: "wrong", channel: "cli" });
  const corrected = await runAgent({ sessionId, text: "4417", channel: "cli" });
  assert.match(corrected.text, /Updated task: call 4417/);
  assert.match(corrected.text, /Read-back: add_task title="call 4417"/);
  assert.equal(loadTasks().filter((task) => task.title === "call 4417").length, 1);
  assert.equal(loadTasks().filter((task) => task.title === "call 4471").length, 0);
});

test("a numeric memory correction supersedes the original fact without duplicating it", async () => {
  noModel();
  const sessionId = "numeric-memory-correction";
  await runAgent({ sessionId, text: "remember that the parking bay is 12", channel: "cli" });
  assert.equal(loadMemory().facts.filter((fact) => fact.text === "the parking bay is 12").length, 1);
  await runAgent({ sessionId, text: "wrong", channel: "cli" });
  const corrected = await runAgent({ sessionId, text: "15", channel: "cli" });
  assert.match(corrected.text, /Corrected memory: the parking bay is 15/);
  assert.match(corrected.text, /Read-back: remember fact="the parking bay is 15"/);
  assert.equal(loadMemory().facts.filter((fact) => fact.text === "the parking bay is 15").length, 1);
  assert.equal(loadMemory().facts.filter((fact) => fact.text === "the parking bay is 12").length, 0);
});

test("a model-proposed numeric call also gets a deterministic read-back", async () => {
  let calls = 0;
  brain.chat = async () => {
    calls++;
    if (calls === 1) {
      return {
        content: "",
        toolCalls: [{ id: "numeric-model-call", name: "remind", arguments: { text: "call priya", when: "in 50 minutes" } }],
      };
    }
    return { content: "Done.", toolCalls: [] };
  };
  const result = await runAgent({ sessionId: "numeric-model-selected", text: "set that reminder please", channel: "cli" });
  assert.equal(calls, 2);
  assert.deepEqual(result.trace.map((entry) => entry.tool), ["remind"]);
  assert.match(result.text, /Done\./);
  assert.match(result.text, /Read-back: remind/);
  assert.match(result.text, /when="in 50 minutes"/);
  assert.match(result.text, /say wrong to fix/);
});

test("multiple numeric fields require naming the field and preserve the other argument", async () => {
  noModel();
  const sessionId = "numeric-multiple-fields";
  await runAgent({ sessionId, text: "remind me to call 4417 in 50 minutes", channel: "cli" });
  const prompt = await runAgent({ sessionId, text: "wrong", channel: "cli" });
  assert.match(prompt.text, /reminder text: value/);
  assert.match(prompt.text, /reminder time: value/);
  const ambiguous = await runAgent({ sessionId, text: "15", channel: "cli" });
  assert.match(ambiguous.text, /Name the value to change/);
  const corrected = await runAgent({ sessionId, text: "when: 15", channel: "cli" });
  assert.match(corrected.text, /Reminder set/);
  assert.match(corrected.text, /text="call 4417"/);
  assert.match(corrected.text, /when="in 15 minutes"/);
  assert.equal(remindersFor("call 4417").length, 1);
});

test("cancel leaves the original in place and clears edit mode", async () => {
  noModel();
  const sessionId = "numeric-cancel";
  await runAgent({ sessionId, text: "add a task to call 4471", channel: "cli" });
  await runAgent({ sessionId, text: "wrong", channel: "cli" });
  const cancelled = await runAgent({ sessionId, text: "cancel", channel: "cli" });
  assert.match(cancelled.text, /Correction cancelled/);
  assert.equal(loadTasks().filter((task) => task.title === "call 4471").length, 1);

  brain.chat = async () => ({ content: "ordinary answer", toolCalls: [] });
  const next = await runAgent({ sessionId, text: "wrong", channel: "cli" });
  assert.equal(next.text, "ordinary answer", "a cancelled confirmation no longer captures the word wrong");
});

test("a failed correction never falls through to the model or creates a duplicate", async () => {
  const calls = noModel();
  const sessionId = "numeric-failed-correction";
  await runAgent({ sessionId, text: "remind me to call correction failure in 50 minutes", channel: "cli" });
  const original = remindersFor("call correction failure")[0];
  removeReminder(original.id);
  await runAgent({ sessionId, text: "wrong", channel: "cli" });
  const failed = await runAgent({ sessionId, text: "15", channel: "cli" });
  assert.equal(calls(), 0);
  assert.match(failed.text, /Could not apply the correction/);
  assert.match(failed.text, /no duplicate was created/);
  assert.equal(remindersFor("call correction failure").length, 0);
});

test("correction state is session-scoped and expires without capturing later turns", async () => {
  noModel();
  recordNumericConfirmation({
    sessionId: "numeric-expiry",
    tool: "add_task",
    args: { title: "call 4417" },
    result: { ok: true, recordId: "t_fixture" },
    now: Date.now(),
  });
  const expired = prepareNumericTurn({
    sessionId: "numeric-expiry",
    text: "wrong",
    now: Date.now() + NUMERIC_CONFIRMATION_TTL_MS + 1,
  });
  assert.deepEqual(expired, {});

  recordNumericConfirmation({
    sessionId: "numeric-session-a",
    tool: "add_task",
    args: { title: "call 4417" },
    result: { ok: true, recordId: "t_fixture_a" },
  });
  assert.deepEqual(prepareNumericTurn({ sessionId: "numeric-session-b", text: "wrong" }), {});
  assert.match(prepareNumericTurn({ sessionId: "numeric-session-a", text: "wrong" }).reply, /What should the task title be/);
});
