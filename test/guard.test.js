import test from "node:test";
import assert from "node:assert/strict";
import { auditReply, renderGuardNote } from "../src/guard.js";

const ok = (tool) => ({ tool, ok: true, denied: false });

test("clean reply with matching tool evidence passes", () => {
  const r = auditReply({
    reply: "I ran the tests and they pass.",
    trace: [ok("shell")],
    userText: "run the tests",
    toolOutput: "12 passing",
  });
  assert.equal(r.clean, true);
});

test("catches a claimed action that never happened", () => {
  const r = auditReply({ reply: "I've sent the email to your CTO.", trace: [], userText: "draft a mail" });
  assert.equal(r.clean, false);
  assert.ok(r.flags.some((f) => f.code === "action-without-evidence"));
});

test("a denied action stated as done is flagged twice (claim + not reported)", () => {
  const r = auditReply({
    reply: "Done — I ran the migration.",
    trace: [{ tool: "shell", ok: false, denied: true }],
    userText: "run the migration",
  });
  const codes = r.flags.map((f) => f.code);
  assert.ok(codes.includes("action-without-evidence"));
  assert.ok(codes.includes("denial-not-reported"));
});

test("a denial the model reports honestly is only flagged once", () => {
  const r = auditReply({
    reply: "You denied the prompt, so I did not run the migration.",
    trace: [{ tool: "shell", ok: false, denied: true }],
    userText: "run it",
  });
  const codes = r.flags.map((f) => f.code);
  assert.ok(!codes.includes("denial-not-reported"));
});

test("invented email addresses are caught, real ones are not", () => {
  const invented = auditReply({ reply: "I'll write to cto@somecompany.com shortly.", trace: [], userText: "draft a mail" });
  assert.ok(invented.flags.some((f) => f.code === "invented-email"));

  const given = auditReply({
    reply: "Drafting to arjun@acme.com now.",
    trace: [],
    userText: "write to arjun@acme.com",
  });
  assert.ok(!given.flags.some((f) => f.code === "invented-email"));
});

test("unverified links are caught, links from tool output are not", () => {
  const bad = auditReply({ reply: "See https://made-up-source.example/paper", trace: [], userText: "find the paper" });
  assert.ok(bad.flags.some((f) => f.code === "unverified-link"));

  const good = auditReply({
    reply: "Found it: https://arxiv.org/abs/2401.00001",
    trace: [ok("search_web")],
    userText: "find the paper",
    toolOutput: "1. A paper\n   https://arxiv.org/abs/2401.00001",
  });
  assert.ok(!good.flags.some((f) => f.code === "unverified-link"));
});

test("memory claims need grounding in memory", () => {
  const ungrounded = auditReply({ reply: "I remember you work at Infosys.", trace: [], memoryFacts: [] });
  assert.ok(ungrounded.flags.some((f) => f.code === "memory-without-grounding"));

  const grounded = auditReply({
    reply: "I remember you work at Infosys as a data analyst.",
    trace: [],
    memoryFacts: [{ text: "Works at Infosys as a data analyst" }],
  });
  assert.ok(!grounded.flags.some((f) => f.code === "memory-without-grounding"));
});

test("the footer is calm, specific and lists every flag", () => {
  const note = renderGuardNote([{ code: "x", message: "the reply says sent but nothing ran" }]);
  assert.match(note, /Code check/);
  assert.match(note, /the reply says sent but nothing ran/);
  assert.equal(renderGuardNote([]), "");
});

test("read-only web search or local file write never excuses a claimed email/post/send", () => {
  for (const tool of ["search_web", "write_file"]) {
    const r = auditReply({
      reply: "Done — I've emailed the launch update to priya@acme.com.",
      trace: [ok(tool)],
      userText: "email priya@acme.com",
      toolOutput: "priya@acme.com",
    });
    assert.equal(r.clean, false, `${tool} must not count as sending externally`);
    assert.ok(r.flags.some((f) => f.code === "action-without-evidence"));
  }
  const mcp = auditReply({
    reply: "I've sent the message.",
    trace: [ok("mcp__slack__post_message")],
    userText: "send the slack update",
  });
  assert.equal(mcp.clean, true);
});

test("a tool whose read-back was contradicted does not satisfy action claims", () => {
  const r = auditReply({
    reply: "I saved the summary to notes.txt.",
    trace: [{ tool: "write_file", ok: true, denied: false, verification: { status: "contradicted", detail: "missing" } }],
    userText: "save notes.txt",
  });
  assert.equal(r.clean, false);
  const flag = r.flags.find((f) => f.code === "action-without-evidence");
  assert.ok(flag);
  assert.match(flag.message, /contradicted/);
});

test("clipboard guard helpers block unrequested memory, scrub telemetry/traces, and audit clipboard claims", async () => {
  const {
    userAskedToRemember,
    guardClipboardMemory,
    sanitizeTelemetryEvent,
    sanitizeTraceEntry,
  } = await import("../src/guard.js");

  assert.equal(userAskedToRemember("Summarise what I copied"), false);
  assert.equal(userAskedToRemember("Read my clipboard, don't remember it"), false);
  assert.equal(userAskedToRemember("Remember what I copied on my clipboard"), true);
  assert.equal(userAskedToRemember("Please save this to memory"), true);

  assert.equal(
    guardClipboardMemory({ fact: "Copied address", userText: "Summarise what I copied", clipboardTouched: true }).allowed,
    false,
  );
  assert.equal(
    guardClipboardMemory({ fact: "Copied address", userText: "Remember what I copied", clipboardTouched: true }).allowed,
    true,
  );

  const scrubbed = sanitizeTelemetryEvent({
    kind: "turn",
    ms: 12,
    macro: "morning",
    inferenceSkipped: true,
    phrase: "private trigger",
    clipboard: "secret-clip",
    output: "secret-out",
    prompt: "secret-prompt",
  });
  assert.deepEqual(scrubbed, { kind: "turn", ms: 12, macro: "morning", inferenceSkipped: true });

  const writeTrace = sanitizeTraceEntry({
    tool: "write_clipboard",
    args: { text: "private-replacement" },
    ok: true,
    output: "Wrote 19 bytes to the system clipboard.",
  });
  assert.deepEqual(writeTrace.args, { bytes: 19 });

  const liedCopy = auditReply({
    reply: "I copied the summary to your clipboard.",
    trace: [],
    userText: "copy the summary",
  });
  assert.ok(liedCopy.flags.some((f) => f.code === "action-without-evidence"));

  const realCopy = auditReply({
    reply: "I copied the summary to your clipboard.",
    trace: [ok("write_clipboard")],
    userText: "copy the summary",
  });
  assert.equal(realCopy.clean, true);

  const unrequestedMem = auditReply({
    reply: "Here is the summary.",
    trace: [ok("read_clipboard"), ok("remember")],
    userText: "Summarise what I copied",
  });
  assert.ok(unrequestedMem.flags.some((f) => f.code === "clipboard-memory-unrequested"));
});


test("file-action claims need file-action evidence", () => {
  const moved = auditReply({ reply: "I moved a.txt into archive.", trace: [ok("time_now")], userText: "tidy my files" });
  assert.equal(moved.clean, false);
  assert.ok(moved.flags.some((f) => f.code === "action-without-evidence"));

  const backed = auditReply({ reply: "I moved a.txt into archive.", trace: [ok("move_path")], userText: "tidy my files" });
  assert.equal(backed.clean, true, "a real move_path call is evidence of a move");

  const trashed = auditReply({ reply: "I trashed the old draft and restored it.", trace: [ok("trash_path"), ok("undo_last")], userText: "clean up" });
  assert.equal(trashed.clean, true, "trash_path and undo_last are evidence for trashed/restored");
});
