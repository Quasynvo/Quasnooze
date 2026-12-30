/**
 * speculative-prefetch.test.js — issue #179: start the model on a stable
 * partial transcript and discard the guess when the final transcript differs.
 *
 * Covers every acceptance criterion:
 *   • no tool call is ever issued speculatively;
 *   • a discarded speculation leaves no trace;
 *   • the per-minute cap is enforced and visible in telemetry;
 *   • disabling returns exactly today's timings (plain passthrough);
 *   plus the adoption / discard / stability / confidence gates.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  SpeculativePrefetch,
  adoptionMessagesJson,
  normalizedEditDistance,
  normalizeTranscript,
  isToolCallFree,
} from "../src/speculative-prefetch.js";
import { SpeculativePreviewCache } from "../src/speculative-cache.js";
import { createSpeculativeClient } from "../public/speculative-client.js";

/** A controllable clock so stability and the per-minute cap are testable. */
function clock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
      return t;
    },
  };
}

test("normalizeTranscript joins digit groups and folds case/punctuation", () => {
  assert.equal(normalizeTranscript("Remind me to call 88 42"), "remind me to call 8842");
  assert.equal(normalizeTranscript("What's the time!"), "whats the time");
  assert.equal(normalizeTranscript("  Hello,   world.  "), "hello world");
});

test("normalizedEditDistance is a 0..1 fraction of token differences", () => {
  assert.equal(normalizedEditDistance("remind me to call priya", "remind me to call priya"), 0);
  assert.ok(normalizedEditDistance("remind me to call priya", "remind me to call mum") > 0);
  assert.equal(normalizedEditDistance("", ""), 0);
  assert.equal(normalizedEditDistance("a", ""), 1);
});

test("isToolCallFree only accepts pure-text results", () => {
  assert.equal(isToolCallFree({ content: "hi", toolCalls: [] }), true);
  assert.equal(isToolCallFree({ content: "hi" }), true);
  assert.equal(isToolCallFree({ content: "hi", toolCalls: [{ id: "1", name: "x" }] }), false);
  assert.equal(isToolCallFree(null), false);
  // Adoption serialisation ignores only the system prompt's clock lines (the
  // CI flake where a second ticked between preview and final turn).
  const at = (clock) => [
    { role: "system", content: `prompt\nTime: ${clock} (UTC). Channel: web.\nmore` },
    { role: "user", content: "what is the weather?" },
  ];
  assert.equal(adoptionMessagesJson(at("11:32:57")), adoptionMessagesJson(at("11:32:58")));
  assert.equal(
    adoptionMessagesJson([{ role: "system", content: "- Date and time: 11:32:57 (UTC)\nx" }]),
    adoptionMessagesJson([{ role: "system", content: "- Date and time: 11:33:01 (UTC)\nx" }]),
  );
  // …but any real context difference still compares unequal, and a clock-like
  // line in user content is user content, never normalised away.
  assert.notEqual(adoptionMessagesJson(at("11:32:57")), adoptionMessagesJson([
    { role: "system", content: "prompt\nTime: 11:32:57 (UTC). Channel: web.\nmore" },
    { role: "user", content: "why is the sky blue?" },
  ]));
  assert.notEqual(adoptionMessagesJson([{ role: "user", content: "Time: 11:32:57" }]), adoptionMessagesJson([{ role: "user", content: "Time: 11:32:58" }]));
});

test("adopts a provisional result when the final transcript matches and is tool-free", async () => {
  const c = clock();
  const calls = [];
  const runTurn = async (text, opts) => {
    calls.push({ text, provisional: opts.provisional });
    return { content: `answered:${text}`, toolCalls: [] };
  };
  const sp = new SpeculativePrefetch({ runTurn, now: c.now });

  // Feed the same partial until it is stable past the window.
  sp.onPartial("remind me to call priya", 0.95);
  c.advance(200);
  sp.onPartial("remind me to call priya", 0.95);
  c.advance(400); // now stable for 400ms
  sp.onPartial("remind me to call priya", 0.95); // triggers speculation

  assert.equal(sp.telemetry.speculativeStarted, 1);
  assert.equal(calls.length, 1, "one provisional call started");
  assert.equal(calls[0].provisional, true);

  const result = await sp.finalize("remind me to call priya");
  assert.equal(result.content, "answered:remind me to call priya");
  assert.equal(sp.telemetry.speculativeAdopted, 1);
  assert.equal(sp.telemetry.speculativeDiscarded, 0);
  assert.equal(calls.length, 1, "the provisional call is adopted, not re-run");
});

test("discards and re-runs normally when the final transcript differs (no trace)", async () => {
  const c = clock();
  const calls = [];
  const runTurn = async (text, opts) => {
    calls.push({ text, provisional: opts.provisional });
    return { content: `answered:${text}`, toolCalls: [] };
  };
  const sp = new SpeculativePrefetch({ runTurn, now: c.now });

  sp.onPartial("remind me to call priya", 0.95);
  c.advance(500);
  sp.onPartial("remind me to call priya", 0.95);

  // Final transcript differs beyond the edit-distance threshold.
  const result = await sp.finalize("what is the current time right now");
  assert.equal(result.content, "answered:what is the current time right now");
  assert.equal(sp.telemetry.speculativeDiscarded, 1);
  assert.equal(sp.telemetry.speculativeAdopted, 0);
  // The provisional call was made, then the normal path re-ran the final text.
  assert.equal(calls.length, 2);
  assert.equal(calls[0].provisional, true);
  assert.equal(calls[1].provisional, false);
  assert.equal(calls[1].text, "what is the current time right now");
});

test("never issues a tool call speculatively — a tool-calling result is discarded", async () => {
  const c = clock();
  const calls = [];
  const runTurn = async (text, opts) => {
    calls.push({ text, provisional: opts.provisional });
    if (opts.provisional) {
      // The provisional guess would have called a tool.
      return { content: "", toolCalls: [{ id: "1", name: "delete_file", arguments: {} }] };
    }
    return { content: "ran the tool normally", toolCalls: [{ id: "2", name: "delete_file", arguments: {} }] };
  };
  const sp = new SpeculativePrefetch({ runTurn, now: c.now });

  sp.onPartial("delete the report", 0.95);
  c.advance(500);
  sp.onPartial("delete the report", 0.95);

  const result = await sp.finalize("delete the report");
  // The speculative tool-calling result is NOT adopted; the normal path ran.
  assert.equal(sp.telemetry.speculativeDiscarded, 1);
  assert.equal(sp.telemetry.speculativeAdopted, 0);
  assert.equal(calls.length, 2, "provisional + normal");
  assert.equal(calls[1].provisional, false);
  // The adopted result is the normal one (which itself may carry a tool call —
  // that is the normal path's job, never the speculative one).
  assert.deepEqual(result.toolCalls, [{ id: "2", name: "delete_file", arguments: {} }]);
});

test("per-minute cap is enforced and visible in telemetry", async () => {
  const c = clock(0);
  const runTurn = async () => ({ content: "ok", toolCalls: [] });
  const sp = new SpeculativePrefetch({ runTurn, now: c.now, perMinuteCap: 2 });

  // Three turns in the same minute: the third is capped.
  for (let i = 0; i < 3; i += 1) {
    sp.reset();
    sp.onPartial("same text", 0.95);
    c.advance(500);
    sp.onPartial("same text", 0.95);
    await sp.finalize("same text");
    c.advance(10_000); // well within the same minute bucket
  }
  assert.equal(sp.telemetry.speculativeStarted, 2);
  assert.equal(sp.telemetry.speculativeCapped, 1);
});

test("disabling returns exactly today's timings — a plain passthrough", async () => {
  const c = clock();
  const calls = [];
  const runTurn = async (text, opts) => {
    calls.push({ text, provisional: opts.provisional });
    return { content: `answered:${text}`, toolCalls: [] };
  };
  const sp = new SpeculativePrefetch({ runTurn, now: c.now, enabled: false });

  sp.onPartial("remind me to call priya", 0.95);
  c.advance(500);
  sp.onPartial("remind me to call priya", 0.95);

  const result = await sp.finalize("remind me to call priya");
  assert.equal(result.content, "answered:remind me to call priya");
  assert.equal(calls.length, 1, "no provisional call when disabled");
  assert.equal(calls[0].provisional, false, "the only call is the normal path");
  assert.equal(sp.telemetry.speculativeStarted, 0);
});

test("does not speculate below the confidence bar or before stability", async () => {
  const c = clock();
  const calls = [];
  const runTurn = async (text, opts) => {
    calls.push(opts.provisional);
    return { content: "ok", toolCalls: [] };
  };
  const sp = new SpeculativePrefetch({ runTurn, now: c.now });

  // Low confidence — never speculates.
  sp.onPartial("remind me to call priya", 0.5);
  c.advance(500);
  sp.onPartial("remind me to call priya", 0.5);
  assert.equal(sp.telemetry.speculativeStarted, 0);

  // Stable text but not yet past the stability window.
  sp.onPartial("remind me to call priya", 0.95);
  c.advance(200); // only 200ms of stability
  sp.onPartial("remind me to call priya", 0.95);
  assert.equal(sp.telemetry.speculativeStarted, 0);

  // Past the window now.
  c.advance(300); // 500ms total stability
  sp.onPartial("remind me to call priya", 0.95);
  assert.equal(sp.telemetry.speculativeStarted, 1);
});

test("a changed partial resets the stability window", async () => {
  const c = clock();
  const runTurn = async () => ({ content: "ok", toolCalls: [] });
  const sp = new SpeculativePrefetch({ runTurn, now: c.now });

  sp.onPartial("remind me to call priya", 0.95);
  c.advance(300);
  sp.onPartial("remind me to call priya", 0.95);
  // Change before the original partial reaches the stability threshold.
  sp.onPartial("remind me to call mum", 0.95); // reset
  assert.equal(sp.telemetry.speculativeStarted, 0);

  c.advance(400);
  sp.onPartial("remind me to call mum", 0.95);
  assert.equal(sp.telemetry.speculativeStarted, 1);
});

test("a confidence drop after a guess started discards it before finalization", async () => {
  const c = clock();
  const calls = [];
  const sp = new SpeculativePrefetch({
    now: c.now,
    runTurn: async (text, options) => {
      calls.push({ text, provisional: options.provisional });
      return { content: `answer:${text}`, toolCalls: [] };
    },
  });
  sp.onPartial("stable text", 0.95);
  c.advance(500);
  sp.onPartial("stable text", 0.95);
  assert.equal(calls.length, 1);
  sp.onPartial("stable text", null);
  assert.equal(sp.telemetry.speculativeDiscarded, 1);
  const result = await sp.finalize("stable text");
  assert.equal(result.content, "answer:stable text");
  assert.equal(calls.at(-1).provisional, false);
  assert.equal(sp.telemetry.speculativeAdopted, 0);
});

test("telemetry hook fires on every counter change", async () => {
  const c = clock();
  const events = [];
  const sp = new SpeculativePrefetch({
    runTurn: async () => ({ content: "ok", toolCalls: [] }),
    now: c.now,
    onTelemetry: (t) => events.push({ ...t }),
  });

  sp.onPartial("same text", 0.95);
  c.advance(500);
  sp.onPartial("same text", 0.95);
  await sp.finalize("same text");

  assert.ok(events.some((e) => e.speculativeStarted === 1));
  assert.ok(events.some((e) => e.speculativeAdopted === 1));
});

test("unknown confidence and malformed tool-call fields fail closed", async () => {
  const c = clock();
  const calls = [];
  const sp = new SpeculativePrefetch({
    runTurn: async (text, options) => {
      calls.push(options);
      return { content: "ok", toolCalls: [] };
    },
    now: c.now,
  });

  sp.onPartial("stable but unscored");
  c.advance(500);
  sp.onPartial("stable but unscored");
  assert.equal(sp.telemetry.speculativeStarted, 0);
  assert.equal(calls.length, 0);

  assert.equal(isToolCallFree({ content: "ok", tool_calls: "not-an-array" }), false);
  assert.equal(isToolCallFree({ content: "ok", tool_call: { name: "shell" } }), false);
  assert.equal(isToolCallFree({ content: "ok", function_call: { name: "shell" } }), false);
  assert.equal(isToolCallFree({ content: "ok", tool_call_id: "old-tool" }), false);
  assert.equal(isToolCallFree({ content: "ok", toolCalls: [] }), true);
});

test("a provisional provider failure is discarded and the final turn runs normally", async () => {
  const c = clock();
  const calls = [];
  const sp = new SpeculativePrefetch({
    runTurn: async (text, options) => {
      calls.push({ text, options });
      if (options.provisional) throw new Error("provisional provider unavailable");
      return { content: `normal:${text}`, toolCalls: [] };
    },
    now: c.now,
  });

  sp.onPartial("remind me to call priya", 0.95);
  c.advance(500);
  sp.onPartial("remind me to call priya", 0.95);
  const result = await sp.finalize("remind me to call priya");

  assert.equal(result.content, "normal:remind me to call priya");
  assert.equal(sp.telemetry.speculativeStarted, 1);
  assert.equal(sp.telemetry.speculativeDiscarded, 1);
  assert.equal(sp.telemetry.speculativeAdopted, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.tools.length, 0);
  assert.equal(calls[0].options.onDelta, undefined);
  assert.equal(calls[1].options.provisional, false);
});

test("the stability timer can start a guess without another partial update", async () => {
  let scheduled;
  const c = clock(0);
  const calls = [];
  const sp = new SpeculativePrefetch({
    runTurn: async (text, options) => {
      calls.push(options);
      return { content: "ok", toolCalls: [] };
    },
    now: c.now,
    stabilityMs: 400,
    setTimeoutImpl: (fn, ms) => {
      scheduled = { fn, ms };
      return { unref() {} };
    },
  });

  sp.onPartial("stable text", 0.95);
  assert.equal(scheduled.ms, 400);
  c.advance(400);
  scheduled.fn();
  assert.equal(sp.telemetry.speculativeStarted, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provisional, true);
  await sp.finalize("stable text");
});

test("preview cache enforces its cap and settles adoption exactly once", () => {
  const events = [];
  let id = 0;
  const cache = new SpeculativePreviewCache({
    now: () => 0,
    perMinuteCap: 1,
    makeId: () => `preview-${++id}`,
    onTelemetry: (event) => events.push(event),
  });
  const first = cache.reserve("session-a");
  assert.equal(first.ok, true);
  assert.equal(cache.reserve("session-a").reason, "capped");
  assert.equal(cache.snapshotTelemetry().speculativeStarted, 1);
  assert.equal(cache.snapshotTelemetry().speculativeCapped, 1);

  const stored = cache.put("session-a", { text: "partial", result: { content: "answer" } }, first.reservation);
  const taken = cache.take("session-a", stored.id);
  assert.equal(taken.onOutcome(true), true);
  assert.equal(taken.onOutcome(false), false);
  assert.equal(cache.snapshotTelemetry().speculativeAdopted, 1);
  assert.equal(cache.snapshotTelemetry().speculativeDiscarded, 0);
  assert.ok(events.every((event) => !("text" in event) && !("result" in event)));
});

test("preview cache expires and evicts with an honest discard", () => {
  let now = 0;
  let id = 0;
  const cache = new SpeculativePreviewCache({
    now: () => now,
    ttlMs: 100,
    maxEntries: 1,
    makeId: () => `preview-${++id}`,
  });
  const first = cache.reserve("session-a");
  const stored = cache.put("session-a", { text: "one" }, first.reservation);
  now = 101;
  assert.equal(cache.take("session-a", stored.id), null);
  assert.equal(cache.snapshotTelemetry().speculativeDiscarded, 1);

  now = 200;
  const second = cache.reserve("session-b");
  const secondStored = cache.put("session-b", { text: "two" }, second.reservation);
  const third = cache.reserve("session-c");
  cache.put("session-c", { text: "three" }, third.reservation);
  assert.equal(cache.take("session-b", secondStored.id), null);
  assert.equal(cache.snapshotTelemetry().speculativeDiscarded, 2);
});

test("a failed preview reservation is discarded only once", () => {
  const cache = new SpeculativePreviewCache({ now: () => 0 });
  const reserved = cache.reserve("session-a");
  cache.cancel(reserved.reservation);
  cache.cancel(reserved.reservation);
  assert.equal(cache.snapshotTelemetry().speculativeStarted, 1);
  assert.equal(cache.snapshotTelemetry().speculativeDiscarded, 1);
});

test("browser scheduler requires confidence and consumes a ready id once", async () => {
  let scheduled = null;
  let fetches = 0;
  const client = createSpeculativeClient({
    sessionId: "session-a",
    fetch: async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ accepted: true, id: "preview-1" }) };
    },
    setTimeoutImpl: (fn) => { scheduled = fn; return 1; },
    clearTimeoutImpl: () => {},
  });

  assert.equal(await client.schedule("unscored partial"), null);
  assert.equal(scheduled, null);
  assert.equal(fetches, 0);

  const pending = client.schedule("scored partial", 0.95);
  assert.equal(typeof scheduled, "function");
  scheduled();
  assert.deepEqual(await pending, { id: "preview-1", text: "scored partial", sessionId: "session-a" });
  assert.equal(fetches, 1);
  assert.equal(client.take(), "preview-1");
  assert.equal(client.take(), null);
});

test("browser scheduler invalidates a stale in-flight preview", async () => {
  let scheduled = null;
  let resolveFetch;
  const client = createSpeculativeClient({
    sessionId: "session-a",
    fetch: () => new Promise((resolve) => { resolveFetch = resolve; }),
    setTimeoutImpl: (fn) => { scheduled = fn; return 1; },
    clearTimeoutImpl: () => {},
  });
  const pending = client.schedule("old partial", 0.95);
  scheduled();
  client.cancel();
  resolveFetch({ ok: true, json: async () => ({ accepted: true, id: "stale-id" }) });
  assert.equal(await pending, null);
  assert.equal(client.take(), null);
});

test("repeated identical partials preserve the stability timer", async () => {
  let scheduled = null;
  let fetches = 0;
  const client = createSpeculativeClient({
    sessionId: "session-a",
    fetch: async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ accepted: true, id: "stable-id" }) };
    },
    setTimeoutImpl: (fn) => { scheduled = fn; return 1; },
    clearTimeoutImpl: () => {},
  });
  const first = client.schedule("same partial", 0.95);
  const repeated = client.schedule("same partial", 0.95);
  assert.equal(repeated, first, "the same observation must reuse its promise/timer");
  scheduled();
  assert.equal((await first).id, "stable-id");
  assert.equal(fetches, 1);
});

test("a confidence drop revokes both pending and ready speculative work", async () => {
  let scheduled = null;
  let fetches = 0;
  const cancelled = [];
  const client = createSpeculativeClient({
    sessionId: "session-a",
    fetch: async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ accepted: true, id: "ready-id" }) };
    },
    setTimeoutImpl: (fn) => { scheduled = fn; return 1; },
    clearTimeoutImpl: () => {},
    cancel: (id) => cancelled.push(id),
  });
  const pending = client.schedule("confidence partial", 0.95);
  assert.equal(await client.schedule("confidence partial", 0.2), null);
  assert.equal(fetches, 0);
  scheduled?.();
  assert.equal(await pending, null);

  const ready = client.schedule("confidence partial", 0.95);
  scheduled();
  assert.equal((await ready).id, "ready-id");
  assert.equal(await client.schedule("confidence partial", null), null);
  assert.deepEqual(cancelled, ["ready-id"]);
});

test("disabled browser scheduling is a no-op and session changes cannot consume an old id", async () => {
  let scheduled = null;
  let fetches = 0;
  const cancelled = [];
  let session = "session-a";
  const client = createSpeculativeClient({
    sessionId: () => session,
    enabled: false,
    fetch: async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ accepted: true, id: "unused" }) };
    },
    setTimeoutImpl: (fn) => { scheduled = fn; return 1; },
    clearTimeoutImpl: () => {},
    cancel: (id, owner) => cancelled.push({ id, owner }),
  });
  assert.equal(await client.schedule("disabled", 0.95), null);
  assert.equal(scheduled, null);
  assert.equal(fetches, 0);

  const enabled = createSpeculativeClient({
    sessionId: () => session,
    fetch: async () => ({ ok: true, json: async () => ({ accepted: true, id: "session-a-id" }) }),
    setTimeoutImpl: (fn) => { scheduled = fn; return 1; },
    clearTimeoutImpl: () => {},
    cancel: (id, owner) => cancelled.push({ id, owner }),
  });
  const ready = enabled.schedule("session partial", 0.95);
  scheduled();
  await ready;
  session = "session-b";
  assert.equal(enabled.take(), null, "a preview id is bound to its original session");
  assert.deepEqual(cancelled, [{ id: "session-a-id", owner: "session-a" }]);
});

test("finalize clears _partialText before the ordinary turn", async () => {
  const c = clock();
  let observedDuringNormalTurn = "not-run";
  const sp = new SpeculativePrefetch({
    now: c.now,
    runTurn: async (text, options) => {
      if (!options.provisional) observedDuringNormalTurn = sp._partialText;
      return { content: `normal:${text}`, toolCalls: [] };
    },
  });
  sp.onPartial("stable text", 0.95);
  c.advance(500);
  sp.onPartial("stable text", 0.95);
  await sp.finalize("different final text");
  assert.equal(observedDuringNormalTurn, null);
  assert.equal(sp._partialText, null);
});

test("preview cache rejects cross-session take and rolls the cap to a new minute", () => {
  let now = 0;
  let id = 0;
  const cache = new SpeculativePreviewCache({ now: () => now, perMinuteCap: 1, makeId: () => `p-${++id}` });
  const first = cache.reserve("session-a");
  const stored = cache.put("session-a", { text: "private partial" }, first.reservation);
  assert.equal(cache.take("session-b", stored.id), null);
  const taken = cache.take("session-a", stored.id);
  assert.equal(taken.cacheId, stored.id);
  taken.onOutcome(false);
  now = 60_000;
  const next = cache.reserve("session-a");
  assert.equal(next.ok, true);
  cache.cancel(next.reservation);
  assert.equal(cache.snapshotTelemetry().speculativeStarted, 2);
});
