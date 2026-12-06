import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "quasnooze-screen-grounding-"));
process.env.PINCH_WORKSPACE = root;
process.env.PINCH_DATA = join(root, "data");
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_AUTO_APPROVE = "true"; // click_on_screen must still ask every time.
after(async () => { await rm(root, { recursive: true, force: true }); });

const { desktop } = await import("../src/desktop.js");
const {
  TOOL_MAP,
  DANGEROUS,
  describeBuiltinTools,
  rankScreenCandidates,
  resolveScreenCandidate,
  SCREEN_CANDIDATE_MAX,
} = await import("../src/tools.js");
const { classifyToolAction, ACT } = await import("../src/risk.js");
const { buildActionPreview } = await import("../src/action-preview.js");
const { runAgent, answerApproval } = await import("../src/agent.js");
const { brain } = await import("../src/brain.js");
const { auditReply, sanitizeTraceEntry } = await import("../src/guard.js");
const { summarizeTurnReferents } = await import("../src/agent/referents.js");
const { buildReferentMessage } = await import("../src/prompt.js");
const { recordReferents, loadReferents, clearReferents } = await import("../src/store.js");
const { summarizeToolArgs } = await import("../src/harness/events.js");

const findTool = TOOL_MAP.get("find_on_screen");
const clickTool = TOOL_MAP.get("click_on_screen");

function tree() {
  return {
    windows: [
      { handle: "1001", title: "Quarterly report - Browser", process: "msedge.exe", foreground: true },
      { handle: "1002", title: "Archive - Browser", process: "msedge.exe", foreground: false },
    ],
    elements: [
      element("1,10", "Export", "Button", "1001", { x: 100, y: 200, width: 80, height: 24 }),
      element("1,11", "Export all", "Button", "1001", { x: 190, y: 200, width: 90, height: 24 }),
      element("1,12", "Re-export report", "Hyperlink", "1001", { x: 100, y: 230, width: 120, height: 24 }),
      element("2,10", "Export", "Button", "1002", { x: 20, y: 30, width: 80, height: 24 }),
      element("2,11", "Delete", "Button", "1002", { x: 20, y: 60, width: 80, height: 24 }),
      element("1,13", "Export password", "Edit", "1001", { x: 100, y: 260, width: 80, height: 24 }, { password: true }),
      element("1,14", "Export disabled", "Button", "1001", { x: 100, y: 290, width: 80, height: 24 }, { enabled: false }),
      element("1,15", "Export offscreen", "Button", "1001", { x: 100, y: 320, width: 80, height: 24 }, { offscreen: true }),
      element("1,16", "Export label", "Text", "1001", { x: 100, y: 350, width: 80, height: 24 }, { clickable: false }),
    ],
    count: 9,
    windows_scanned: 2,
    truncated: false,
  };
}

function element(runtimeId, name, controlType, windowHandle, rect, extra = {}) {
  return {
    runtime_id: runtimeId,
    name,
    control_type: controlType,
    window_handle: windowHandle,
    rect,
    enabled: true,
    offscreen: false,
    password: false,
    clickable: true,
    ...extra,
  };
}

function ocrTree() {
  const base = tree();
  return {
    windows: [base.windows[0]],
    elements: [element("ocr", "Export", "OCR text", "1001", { x: 100, y: 200, width: 80, height: 24 }, { source: "ocr" })],
    count: 1,
    windows_scanned: 1,
    truncated: false,
    source: "ocr",
    capture: "memory-only",
    pixels_uploaded: false,
  };
}

function emptyScreen() {
  return { windows: [], elements: [], count: 0, windows_scanned: 0, truncated: false };
}

function fakeBridge(handler) {
  const calls = [];
  return {
    calls,
    send() {},
    action: async () => { throw new Error("native action channel is not used for screen grounding"); },
    os: async (payload, options) => {
      calls.push(payload);
      return handler(payload, options);
    },
  };
}

async function withScreen(handler, fn) {
  const bridge = fakeBridge(handler);
  desktop.attach(bridge);
  try { return await fn(bridge); } finally { desktop.detach(); }
}

async function exportCandidate() {
  return withScreen(() => tree(), async () => {
    const screen = await desktop.describeScreen();
    return rankScreenCandidates("Export", screen.elements)[0];
  });
}

test("find_on_screen ranks local accessibility candidates with window and rectangle, never bare coordinates", async () => {
  await withScreen(() => tree(), async (bridge) => {
    const result = await findTool.run({ text: "export" });
    assert.equal(result.ok, true);
    assert.equal(result.candidates.length, 4);
    assert.equal(result.candidates[0].text, "Export");
    assert.equal(result.candidates[0].window.handle, "1001", "foreground exact match ranks first");
    assert.deepEqual(result.candidates[0].rectangle, { x: 100, y: 200, width: 80, height: 24 });
    assert.equal(result.candidates[1].text, "Export");
    assert.equal(result.candidates[1].window.handle, "1002", "exact text outranks a foreground prefix");
    assert.equal(result.candidates[2].text, "Export all");
    assert.equal(result.candidates[3].text, "Re-export report");
    for (const candidate of result.candidates) {
      assert.match(candidate.element_id, /^el_[a-f0-9]{24}$/);
      assert.ok(candidate.window.handle && candidate.window.title);
      assert.ok(candidate.rectangle.width > 0 && candidate.rectangle.height > 0);
      assert.equal("runtime_id" in candidate, false);
      assert.equal("score" in candidate, false);
    }
    assert.match(result.output, /Quarterly report - Browser/);
    assert.match(result.output, /rectangle \(x=100, y=200, width=80, height=24\)/);
    assert.match(result.output, /Nothing was clicked/);
    assert.match(result.output, /No screenshot, OCR or vision provider was used/);
    assert.match(result.traceSummary, /candidate text omitted from trace/);
    assert.ok(!result.traceSummary.includes("Quarterly report"));
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen"]);
  });
});

test("screen search is bounded, rejects unsafe queries and never uploads pixels", async () => {
  await withScreen(() => ({ ...tree(), truncated: true }), async (bridge) => {
    for (const bad of ["", " ", "x".repeat(121), "bad\nquery", "bad\u202equery"]) {
      const result = await findTool.run({ text: bad });
      assert.equal(result.ok, false);
      assert.match(result.output, /Nothing was read or clicked/);
    }
    assert.equal(bridge.calls.length, 0);
    const none = await findTool.run({ text: "Save" });
    assert.equal(none.ok, true);
    assert.deepEqual(none.candidates, []);
    assert.match(none.output, /Local OCR found no matching text either/);
    assert.match(none.output, /No screenshot was uploaded/);
    assert.match(none.output, /reached its bound/);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("screen grounding must not make network requests"); };
    try {
      await findTool.run({ text: "Export" });
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen", "describe_screen"]);
  });
});

test("local OCR is a fallback only after no accessibility match and returns no pixels", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("OCR fallback must not make network requests"); };
  try {
    await withScreen((payload) => payload.kind === "describe_screen" ? emptyScreen() : ocrTree(), async (bridge) => {
      const result = await findTool.run({ text: "Export" });
      assert.equal(result.ok, true);
      assert.equal(result.source, "ocr");
      assert.equal(result.candidates.length, 1);
      assert.equal(result.candidates[0].control_type, "OCR text");
      assert.equal(result.candidates[0].window.handle, "1001");
      assert.deepEqual(result.candidates[0].rectangle, { x: 100, y: 200, width: 80, height: 24 });
      assert.equal("source" in result.candidates[0], false, "public candidate shape stays bounded");
      assert.match(result.output, /Local OCR fallback candidates/);
      assert.match(result.output, /capture stayed in native memory and was not uploaded/);
      assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen"]);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OCR click preparation re-reads local text and execution uses only the native center", async () => {
  let candidate;
  await withScreen((payload) => payload.kind === "describe_screen" ? emptyScreen() : ocrTree(), async () => {
    candidate = (await findTool.run({ text: "Export" })).candidates[0];
  });
  await withScreen((payload) => {
    if (payload.kind === "describe_screen") return emptyScreen();
    if (payload.kind === "ocr_screen") return ocrTree();
    assert.equal(payload.kind, "click_ocr_element");
    assert.equal(payload.handle, "1001");
    assert.equal(payload.approvedTitle, "Quarterly report - Browser");
    assert.equal(payload.approvedName, "Export");
    assert.equal(payload.approvedControlType, "OCR text");
    assert.equal(payload.approvedX, 100);
    assert.equal(payload.approvedY, 200);
    assert.equal("approvedRuntimeId" in payload, false);
    return { clicked: true, verification: "unverified" };
  }, async (bridge) => {
    const preparation = await clickTool.prepare({ text: "Export", element_id: candidate.element_id });
    assert.equal(preparation.target.source, "ocr");
    const result = await clickTool.run({
      text: "Export",
      element_id: candidate.element_id,
      handle: "attacker",
      rectangle: { x: 1, y: 2, width: 3, height: 4 },
    }, { actionPreparation: preparation });
    assert.equal(result.ok, true);
    assert.match(result.output, /Sent one approved click/);
    assert.match(result.traceSummary, /target text omitted/);
    assert.ok(!result.traceSummary.includes("Quarterly report"));
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen", "click_ocr_element"]);
    const replay = await clickTool.run({ text: "Export", element_id: candidate.element_id }, { actionPreparation: preparation });
    assert.equal(replay.ok, false);
    assert.equal(bridge.calls.length, 3);
  });
});

test("stale OCR text or rectangle and unavailable OCR never request a click", async () => {
  let candidate;
  await withScreen((payload) => payload.kind === "describe_screen" ? emptyScreen() : ocrTree(), async () => {
    candidate = (await findTool.run({ text: "Export" })).candidates[0];
  });
  const moved = ocrTree();
  moved.elements[0].rect.x = 140;
  await withScreen((payload) => payload.kind === "describe_screen" ? emptyScreen() : moved, async (bridge) => {
    await assert.rejects(clickTool.prepare({ text: "Export", element_id: candidate.element_id }), err => err.code === "STALE_TARGET" && /nothing was clicked/i.test(err.message));
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen"]);
  });

  await withScreen((payload) => {
    if (payload.kind === "describe_screen") return emptyScreen();
    throw Object.assign(new Error("No local OCR language."), { code: "OCR_UNAVAILABLE" });
  }, async (bridge) => {
    const result = await findTool.run({ text: "Export" });
    assert.equal(result.ok, true);
    assert.equal(result.source, "none");
    assert.deepEqual(result.candidates, []);
    assert.match(result.output, /OCR fallback unavailable \(OCR_UNAVAILABLE\)/);
    await assert.rejects(clickTool.prepare({ text: "Export", element_id: candidate.element_id }), err => err.code === "STALE_TARGET");
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen", "describe_screen", "ocr_screen"]);
  });
});

test("screen search caps returned candidates at ten", () => {
  const windows = [{ handle: "1", title: "Fixture", process: "fixture.exe", foreground: true }];
  const elements = Array.from({ length: 20 }, (_, i) => ({
    runtime_id: `9,${i}`,
    name: `Export ${i}`,
    control_type: "Button",
    rectangle: { x: i * 10, y: 0, width: 50, height: 20 },
    window: windows[0],
    enabled: true,
    offscreen: false,
    password: false,
    clickable: true,
  }));
  const ranked = rankScreenCandidates("Export", elements);
  assert.equal(ranked.length, SCREEN_CANDIDATE_MAX);
  assert.equal(new Set(ranked.map((c) => c.element_id)).size, SCREEN_CANDIDATE_MAX);
});

test("a missing companion is a typed UNREACHABLE failure, not an empty or successful search", async () => {
  desktop.detach();
  const result = await findTool.run({ text: "Export" });
  assert.equal(result.ok, false);
  assert.match(result.output, /UNREACHABLE/);
  assert.match(result.output, /npm run desktop/);
});

test("click preparation resolves only a current opaque candidate and ignores model-supplied coordinates", async () => {
  const candidate = await exportCandidate();
  await withScreen(() => tree(), async (bridge) => {
    const preparation = await clickTool.prepare({
      text: "Export",
      element_id: candidate.element_id,
      handle: "attacker",
      rectangle: { x: 1, y: 2, width: 3, height: 4 },
      window: { handle: "attacker", title: "attacker" },
    });
    assert.equal(preparation.target.element_id, candidate.element_id);
    assert.equal(preparation.target.runtime_id, "1,10");
    assert.equal(preparation.target.window.handle, "1001");
    assert.deepEqual(preparation.target.rectangle, candidate.rectangle);
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen"]);

    const result = await clickTool.run({
      text: "Export",
      element_id: candidate.element_id,
      handle: "attacker",
      approvedX: 1,
      approvedY: 2,
    }, { actionPreparation: preparation });
    assert.equal(result.ok, true);
    assert.match(result.output, /Sent one approved click/);
    assert.match(result.output, /resulting state is unverified/);
    const call = bridge.calls.find((item) => item.kind === "click_element");
    assert.equal(call.handle, "1001");
    assert.equal(call.approvedTitle, "Quarterly report - Browser");
    assert.equal(call.approvedRuntimeId, "1,10");
    assert.equal(call.approvedName, "Export");
    assert.equal(call.approvedX, 100);
    assert.equal(call.approvedY, 200);
    assert.equal(call.approvedWidth, 80);
    assert.equal(call.approvedHeight, 24);

    const before = bridge.calls.length;
    const replay = await clickTool.run({ text: "Export", element_id: candidate.element_id }, { actionPreparation: preparation });
    assert.equal(replay.ok, false);
    assert.match(replay.output, /unused native dry-run snapshot/);
    assert.equal(bridge.calls.length, before, "an approved preparation cannot be replayed");
  });
});

test("click without preparation or with a stale candidate sends nothing", async () => {
  const candidate = await exportCandidate();
  await withScreen(() => tree(), async (bridge) => {
    const missing = await clickTool.run({ text: "Export", element_id: candidate.element_id });
    assert.equal(missing.ok, false);
    assert.match(missing.output, /Nothing was clicked/);
    assert.equal(bridge.calls.length, 0);
  });

  const changed = tree();
  changed.windows[0].title = "A different document - Browser";
  await withScreen(() => changed, async (bridge) => {
    await assert.rejects(
      clickTool.prepare({ text: "Export", element_id: candidate.element_id }),
      (err) => err.code === "STALE_TARGET" && /nothing was clicked/i.test(err.message),
    );
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen"]);
  });

  const movedWindow = tree();
  movedWindow.elements[0].window_handle = "1002";
  await withScreen(() => movedWindow, async (bridge) => {
    await assert.rejects(
      clickTool.prepare({ text: "Export", element_id: candidate.element_id }),
      (err) => err.code === "STALE_TARGET" && /nothing was clicked/i.test(err.message),
      "the same text and rectangle in a different owning window is not the approved candidate",
    );
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen"]);
  });

  await withScreen(() => tree(), async (bridge) => {
    await assert.rejects(clickTool.prepare({ text: "Export", element_id: "el_000000000000000000000000" }), err => err.code === "STALE_TARGET");
    assert.deepEqual(bridge.calls.map((call) => call.kind), ["describe_screen", "ocr_screen"]);
  });
});

test("click previews name the element, owning window and rectangle and require fresh approval under auto-approve", async () => {
  const candidate = await exportCandidate();
  await withScreen(() => tree(), async () => {
    const preparation = await clickTool.prepare({ text: "Export", element_id: candidate.element_id });
    const preview = buildActionPreview("click_on_screen", { text: "Export", element_id: candidate.element_id }, { preparation });
    assert.equal(preview.status, "supported");
    assert.match(preview.target, /Export/);
    assert.match(preview.target, /Quarterly report - Browser/);
    assert.match(preview.target, /msedge\.exe/);
    assert.match(preview.effectSummary, /x=100, y=200, width=80, height=24/);
    assert.match(preview.effectSummary, /No model coordinates are accepted/);
    assert.match(preview.effectSummary, /locally revalidated native center/);
    assert.match(preview.riskRationale, /fresh approval/);
  });

  assert.equal(DANGEROUS.has("click_on_screen"), true);
  assert.equal(DANGEROUS.has("find_on_screen"), false);
  assert.deepEqual(classifyToolAction("click_on_screen"), {
    tier: ACT,
    why: "a screen click can activate an irreversible application action and always needs fresh approval",
    freshApproval: true,
  });
  const described = describeBuiltinTools({ autoApprove: true }).find((tool) => tool.name === "click_on_screen");
  assert.equal(described.approvalPolicy, "fresh-approval-required");
  assert.equal(described.effectiveInteractivePolicy, "fresh-approval-required");
  assert.equal(described.unattendedPolicy, "refused");
});

test("native stale-window refusals say nothing was clicked; an ambiguous invoke failure says outcome unknown", async () => {
  const candidate = await exportCandidate();
  for (const [code, expected] of [
    ["WINDOW_CHANGED", /Nothing was clicked/],
    ["TARGET_CHANGED", /Nothing was clicked/],
    ["NOT_FOREGROUND", /Nothing was clicked/],
    ["UNSUPPORTED_CONTROL", /Nothing was clicked/],
    ["INVOKE_FAILED", /outcome unknown/],
    ["UNREACHABLE", /outcome unknown/],
  ]) {
    await withScreen((payload) => {
      if (payload.kind === "describe_screen") return tree();
      throw Object.assign(new Error(`${code} fixture`), { code });
    }, async () => {
      const preparation = await clickTool.prepare({ text: "Export", element_id: candidate.element_id });
      const result = await clickTool.run({ text: "Export", element_id: candidate.element_id }, { actionPreparation: preparation });
      assert.equal(result.ok, false);
      assert.match(result.output, expected);
      assert.match(result.output, new RegExp(code));
    });
  }
});

test("agent denial and unattended mode never click, and every allowed click gets its own fresh approval", async () => {
  const candidate = await exportCandidate();
  const originalChat = brain.chat;
  try {
    for (const mode of ["deny", "unattended", "allow-twice"]) {
      let round = 0;
      let approvals = 0;
      let clicks = 0;
      const calls = mode === "allow-twice" ? 2 : 1;
      desktop.attach(fakeBridge((payload) => {
        if (payload.kind === "describe_screen") return tree();
        if (payload.kind === "click_element") {
          clicks++;
          return { clicked: true, verification: "unverified" };
        }
        throw new Error(`unexpected ${payload.kind}`);
      }));
      brain.chat = async () => round++ === 0
        ? {
            content: "",
            toolCalls: Array.from({ length: calls }, (_, i) => ({
              id: `click-${mode}-${i}`,
              name: "click_on_screen",
              arguments: { text: "Export", element_id: candidate.element_id },
            })),
          }
        : { content: "Done.", toolCalls: [] };
      try {
        const result = await runAgent({
          sessionId: `screen-${mode}`,
          channel: "web",
          text: "click Export",
          autonomy: mode === "unattended" ? "unattended" : "interactive",
          onEvent(event) {
            if (event.type !== "approval") return;
            approvals++;
            assert.match(event.description, /Export/);
            assert.match(event.description, /Quarterly report - Browser/);
            assert.match(event.description, /rectangle \(x=100, y=200, width=80, height=24\)/);
            assert.equal(event.preview.tool, "click_on_screen");
            answerApproval(event.id, mode !== "deny");
          },
        });
        if (mode === "deny") {
          assert.equal(approvals, 1);
          assert.equal(clicks, 0);
          assert.equal(result.trace[0].denied, true);
        } else if (mode === "unattended") {
          assert.equal(approvals, 0);
          assert.equal(clicks, 0);
          assert.equal(result.trace[0].denied, true);
          assert.equal(result.trace[0].reason, "unattended");
        } else {
          assert.equal(approvals, 2, "auto-approve must not collapse two clicks into one approval");
          assert.equal(clicks, 2);
          assert.equal(result.trace.every((step) => step.ok), true);
          assert.equal(result.trace.every((step) => step.verification?.status === "unverified"), true);
        }
      } finally {
        desktop.detach();
      }
    }
  } finally {
    brain.chat = originalChat;
  }
});

test("an approval that times out sends no screen click", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const candidate = await exportCandidate();
  const originalChat = brain.chat;
  let round = 0;
  let clicks = 0;
  try {
    desktop.attach(fakeBridge((payload) => {
      if (payload.kind === "describe_screen") return tree();
      if (payload.kind === "click_element") { clicks++; return { clicked: true }; }
      throw new Error(`unexpected ${payload.kind}`);
    }));
    brain.chat = async () => round++ === 0
      ? { content: "", toolCalls: [{ id: "click-timeout", name: "click_on_screen", arguments: { text: "Export", element_id: candidate.element_id } }] }
      : { content: "Done.", toolCalls: [] };
    const result = await runAgent({
      sessionId: "screen-timeout",
      channel: "web",
      text: "click Export",
      onEvent(event) {
        if (event.type === "approval") t.mock.timers.tick(10 * 60 * 1000 + 1);
      },
    });
    assert.equal(clicks, 0);
    assert.equal(result.trace[0].denied, true);
  } finally {
    brain.chat = originalChat;
    desktop.detach();
  }
});

test("screen search referents are list-only and screen clicks are never replayable", async () => {
  const candidate = await exportCandidate();
  const searched = summarizeTurnReferents({
    executed: [{ name: "find_on_screen", args: { text: "Export" }, result: { ok: true, candidates: [candidate] } }],
  });
  assert.equal(searched.lastAction, undefined);
  assert.equal(searched.lastList.family, "screen");
  assert.equal(searched.lastList.items[0].target, candidate.element_id);
  assert.equal(searched.lastList.items[0].text, "Export");
  assert.equal(searched.targets, undefined, "a search result is not an action target");

  const clicked = summarizeTurnReferents({
    executed: [{
      name: "click_on_screen",
      args: { text: "private-label", element_id: candidate.element_id },
      result: { ok: true, output: "clicked private-label in private-window" },
    }],
  });
  assert.equal(clicked.lastAction, undefined, "do it again must not replay a screen click");
  assert.equal(clicked.targets.screen.target, "screen element");
  assert.ok(!JSON.stringify(clicked).includes("private-label"));
  assert.ok(!JSON.stringify(clicked).includes("private-window"));

  const sessionId = "screen-referents";
  clearReferents(sessionId);
  try {
    recordReferents(sessionId, searched);
    const stored = loadReferents(sessionId);
    assert.equal(stored.lastList.items[0].text, "Export");
    const message = buildReferentMessage(stored);
    assert.match(message.content, /screen-element/);
    assert.match(message.content, /el_[a-f0-9]{24}/);

    const originalChat = brain.chat;
    try {
      const selected = await brain.chat([
        { role: "system", content: "fixture" },
        message,
        { role: "user", content: "click the second element" },
      ], { tools: [{}] });
      // There is only one item, so ask rather than guessing a different target.
      assert.deepEqual(selected.toolCalls, []);
      assert.match(selected.content, /only had 1 item/);

      const first = await brain.chat([
        message,
        { role: "user", content: "click the first candidate" },
      ], { tools: [{}] });
      assert.equal(first.toolCalls[0].name, "click_on_screen");
      assert.deepEqual(first.toolCalls[0].arguments, { text: "Export", element_id: candidate.element_id });

      const wrongVerb = await brain.chat([
        message,
        { role: "user", content: "read the first candidate" },
      ], { tools: [{}] });
      assert.deepEqual(wrongVerb.toolCalls, []);
      assert.match(wrongVerb.content, /will not read them as files/);
    } finally {
      brain.chat = originalChat;
    }
  } finally {
    clearReferents(sessionId);
  }
});

test("harness action summaries retain no screen query, label or window title", () => {
  const searched = summarizeToolArgs("find_on_screen", { text: "private-label" });
  assert.equal(searched.target, "screen elements");
  assert.ok(!JSON.stringify(searched).includes("private-label"));
  const clicked = summarizeToolArgs("click_on_screen", { text: "private-label", element_id: "el_abc" });
  assert.equal(clicked.target, "screen element");
  assert.ok(!JSON.stringify(clicked).includes("private-label"));
});

test("screen labels are omitted from persisted traces and unsupported click claims are flagged", () => {
  const searched = sanitizeTraceEntry({ tool: "find_on_screen", args: { text: "private-label" }, output: 'private-label "secret document"' });
  assert.ok(!JSON.stringify(searched).includes("private-label"));
  assert.ok(!JSON.stringify(searched).includes("secret document"));
  const clicked = sanitizeTraceEntry({ tool: "click_on_screen", args: { text: "private-label", element_id: "el_abc" }, output: 'clicked private-label in "secret document"' });
  assert.ok(!JSON.stringify(clicked).includes("private-label"));
  assert.ok(!JSON.stringify(clicked).includes("secret document"));
  assert.equal(auditReply({ reply: "I clicked Export.", trace: [] }).clean, false);
  assert.equal(auditReply({ reply: "I clicked Export.", trace: [{ tool: "click_on_screen", ok: true }] }).clean, true);
});

test("native screen grounding uses bounded UI Automation, revalidates the owning window and never captures pixels", () => {
  const source = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  const screen = source.slice(source.indexOf("public static partial class QuasnoozeScreen"), source.indexOf("public static class QuasnoozeCompanion"));
  for (const needle of [
    "AutomationElement", "TreeWalker.ControlViewWalker", "BoundingRectangle", "GetRuntimeId",
    "InvokePattern", "TogglePattern", "SelectionItemPattern", "GetForegroundWindow",
    "Double.IsNaN(rect.X)", "controlType = \"Control\"",
    "MaxWindows = 24", "MaxElements = 256", "MaxPerWindow = 96", "MaxVisitedPerWindow = 400",
    "TraversalBudget", "IsOwnWindow", "IsPasswordProperty", "IsOffscreenProperty",
    "WINDOW_CHANGED", "STALE_TARGET", "UNSUPPORTED_CONTROL", "INVOKE_FAILED",
  ]) assert.ok(screen.includes(needle), `missing native screen safeguard: ${needle}`);
  assert.doesNotMatch(screen, /CopyFromScreen|HttpClient|WebClient|base64|Cursor\.Position|mouse_event/);
  assert.ok(source.includes('case "describe_screen"'));
  assert.ok(source.includes('case "click_element"'));
  assert.ok(source.indexOf("RequireElement(node") < source.indexOf("((InvokePattern)rawPattern).Invoke()"));
  const powershell = readFileSync(new URL("../desktop/windows.ps1", import.meta.url), "utf8");
  assert.match(powershell, /Add-Type -AssemblyName[^\n]*WindowsBase/);
  assert.match(powershell, /Where-Object \{ \$_\.Name -match/);
  assert.ok(powershell.includes("'^\\d+\\.\\d+\\.\\d+\\.\\d+$'"));
  assert.match(powershell, /\[System\.Windows\.Rect\]\.Assembly\.Location/);
});

test("native OCR fallback is local, bounded, revalidated and separate from the UI Automation path", () => {
  const source = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  const ocr = readFileSync(new URL("../desktop/ScreenOcr.cs", import.meta.url), "utf8");
  const powershell = readFileSync(new URL("../desktop/windows.ps1", import.meta.url), "utf8");
  for (const needle of [
    "OcrEngine.TryCreateFromUserProfileLanguages", "CopyFromScreen(new Point(left, top), Point.Empty, bitmap.Size)", "InMemoryRandomAccessStream",
    "OcrLineBounds", "word.BoundingRect",
    "MaxOcrCandidates = 240", "MaxOcrWords = 4000", "MaxOcrDimension = 4096", "MaxOcrPixels = 8000000",
    "SensitiveOcrText", "MaskedOcrText", "pixels_uploaded", "memory-only",
    "GetForegroundWindow", "RequireWindow", "SameRect", "matches.Count != 1",
    "WindowFromPoint", "GetAncestor", "Another window now covers", "withhold its value",
    "SendInput", "verification", "unverified",
  ]) assert.ok(ocr.includes(needle), `missing native OCR safeguard: ${needle}`);
  assert.doesNotMatch(ocr, /HttpClient|WebClient|base64|File\.WriteAllBytes|File\.Save/);
  assert.ok(ocr.includes('new Regex("\\\\b(?:password'), "regex word boundaries must be escaped for C#");
  assert.ok(source.includes("WindowFromPoint(POINT point)") && source.includes("GetAncestor(IntPtr hwnd"));
  assert.ok(ocr.indexOf("matches.Count != 1") < ocr.indexOf("ClickOcrPixel(clickX, clickY"));
  assert.ok(source.includes('case "ocr_screen"'));
  assert.ok(source.includes('case "click_ocr_element"'));
  assert.match(powershell, /ScreenOcr\.cs/);
  assert.match(powershell, /Windows\.winmd/);
  assert.match(powershell, /System\.Runtime\.WindowsRuntime/);
  assert.match(powershell, /System\.Diagnostics\.ProcessStartInfo/);
  assert.doesNotMatch(powershell, /-CompilerOptions/);
  assert.match(powershell, /Join-Path \$unionRoot 'Facade\\Windows\.winmd'/);
  assert.match(powershell, /Join-Path \$framework \$facadeName/);
  assert.match(powershell, /Windows\.Foundation\.FoundationContract/);
  assert.match(powershell, /Windows\.Foundation\.UniversalApiContract/);
});

test("opaque candidate resolution never accepts a forged id or a different query", async () => {
  const candidate = await exportCandidate();
  assert.equal(resolveScreenCandidate("Export", [], candidate.element_id), null);
  assert.equal(resolveScreenCandidate("Delete", tree().elements, candidate.element_id), null);
  assert.equal(resolveScreenCandidate("Export", tree().elements, "el_000000000000000000000000"), null);
});
