import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { checkVoice, cleanPrompt, transcribeAudio } from "../src/voice.js";

async function serve(fn, testFn) {
  const server = http.createServer(fn);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try { await testFn(`http://127.0.0.1:${server.address().port}/v1/audio/transcriptions`); }
  finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
}

test("doctor voice: unset is optional, malformed/unreachable is warning", async () => {
  assert.equal((await checkVoice(""))[0], "skip");
  assert.match((await checkVoice(""))[1], /not configured/);
  assert.equal((await checkVoice("file:///tmp/test"))[0], "warn");
  await serve((req, res) => { res.writeHead(503); res.end(); }, async (url) => {
    const result = await checkVoice(url);
    assert.equal(result[0], "warn");
    assert.match(result[1], /503/);
  });
});

test("doctor voice: reachable does not claim verified transcription", async () => {
  await serve((req, res) => { assert.equal(req.method, "HEAD"); assert.equal(req.url, "/"); res.writeHead(405); res.end(); }, async (url) => {
    const result = await checkVoice(url);
    assert.equal(result[0], "ok");
    assert.match(result[1], /transcription not verified/);
  });
});

test("voice adapter: multipart audio yields transcript", async () => {
  await serve((req, res) => {
    assert.equal(req.method, "POST");
    assert.match(req.headers["content-type"], /multipart\/form-data/);
    let body = "";
    req.on("data", (c) => body += c);
    req.on("end", () => {
      assert.match(body, /voice.wav/);
      assert.match(body, /whisper-1/);
      res.end(JSON.stringify({ text: "hello from Whisper" }));
    });
  }, async (url) => assert.equal(await transcribeAudio(Buffer.from("audio"), "audio/wav", url), "hello from Whisper"));
});

test("voice adapter: rejects upstream errors and invalid response shape", async () => {
  await serve((req, res) => { req.resume(); res.writeHead(500); res.end(); }, async (url) => {
    await assert.rejects(transcribeAudio(Buffer.from("a"), "audio/wav", url), /HTTP 500/);
  });
  await serve((req, res) => { req.resume(); res.end("{}"); }, async (url) => {
    await assert.rejects(transcribeAudio(Buffer.from("a"), "audio/wav", url), /no text field/);
  });
});


test("doctor voice: does not request remote or credential-bearing configured URLs", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("must not fetch"); };
  try {
    for (const url of ["https://example.com/v1/audio?secret=abc", "http://127.0.0.1.example.com/", "http://user:password@127.0.0.1:8080/", "http://169.254.169.254/latest/meta-data/"]) {
      const result = await checkVoice(url);
      assert.equal(result[0], "warn");
      assert.match(result[1], /probe skipped/);
    }
    assert.equal(calls, 0);
  } finally { globalThis.fetch = original; }
});

test("doctor voice: does not follow redirects from loopback", async () => {
  let calls = 0;
  await serve((req, res) => {
    calls++;
    res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
    res.end();
  }, async (url) => {
    const result = await checkVoice(url + "?secret=not-forwarded");
    assert.equal(result[0], "warn");
    assert.match(result[1], /302/);
    assert.equal(calls, 1);
  });
});

test("voice adapter: a previous chunk's transcript travels as the whisper prompt", async () => {
  let seen = "";
  await serve((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen = body;
      res.end(JSON.stringify({ text: "open the garage door" }));
    });
  }, async (url) => {
    const text = await transcribeAudio(Buffer.from("audio"), "audio/webm", url, { prompt: "open the garage" });
    assert.equal(text, "open the garage door");
  });
  assert.match(seen, /name="prompt"/, "the chunk context never reached Whisper");
  assert.match(seen, /open the garage/);
});

test("voice adapter: prompts are bounded and stripped of control characters", async () => {
  let seen = "";
  await serve((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { seen = body; res.end(JSON.stringify({ text: "ok" })); });
  }, async (url) => {
    await transcribeAudio(Buffer.from("a"), "audio/webm", url, { prompt: `line one\nline two\t${"x".repeat(900)}` });
  });
  assert.doesNotMatch(seen, /line one\r?\nline two/, "a prompt kept its line breaks");
  assert.ok(seen.length < 1400, "a 900-character prompt was passed through unbounded");
  // The same rules, stated directly: one line, no control characters, tail-first.
  assert.equal(cleanPrompt("line one\nline two"), "line one line two");
  assert.equal(cleanPrompt("a\u0000b\u0007c"), "a b c");
  assert.equal(cleanPrompt("   "), "");
  assert.equal(cleanPrompt(undefined), "");
  const long = cleanPrompt(`${"head ".repeat(200)}the last words`);
  assert.ok(long.length <= 400);
  assert.match(long, /the last words$/, "the tail is the part that carries continuity");
});

/* ── semantic end-of-turn detection (issue #177): the corpus contract ───────
   The report scores a labelled corpus through the baseline and the semantic
   layer and publishes cut-off and false-end side by side. The performance
   contract is checked, not asserted: a layer that only lowers latency by
   ending turns early is the exact failure the issue refuses.                    */

import { semanticTurnBaseline, renderSemanticTurnEvaluation, expandFrames, trueEndMs } from "../scripts/evaluate-semantic-turn.js";

test("semantic turn: the corpus report publishes cut-off and false-end side by side", async () => {
  const report = await semanticTurnBaseline();
  // Both modes are present, each carrying its own cut-off and false-end rate.
  for (const mode of ["baseline", "semantic"]) {
    assert.ok(report.modes[mode], `the ${mode} mode is missing`);
    assert.equal(typeof report.modes[mode].cutOff.value, "number");
    assert.equal(typeof report.modes[mode].falseEnd.value, "number");
    assert.ok(report.modes[mode].samples >= 8, "the corpus is below the sample minimum");
  }
  // The markdown renders the two rates as a side-by-side table.
  const md = renderSemanticTurnEvaluation(report);
  assert.match(md, /cut-off and false-end, side by side/i);
  assert.match(md, /baseline \(voice-02\)/);
  assert.match(md, /semantic \(#177\)/);
});

test("semantic turn: the performance contract holds on the labelled corpus", async () => {
  const report = await semanticTurnBaseline();
  const { invariants, modes } = report;
  assert.equal(invariants.falseEndUnderTarget.ok, true, "false end-of-turn must be under 8%");
  assert.ok(modes.semantic.falseEnd.value < 0.08);
  assert.equal(invariants.medianLatencyUnderTarget.ok, true, "median endpoint latency must be ≤ 250 ms");
  assert.ok(modes.semantic.medianEndpointMs.value <= 250);
  assert.equal(invariants.cutOffNotRegressed.ok, true, "cut-off must not regress versus the baseline");
  assert.ok(modes.semantic.cutOff.value <= modes.baseline.cutOff.value);
});

test("semantic turn: the corpus is synthetic and offline", async () => {
  const report = await semanticTurnBaseline();
  assert.equal(report.synthetic, true);
  assert.equal(report.provenance, "hand-authored-synthetic");
  assert.match(report.scope.notPerformed, /no physical microphone/i);
  // No audio or text leaves the machine: the runner reads a local fixture only.
  assert.doesNotMatch(String(report.scope.performed), /fetch|http|websocket/i);
});

test("semantic turn: frame expansion and the true end are derived from the script", () => {
  const frames = expandFrames([[0.3, 300, 200, "hello"], [0.01, 600, 0, null]], 60);
  assert.ok(frames.length > 0);
  // The true end is the last voiced frame, not the end of the script.
  assert.equal(trueEndMs(frames), frames.filter((f) => f.level >= 0.03).at(-1).at);
  assert.ok(trueEndMs(frames) < frames.at(-1).at, "the true end must precede the trailing silence");
});
