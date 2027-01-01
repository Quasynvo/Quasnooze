/**
 * local-clock-context.test.js — every answering path carries the host clock.
 *
 * Reported from the Windows companion: "what is today's date?" answered
 * "July 28, 2023". The Auto local-Q&A engine (src/local-answers.js) sent
 * its draft models a bare "Answer only." system prompt with no local
 * context at all, so a 1.5B model fell back to its training prior. The
 * social/greeting prompt had no clock line either, and the date stamps the
 * other prompts did carry were numeric en-GB mush small models misread.
 *
 * These tests pin the fix: one spelled-out clock line
 * (src/clock-line.js) in the social, talk and agent prompts and in every
 * local-answers ask (drafts, single and synthesis alike).
 */
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PINCH_WORKSPACE = mkdtempSync(join(tmpdir(), "qn-clock-ws-"));
process.env.PINCH_DATA = mkdtempSync(join(tmpdir(), "qn-clock-data-"));
process.env.LLM_PROVIDER = "mock";

let localDateTimeLine, buildConversationPrompt, buildTalkPrompt, buildSystemPrompt, answer, config;
before(async () => {
  ({ localDateTimeLine } = await import("../src/clock-line.js"));
  ({ buildConversationPrompt, buildTalkPrompt, buildSystemPrompt } = await import("../src/prompt.js"));
  ({ answer } = await import("../src/local-answers.js"));
  ({ config } = await import("../src/config.js"));
});

const CLOCK_RE = /Today is (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4}, and the current time is \d{1,2}:\d{2} [AP]M \(.+\)\./;

test("the clock line spells the date out, in the owner's timezone", () => {
  assert.equal(
    localDateTimeLine(new Date("2027-01-01T07:35:00Z"), "Asia/Kolkata"),
    "Today is Friday, 1 January 2027, and the current time is 1:05 PM (Asia/Kolkata).",
  );
  assert.equal(
    localDateTimeLine(new Date("2027-01-01T07:35:00Z"), "UTC"),
    "Today is Friday, 1 January 2027, and the current time is 7:35 AM (UTC).",
  );
});

test("social, talk and agent prompts all carry today's spelled-out date", () => {
  const year = String(new Date().getUTCFullYear());
  for (const [name, prompt] of [
    ["conversation", buildConversationPrompt({})],
    ["talk", buildTalkPrompt({ userText: "what is today's date?" })],
    ["agent", buildSystemPrompt({})],
  ]) {
    assert.match(prompt, CLOCK_RE, `${name} prompt should carry the clock line`);
    assert.ok(prompt.includes(year), `${name} prompt should name the current year`);
    assert.ok(prompt.includes(`(${config.timezone})`), `${name} prompt should name the timezone`);
  }
});

test("the local Q&A engine puts the host clock in every model's system prompt", async () => {
  const chatBodies = [];
  const fake = async (path, body) => {
    if (path === "tags") return { models: [{ name: "m1", size: 10 }] };
    if (path === "show") return { model_info: { arch: "fake" }, capabilities: ["completion"] };
    if (path === "chat") {
      chatBodies.push(body);
      return { done: true, done_reason: "stop", message: { content: "Today is Friday, 1 January 2027." } };
    }
    throw new Error(`unexpected path ${path}`);
  };
  const signal = new AbortController().signal;
  const out = await answer("what is today's date?", "Auto", signal, fake);
  assert.match(out, /Friday, 1 January 2027/);
  assert.ok(chatBodies.length >= 2, "expected draft and synthesis asks");
  for (const body of chatBodies) {
    const system = body.messages.find((m) => m.role === "system")?.content || "";
    assert.match(system, CLOCK_RE, `ask for ${body.model} should carry the clock line`);
    assert.ok(system.includes(`(${config.timezone})`));
  }
});
