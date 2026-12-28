import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_DICTATION_CHARS,
  buildOsActionPreview,
  executeVerifiedOsAction,
} from "../src/os-vocabulary.js";

test("#209: shutdown/restart refused, secret shapes refused, shell transport refused & dictation bounded", async () => {
  assert.equal(buildOsActionPreview({ type: "system_shutdown" }).reason, "OUT_OF_SCOPE_REFUSED");
  assert.equal(buildOsActionPreview({ type: "system_restart" }).reason, "OUT_OF_SCOPE_REFUSED");

  assert.equal(buildOsActionPreview({ type: "dictate_text", text: "x".repeat(MAX_DICTATION_CHARS + 1) }).reason, "DICTATION_TOO_LONG");
  assert.equal(buildOsActionPreview({ type: "dictate_text", text: "my token is ghp_1234567890abcdef" }).reason, "SECRET_SHAPE_REFUSED");
  assert.equal(buildOsActionPreview({ type: "clipboard_write", text: "password=supersecretvalue" }).reason, "SECRET_SHAPE_REFUSED");

  const shellRefused = await executeVerifiedOsAction({
    action: { type: "dictate_text", text: "hello world" },
    approval: { allowed: true },
    adapter: { transport: "shell", dictateText: async () => { throw new Error("must not run"); } },
  });
  assert.equal(shellRefused.executed, false);
  assert.equal(shellRefused.reason, "SHELL_TRANSPORT_REFUSED");

  const denied = await executeVerifiedOsAction({
    action: { type: "dictate_text", text: "hello world" },
    approval: { allowed: false },
    adapter: { transport: "native-api", dictateText: async () => { throw new Error("must not run"); } },
  });
  assert.equal(denied.executed, false);
  assert.equal(denied.reason, "APPROVAL_DENIED");
});

test("#209: dictation, clipboard and window ops enforce read-back verification with 0 silent wrong-successes", async () => {
  // Dictation verified vs contradicted vs unverified
  let focusedText = "";
  const dictateOk = await executeVerifiedOsAction({
    action: { type: "dictate_text", text: "meet at 5 pm", targetApp: "notes" },
    approval: { allowed: true },
    adapter: {
      transport: "native-api",
      dictateText: async ({ text }) => { focusedText = text; return { ok: true }; },
      readFocusedText: async () => focusedText,
    },
  });
  assert.equal(dictateOk.verification, "verified");
  assert.equal(dictateOk.reversible, false);

  const dictateSilentFail = await executeVerifiedOsAction({
    action: { type: "dictate_text", text: "meet at 5 pm" },
    approval: { allowed: true },
    adapter: {
      transport: "native-api",
      dictateText: async () => ({ ok: true }), // lies that it worked!
      readFocusedText: async () => "different text",
    },
  });
  assert.equal(dictateSilentFail.verification, "contradicted");

  // Clipboard verifies byte length + SHA-256 and returns undo descriptor
  let clip = "previous clip";
  const clipOk = await executeVerifiedOsAction({
    action: { type: "clipboard_write", text: "new clip value" },
    approval: { allowed: true },
    adapter: {
      transport: "native-api",
      readClipboard: async () => clip,
      writeClipboard: async (val) => { clip = val; },
    },
  });
  assert.equal(clipOk.verification, "verified");
  assert.equal(clipOk.reversible, true);
  assert.deepEqual(clipOk.undo, { type: "clipboard_write", text: "previous clip" });

  const clipMismatch = await executeVerifiedOsAction({
    action: { type: "clipboard_write", text: "expected" },
    approval: { allowed: true },
    adapter: {
      transport: "native-api",
      readClipboard: async () => "tampered",
      writeClipboard: async () => {},
    },
  });
  assert.equal(clipMismatch.verification, "contradicted");

  // Window focus reversible vs close explicitly non-reversible
  let windows = [
    { id: "w1", app: "term", focused: true, minimized: false },
    { id: "w2", app: "notes", focused: false, minimized: false },
  ];
  const winFocus = await executeVerifiedOsAction({
    action: { type: "window_focus", windowId: "w2" },
    approval: { allowed: true },
    adapter: {
      transport: "native-api",
      listWindows: async () => windows,
      windowOp: async ({ target }) => {
        windows = windows.map((w) => ({ ...w, focused: w.id === target }));
      },
    },
  });
  assert.equal(winFocus.verification, "verified");
  assert.deepEqual(winFocus.undo, { type: "window_focus", windowId: "w1" });

  const winClose = await executeVerifiedOsAction({
    action: { type: "window_close", windowId: "w2" },
    approval: { allowed: true },
    adapter: {
      transport: "native-api",
      listWindows: async () => windows,
      windowOp: async ({ target }) => {
        windows = windows.filter((w) => w.id !== target);
      },
    },
  });
  assert.equal(winClose.verification, "verified");
  assert.equal(winClose.reversible, false);
  assert.equal(winClose.undo, null);

  // Missing read-back returns unverified, never verified
  const noReadback = await executeVerifiedOsAction({
    action: { type: "window_launch", app: "calc" },
    approval: { allowed: true },
    adapter: { transport: "native-api", windowOp: async () => {} },
  });
  assert.equal(noReadback.verification, "unverified");
});
