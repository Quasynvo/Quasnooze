import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { checkVoice, cleanPrompt, TranscribeCancelled, transcribeAudio } from "../src/voice.js";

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

test("voice adapter: a cancelled transcription is cancelled, not a failure", async () => {
  // A Whisper endpoint that answers correctly but slowly — the case a barge-in
  // or a closed tab interrupts mid-request.
  let upstreamClosed = false;
  await serve((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"text":"half a sen');
    res.on("close", () => { upstreamClosed = true; });
    setTimeout(() => { if (!res.writableEnded) res.end('tence"}'); }, 2_000);
  }, async (url) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 120);
    await assert.rejects(
      transcribeAudio(Buffer.from("a"), "audio/wav", url, { signal: controller.signal }),
      (err) => {
        // The distinction is the whole point: an interrupted request must not be
        // reported as "the whisper server returned garbage".
        assert.equal(err.name, "TranscribeCancelled");
        assert.ok(err instanceof TranscribeCancelled);
        assert.doesNotMatch(err.message, /invalid JSON|no text field/);
        return true;
      },
    );
    // And the release reaches the wire rather than being dropped client-side.
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(upstreamClosed, "the upstream request was never released");
  });
});

test("voice adapter: already-aborted caller never opens a request", async () => {
  let calls = 0;
  const controller = new AbortController();
  controller.abort();
  await serve((req, res) => { calls++; req.resume(); res.end(JSON.stringify({ text: "late" })); }, async (url) => {
    await assert.rejects(
      transcribeAudio(Buffer.from("a"), "audio/wav", url, { signal: controller.signal }),
      (err) => err instanceof TranscribeCancelled,
    );
  });
  assert.equal(calls, 0, "an aborted caller still reached the transcription server");
});

test("voice adapter: the 5 s deadline still reads as a timeout, with or without a caller signal", async () => {
  // The deadline and the caller's cancellation share one signal; that must not
  // turn a real timeout into a cancellation.
  const original = globalThis.fetch;
  const server = http.createServer(() => {});
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    globalThis.fetch = async () => { throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); };
    const controller = new AbortController(); // present but never aborted
    await assert.rejects(
      transcribeAudio(Buffer.from("a"), "audio/wav", `http://127.0.0.1:${server.address().port}/t`, { signal: controller.signal }),
      (err) => { assert.equal(err.name, "TimeoutError"); return true; },
    );
  } finally {
    globalThis.fetch = original;
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
