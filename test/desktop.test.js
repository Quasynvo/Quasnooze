import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Script } from "node:vm";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const root = await mkdtemp(join(tmpdir(), "pinch-desktop-test-"));
const outside = await mkdtemp(join(tmpdir(), "pinch-desktop-outside-"));
process.env.PINCH_WORKSPACE = root;
process.env.PINCH_DATA = join(root, "data");
process.env.LLM_PROVIDER = "mock";
const { DesktopRuntime, desktopIntent, findDesktopFiles } = await import("../src/desktop.js");
const { resolveModelChoice } = await import("../src/model-choice.js");
const { companionEnv } = await import("../src/windows-companion.js");
const { parseSummonKey } = await import("../src/config.js");
const { ensureData, pendingReminders } = await import("../src/store.js");
const { createApproval } = await import("../src/agent.js");
ensureData();
after(async () => { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); });

function bridge() {
  const messages = [], actions = [];
  return { messages, actions, send: (m) => messages.push(m), action: async (a) => { actions.push(a); return "Action confirmed by native host."; } };
}

test("setup resolves menu numbers to installed names and rejects invalid numeric choices", () => {
  const models = ["qwen3:4b", "fast:latest"];
  assert.equal(resolveModelChoice("1", models), "qwen3:4b");
  assert.equal(resolveModelChoice("2", models), "fast:latest");
  assert.equal(resolveModelChoice("", models), "qwen3:4b");
  assert.equal(resolveModelChoice("qwen3:4b", models), "qwen3:4b");
  for (const input of ["0", "3", "99999999999999999999"]) assert.throws(() => resolveModelChoice(input, models), /installed model number/);
  assert.throws(() => resolveModelChoice("1", []), /installed model number/);
  assert.throws(() => resolveModelChoice("model; rm -rf", models), /model name/);
});

test("desktop intent routing never turns arbitrary app names, schemes or shell text into programs", () => {
  assert.deepEqual(desktopIntent("open Calculator"), { kind: "native", action: "calculator" });
  assert.equal(desktopIntent("open github").url, "https://github.com/");
  for (const text of ["open calc.exe & echo injected", "open javascript:alert(1)", "open file:///C:/secret", "open http://example.com", "open https://user:pass@example.com", "open C:\\Windows\\cmd.exe"])
    assert.equal(desktopIntent(text).kind, "unsupported-open");
  assert.equal(desktopIntent("open https://example.com/?q=hello?").url, "https://example.com/?q=hello?");
});

test("time, status, known apps, file search and reminders do not call the language model", async () => {
  let calls = 0;
  const runtime = new DesktopRuntime({ agent: async () => { calls++; throw Error("not allowed"); }, finder: async () => "found in workspace" });
  const native = bridge(); runtime.attach(native);
  for (const text of ["what time is it", "system status", "open calculator", "find README", "remind me in 20 minutes to stretch"]) {
    const result = await runtime.request(text);
    assert.equal(result.ok, true, result.text); assert.equal(result.fastPath, true);
  }
  assert.equal(calls, 0); assert.equal(native.actions[0].action, "calculator");
  assert.equal(pendingReminders().at(-1).address, "desktop:resident");
  assert.match(runtime.snapshot().text, /must be running/);
});

test("missing companion, invalid inputs, unsupported apps and past reminders are honest", async () => {
  const runtime = new DesktopRuntime();
  assert.equal(runtime.snapshot().available, false);
  assert.equal((await runtime.request("open calculator")).ok, false);
  assert.match((await runtime.request("open unknown.exe")).text, /will not guess/);
  assert.match((await runtime.request("remind me 1990-01-01 to test")).text, /future time/);
  await assert.rejects(runtime.request(""), /1–2000/);
  await assert.rejects(runtime.request({ text: "hello" }), /1–2000/);
  await assert.rejects(runtime.request("a".repeat(2001)), /1–2000/);
  assert.throws(() => runtime.control("listen"), /not running/);
});

test("desktop requests refuse cloud inference and do not call the agent", async () => {
  let calls = 0;
  const runtime = new DesktopRuntime({ selection: () => ({ provider: "openai" }), agent: async () => { calls++; } }); runtime.attach(bridge());
  const result = await runtime.request("tell me about my day");
  assert.equal(result.ok, false); assert.match(result.text, /No remote model or cloud fallback/); assert.equal(calls, 0);
});

test("clipboard contents are local action results, never appended to an agent prompt", async () => {
  let calls = 0;
  const runtime = new DesktopRuntime({ agent: async () => { calls++; } }); const native = bridge();
  native.action = async (intent) => { assert.equal(intent.action, "clipboard"); return "private clipboard sample"; };
  runtime.attach(native);
  assert.equal((await runtime.request("read my clipboard")).text, "private clipboard sample");
  assert.equal(calls, 0);
  assert.deepEqual(runtime.snapshot().recent.map((r) => r.command), ["read my clipboard"]);
});

test("one in-flight desktop request; a second request cannot approve it by voice", async () => {
  let finish;
  const runtime = new DesktopRuntime({ agent: () => new Promise((r) => { finish = r; }) }); runtime.attach(bridge());
  const first = runtime.request("a complex request");
  await assert.rejects(runtime.request("yes"), /current request/);
  finish({ text: "done" }); await first; assert.equal(runtime.busy, false);
});

test("desktop approvals are scoped and require boolean input; disconnect denies pending work", async () => {
  let owned;
  const runtime = new DesktopRuntime({ agent: async ({ onEvent }) => {
    owned = createApproval({ channel: "desktop", sessionId: "desktop-resident", description: "test action" });
    onEvent({ type: "approval", id: owned.id, description: "test action" });
    return { text: (await owned.promise) ? "allowed" : "denied" };
  } }); runtime.attach(bridge());
  const foreign = createApproval({ channel: "web", sessionId: "other", description: "foreign" });
  const request = runtime.request("a complex request");
  assert.equal(runtime.approve(foreign.id, true), false);
  assert.equal(runtime.approve(owned.id, "true"), false);
  assert.equal(runtime.approve(owned.id, true), true);
  assert.equal((await request).text, "allowed");
  const { answerApproval } = await import("../src/agent.js"); answerApproval(foreign.id, false); await foreign.promise;
  const next = runtime.request("another complex request"); runtime.detach();
  assert.equal((await next).text, "denied");
});

test("file finder excludes symlinks/hidden data, uses the workspace guard, and reports bounded coverage", async () => {
  await mkdir(join(root, "docs")); await writeFile(join(root, "docs", "README.md"), "safe");
  await writeFile(join(root, ".env"), "SECRET=private");
  await writeFile(join(outside, "outside-README.md"), "outside");
  await symlink(outside, join(root, "linked-outside"), process.platform === "win32" ? "junction" : "dir");
  const result = await findDesktopFiles("README");
  assert.match(result, /README.md/); assert.doesNotMatch(result, /outside-README/); assert.match(result, /not a full-disk search/);
  assert.doesNotMatch(await findDesktopFiles("env"), /SECRET|\.env/);
  assert.match(await findDesktopFiles("../README"), /not a path/);
  assert.match(await findDesktopFiles("absent", { limit: 1 }), /Searched 1 entries/);
});

test("native child environment omits all model, messaging and instance credentials", () => {
  assert.deepEqual(companionEnv({ SystemRoot: "C:\\Windows", TEMP: "C:\\Temp", PINCH_KEY: "secret", OPENAI_API_KEY: "secret", TELEGRAM_TOKEN: "secret", PATH: "untrusted" }), { SystemRoot: "C:\\Windows", TEMP: "C:\\Temp" });
});

test("command deck loads a local script, avoids browser speech, and safely renders remote text", () => {
  const html = readFileSync(new URL("../public/desktop.html", import.meta.url), "utf8");
  const source = readFileSync(new URL("../public/desktop.js", import.meta.url), "utf8");
  assert.ok(html.includes('<script src="/desktop.js" defer></script>'));
  // Check the actual JavaScript, not an HTML tag extracted with a filtering regexp.
  assert.doesNotMatch(html + source, /new (?:webkit)?SpeechRecognition|getUserMedia|innerHTML\s*=/);
  assert.match(source, /textContent=record|textContent=\(record/);
  assert.match(source, /sessionStorage.setItem/);
  assert.doesNotThrow(() => new Script(source, { filename: "desktop.js" }));
});

test("non-Windows desktop launcher refuses to pretend a native companion is running", { skip: process.platform === "win32" }, () => {
  assert.throws(() => execFileSync(process.execPath, [new URL("../scripts/desktop.js", import.meta.url).pathname], { encoding: "utf8", stdio: "pipe" }), /requires Windows/);
});


test("reminders arriving during an approval do not clear native gates or resume the microphone", async () => {
  let owned;
  const runtime = new DesktopRuntime({ agent: async ({ onEvent }) => {
    owned = createApproval({ channel: "desktop", sessionId: "desktop-resident", description: "pending action" });
    onEvent({ type: "approval", id: owned.id, description: "pending action" });
    await owned.promise; return { text: "Request finished." };
  } });
  const native = bridge(); runtime.attach(native);
  const request = runtime.request("a complex request");
  runtime.notify("Time to stretch.");
  assert.equal(runtime.snapshot().phase, "approval");
  assert.equal(runtime.snapshot().approval.id, owned.id);
  assert.equal(native.messages.some((m) => m.op === "reply"), false);
  assert.equal(runtime.approve(owned.id, false), true);
  assert.match((await request).text, /Reminder: Time to stretch/);
  assert.equal(native.messages.filter((m) => m.op === "reply").length, 1);
});

test("PowerShell compilation resolves installed assemblies and passes WinRT metadata directly to csc", () => {
  const script = readFileSync(new URL("../desktop/windows.ps1", import.meta.url), "utf8");
  assert.match(script, /\[System\.Speech\.Recognition\.SpeechRecognitionEngine\]\.Assembly\.Location/);
  assert.match(script, /GetFolderPath\(\[System\.Environment\+SpecialFolder\]::ProgramFilesX86\)/);
  assert.match(script, /\$compiler = Join-Path \$framework 'csc\.exe'/);
  assert.match(script, /\[System\.Object\]\.Assembly\.Location/);
  assert.match(script, /'\/codepage:65001', '\/noconfig', '\/nostdlib\+'/);
  assert.match(script, /System\.Diagnostics\.ProcessStartInfo/);
  assert.match(script, /\$compilerProcess\.ExitCode/);
  assert.match(script, /'\/reference:"'\s*\+\s*\$reference/);
  assert.doesNotMatch(script, /-ReferencedAssemblies\s+\$references/);
  assert.doesNotMatch(script, /-CompilerOptions/);
  assert.doesNotMatch(script, /['"]System\.Speech\.dll['"]/);
});


test("CodeQL traces the real Windows C# build instead of scanning without type information", () => {
  const workflow = readFileSync(new URL("../.github/workflows/codeql.yml", import.meta.url), "utf8");
  assert.match(workflow, /runs-on: \$\{\{ matrix\.os \}\}/);
  assert.match(workflow, /- language: csharp\s+build-mode: manual\s+os: windows-latest/);

  const initialize = workflow.indexOf("name: Initialize CodeQL");
  const compile = workflow.indexOf("run: ./desktop/windows.ps1 -CheckOnly");
  const analyze = workflow.indexOf("name: Perform CodeQL Analysis");
  assert.ok(initialize >= 0 && initialize < compile && compile < analyze,
    "the companion must compile after CodeQL initialization and before analysis");
});

test("native speech diagnostics are bounded, scoped to an attached host, and never execute rejected text", () => {
  let calls = 0;
  const runtime = new DesktopRuntime({ agent: async () => { calls++; } });
  assert.equal(runtime.recognition({ status: "error", detail: "not attached" }), false);
  runtime.attach(bridge());
  assert.equal(runtime.recognition({ status: "unknown", text: "open calculator" }), false);
  assert.equal(runtime.recognition({ status: "rejected", detail: "x".repeat(700), text: "open calculator", confidence: 0.2 }), true);
  assert.equal(runtime.snapshot().speech.detail.length, 600);
  assert.equal(runtime.snapshot().speech.confidence, 0.2);
  assert.equal(calls, 0);
  const copy = runtime.snapshot(); copy.speech.text = "changed";
  assert.equal(runtime.snapshot().speech.text, "open calculator");
  runtime.update({ phase: "approval" }); runtime.busy = true;
  runtime.recognition({ status: "error", detail: "device unplugged" });
  assert.equal(runtime.snapshot().phase, "approval");
});

test("native recognizer reports rejection, default-input problems and completion failures", () => {
  const source = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  for (const event of ["SpeechRecognitionRejected", "AudioSignalProblemOccurred", "SpeechDetected", "InitialSilenceTimeout"])
    assert.ok(source.includes(event));
  assert.ok(source.includes('SpeechStatus("error", e.Error.Message'));
  assert.ok(source.includes('else if (!e.Cancelled) StartRecognition(false)'));
  assert.ok(source.includes('if (!e.Cancelled && e.InputStreamEnded)'));
  assert.ok(source.includes('string next = SpeechGate.Complete()'));
  const cancelCode = source.slice(source.indexOf('static void SpeechAction'),source.indexOf('static void StopSpeech'));
  assert.doesNotMatch(cancelCode, /Recognizer\.Dispose\(/);
  assert.ok(source.includes('SpeechSessionGate.SelfTest()'));
  assert.ok(source.includes('rec.AudioLevelUpdated +='));
  assert.ok(source.includes('if (capture) LoadCaptureGrammars(rec, info.Culture)'));
  assert.ok(source.includes('else LoadWakeGrammars(rec, info.Culture)'));
  assert.ok(source.includes('QuasnoozeOneShotCommands'));
  assert.ok(source.includes('public static string ParseWakeUtterance(string raw)'));
  assert.ok(source.includes('public static bool ValidateWakePhrase(string raw, out string normalized, out string core, out string error)'));
  assert.ok(source.includes('case "set-wake":'));
  assert.ok(source.includes('case "dictate":'));
  assert.ok(source.includes('case "timers":'));
  assert.ok(source.includes('RegisterHotKey(Window.Handle, 709'));
  assert.ok(source.includes('QuasnoozeTyping.Preview(text, "")'));
  assert.ok(source.includes('IsVoiceControlApprovalAttempt(oneShot)'));
  assert.ok(source.includes('wakeMode = "one-shot"'));
  const desktopJs = readFileSync(new URL('../src/desktop.js', import.meta.url), 'utf8');
  assert.ok(desktopJs.includes('"one-shot"'));
  assert.ok(desktopJs.includes('"dictate"'));
  assert.ok(desktopJs.includes('"set-wake"'));
  assert.ok(desktopJs.includes('"timers"'));
  const doctor=readFileSync(new URL('../desktop/SpeechDoctor.cs', import.meta.url),'utf8');
  assert.ok(doctor.includes('QuasnoozeCompanion.LoadCaptureGrammars(rec, info.Culture)'));
  assert.ok(doctor.includes('QuasnoozeCompanion.LoadCaptureGrammars(engine, info.Culture)'));
  const ribbon = readFileSync(new URL('../desktop/PulseBar.cs', import.meta.url), 'utf8');
  const winScript = readFileSync(new URL('../desktop/windows.ps1', import.meta.url), 'utf8');
  assert.ok(winScript.includes("'PulseBar.cs'"), 'windows.ps1 must compile PulseBar.cs');
  assert.ok(ribbon.includes('WS_EX_NOACTIVATE') && ribbon.includes('WS_EX_TOOLWINDOW') && ribbon.includes('ShowWithoutActivation'),
    'Signal Ribbon must never steal keyboard focus');
  assert.ok(ribbon.includes('RibbonLogic.SelfTest()') || source.includes('Quasnooze.RibbonLogic.SelfTest()'));
  assert.ok(source.includes('Quasnooze.RibbonLogic.SelfTest()'));
  assert.ok(source.includes('PulseRibbon.SetState(') && source.includes('PulseRibbon.SetAudioLevel('));
  // Connectivity: the ribbon must be discoverable at launch — muted rests as a visible compact pill (click = Talk), not collapsed hidden.
  assert.ok(ribbon.includes('PaintCompactMuted'), 'muted mode needs its own compact paint at pill height');
  assert.ok(ribbon.includes('Muted ribbon must show its resting pill'));
  assert.ok(ribbon.includes('new Size(CompactWidth, CompactHeight)'), 'muted target size must be the compact pill, not height 0');
  assert.ok(source.includes('PulseRibbon.SetState("muted"'), 'companion must show the resting pill at launch');
  assert.ok(source.includes('Phase("speaking", spoken)'));
  // Security invariant: Allow.Visible must be set before Phase() updates the floating approval ribbon.
  const approvalCase = source.slice(source.indexOf('case "approval":'), source.indexOf('case "reply":'));
  assert.ok(approvalCase.indexOf('Allow.Visible') < approvalCase.indexOf('Phase("permission required"'));
  assert.ok(ribbon.includes('FormatCountdown(long remainingMs)'));
  assert.ok(ribbon.includes('SetTimerChip(string label, long endsAtUnixMs)'));
  assert.ok(ribbon.includes('SetWakePhrase(string phrase)'));
  assert.ok(source.includes('if (!WantWake || Working || Quitting || SpeakingNow) return;'), "recognition must not start while either TTS path is speaking (#455)");
  assert.ok(source.includes('if (WantWake && !Working && !Quitting && !SpeakingNow)'), "completion restart must also respect loopback playback (#455)");
  assert.ok(source.includes('Window.Show(); Window.Activate();'));
});


test("audio level only represents fresh, attached active capture and rejects malformed native values", () => {
  const runtime = new DesktopRuntime();
  assert.equal(runtime.audio(30), false);
  runtime.attach(bridge()); assert.equal(runtime.audio(30), false);
  runtime.update({ mic: true });
  for (const level of [-1, 101, NaN, Infinity, "50", null]) assert.equal(runtime.audio(level), false);
  assert.equal(runtime.audio(30.2), true);
  assert.equal(runtime.snapshot().audioLevel, 30);
  assert.ok(runtime.snapshot().audioAgeMs >= 0);
  runtime.detach(); assert.equal(runtime.audio(50), false);
});


test("speech doctor refuses unsupported platforms without opening a microphone", { skip: process.platform === "win32" }, () => {
  assert.throws(() => execFileSync(process.execPath, [new URL("../scripts/desktop-doctor.js", import.meta.url).pathname], { encoding: "utf8", stdio: "pipe" }), /requires Windows/);
});


test("resident model drafts appear before final completion and clear after it",async()=>{
  let finish;
  const runtime=new DesktopRuntime({agent:async({onEvent})=>{
    onEvent({type:'delta',text:'Hello!'});
    await new Promise(resolve=>{finish=resolve;});
    return {text:'Hello! How are you?'};
  }}); runtime.attach(bridge());
  const pending=runtime.request('hi');
  assert.equal(runtime.snapshot().draft,'Hello!');assert.ok(runtime.snapshot().firstTextMs>=0);
  finish();assert.equal((await pending).text,'Hello! How are you?');
  assert.equal(runtime.snapshot().draft,'');
});


test('desktop persona commands work locally without native host or model inference',async()=>{
 let calls=0;
 const runtime=new DesktopRuntime({agent:async()=>{calls++;throw Error('must not call model');}});
 assert.match((await runtime.request('/persona save local-style Keep answers short.')).text,/Saved persona/);
 const result=await runtime.request('/persona use local-style');
 assert.equal(result.fastPath,true);assert.match(result.text,/now uses/);assert.equal(calls,0);
 await runtime.request('/persona use default');await runtime.request('/persona delete local-style');
});

test('desktop never reports COMPLETED/ready or speaks aloud when guard flags, denials, or contradictions occur', async () => {
  const native = bridge();
  let nextResult;
  const runtime = new DesktopRuntime({ agent: async () => nextResult });
  runtime.attach(native);

  // 1) Hallucinated action with zero tool calls (guard flagged)
  nextResult = {
    text: "I've sent the email.\n\n---\n🛡️ **Code check:** ...",
    trace: [],
    guard: [{ code: "action-without-evidence", message: 'the reply says "sent" but no tool ran' }],
    error: null,
  };
  const guarded = await runtime.request("email priya");
  assert.equal(guarded.ok, false);
  assert.equal(guarded.acted, false);
  assert.equal(runtime.snapshot().phase, "attention");
  assert.equal(runtime.snapshot().recent[0].ok, false);
  assert.equal(native.messages.at(-1).speak, false);

  // 2) Contradicted read-back
  nextResult = {
    text: "Wrote notes.txt",
    trace: [{ tool: "write_file", ok: true, verification: { status: "contradicted", detail: "missing" } }],
    guard: [],
    error: null,
  };
  const contradicted = await runtime.request("save notes.txt");
  assert.equal(contradicted.ok, false);
  assert.equal(contradicted.acted, false);
  assert.equal(runtime.snapshot().phase, "attention");

  // 3) Honest conversational reply where zero tools ran
  nextResult = { text: "Recursion is a function calling itself.", trace: [], guard: [], error: null };
  const conversational = await runtime.request("explain recursion");
  assert.equal(conversational.ok, true);
  assert.equal(conversational.acted, false);
  assert.equal(runtime.snapshot().phase, "ready");
  assert.equal(runtime.snapshot().acted, false);
  assert.equal(native.messages.at(-1).speak, true);

  // 4) Real verified tool execution
  nextResult = {
    text: "Added task.",
    trace: [{ tool: "add_task", ok: true, verification: { status: "verified", detail: "present" } }],
    guard: [],
    error: null,
  };
  const acted = await runtime.request("add task buy milk");
  assert.equal(acted.ok, true);
  assert.equal(acted.acted, true);
  assert.equal(runtime.snapshot().acted, true);
});


test("desktop supports custom wake phrase, pinned timer chip, and focus-safe dictation events", async () => {
  const native = bridge();
  const runtime = new DesktopRuntime();
  runtime.attach(native);

  assert.throws(() => runtime.setWakePhrase("allow"), /reserved|distinct/i);
  const wake = runtime.setWakePhrase("Hey Nova");
  assert.equal(wake.wakePhrase, "hey nova");
  assert.equal(wake.core, "nova");
  assert.ok(native.messages.some((m) => m.op === "set-wake" && m.phrase === "hey nova"));

  const timerReply = await runtime.request("set timer for 5 minutes for tea");
  assert.equal(timerReply.ok, true);
  assert.equal(timerReply.fastPath, true);
  assert.match(timerReply.text, /05:00/);
  assert.equal(runtime.snapshot().timers.length, 1);
  assert.ok(native.messages.some((m) => m.op === "timers" && m.items.length === 1));

  assert.equal(runtime.dictation({ status: "typed", text: "Hello team" }), true);
  assert.equal(runtime.snapshot().lastDictation.status, "typed");
  assert.equal(runtime.dictation({ status: "refused", text: "secret", detail: "password field" }), true);
  assert.equal(runtime.snapshot().lastDictation.text, "");
  // Hold-to-talk outcomes (#532): a pasted transcript is kept like a typed
  // one; a cancelled hold keeps no text at all.
  assert.equal(runtime.dictation({ status: "pasted", text: "Hold to talk works" }), true);
  assert.equal(runtime.snapshot().lastDictation.status, "pasted");
  assert.equal(runtime.snapshot().lastDictation.text, "Hold to talk works");
  assert.equal(runtime.dictation({ status: "cancelled", text: "draft that must not stick" }), true);
  assert.equal(runtime.snapshot().lastDictation.status, "cancelled");
  assert.equal(runtime.snapshot().lastDictation.text, "");
});

/* ── media / volume transport (laptop-01) ─────────────────────────────── */

test("media() without a companion rejects with a typed 503 so callers can degrade honestly", async () => {
  const runtime = new DesktopRuntime();
  await assert.rejects(
    () => runtime.media("mute"),
    (err) => err.status === 503 && /companion is not running/i.test(err.message),
  );
});

test("media() forwards only an enum and an integer over the bridge, omitting level when absent", async () => {
  const runtime = new DesktopRuntime();
  const b = bridge();
  runtime.attach(b);
  await runtime.media("volume_up");
  await runtime.media("set_volume", 30);
  assert.deepEqual(b.actions, [
    { action: "media", media: "volume_up" },
    { action: "media", media: "set_volume", level: 30 },
  ]);
});

test("Companion.cs implements the media allowlist natively, matching the JS wire protocol", () => {
  const cs = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  for (const action of ["volume_up", "volume_down", "set_volume", "mute", "unmute", "media_play_pause", "media_next", "media_previous"]) {
    assert.ok(cs.includes(`"${action}"`), `Companion.cs must allowlist ${action}`);
  }
  assert.ok(cs.includes("5CDF2C82-841E-4546-9722-0CF74078229A"), "IAudioEndpointVolume interop must be present");
  assert.ok(cs.includes('action == "media"'), "the action dispatcher must route media requests");
  assert.match(cs, /QuasnoozeAudio\.Control\(Value\(m, "media"\), Value\(m, "level"\)\)/);
  assert.match(cs, /never clamp/i);
  const companion = readFileSync(new URL("../src/windows-companion.js", import.meta.url), "utf8");
  assert.match(companion, /media: intent\.media, level: intent\.level/, "the bridge must forward the media fields");
});

test("a native request carries the five-stage clock, so its turn records every key", async () => {
  // Issue #173: the browser surface already records the waterfall; the native
  // one must too — an all-null stages object plus the request's anchor, so the
  // mark the agent owns (firstTokenMs) has something to count from and the
  // other four are explicit missing rather than an absent block.
  let received = null;
  const runtime = new DesktopRuntime({ agent: async (options) => { received = options; return { text: "ok" }; } });
  runtime.attach(bridge());
  await runtime.request("a complex request");
  assert.ok(received, "the agent was not called with the request");
  const { STAGES } = await import("../src/telemetry.js");
  assert.deepEqual(Object.keys(received.stages), [...STAGES], "all five stage keys travel with the turn");
  for (const stage of STAGES) {
    assert.equal(received.stages[stage], null, `${stage} must be null until something measures it, never 0`);
  }
  assert.ok(Number.isFinite(received.stageAnchor), "the anchor is what firstTokenMs is measured from");
});

test("the packaged launcher requests desktop mode and npm ships every native build source", () => {
  // scripts/desktop.js sets both variables before importing src/index.js;
  // the packaged Quasnooze.exe launcher must reach the same state, or
  // src/index.js never starts the companion and config binds 0.0.0.0
  // with an empty auth key.
  const launcher = readFileSync(new URL("../desktop/QuasnoozeLauncher.cs", import.meta.url), "utf8");
  assert.ok(launcher.includes('EnvironmentVariables["QUASNOOZE_DESKTOP"] = "1"'), "launcher must set QUASNOOZE_DESKTOP=1");
  assert.ok(launcher.includes('EnvironmentVariables["PINCH_DESKTOP"] = "1"'), "launcher must set PINCH_DESKTOP=1 (legacy alias config still reads)");
  assert.ok(launcher.includes('Environment.GetEnvironmentVariable("PINCH_KEY")'), "launcher must respect an operator-provided PINCH_KEY instead of clobbering it");

  // Every source the Windows build scripts compile or stage must be in the
  // npm `files` allowlist, or a package-based build cannot compile the
  // companion (windows.ps1 compiles PulseBar.cs; the installer build
  // compiles QuasnoozeLauncher.cs and embeds quasnooze.ico).
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const shipped = new Set(pkg.files);
  const windowsPs1 = readFileSync(new URL("../desktop/windows.ps1", import.meta.url), "utf8");
  const buildScript = readFileSync(new URL("../scripts/build-windows-installer.ps1", import.meta.url), "utf8");
  const required = new Set();
  for (const [, name] of windowsPs1.matchAll(/Join-Path \$PSScriptRoot '([^']+)'/g)) required.add(name);
  for (const [, name] of buildScript.matchAll(/desktop\\([\w.\-]+)/g)) required.add(name);
  assert.ok(required.has("PulseBar.cs") && required.has("QuasnoozeLauncher.cs"), "test setup: build scripts must name the native sources");
  for (const name of required) {
    assert.ok(shipped.has(`desktop/${name}`), `package.json files must ship desktop/${name} (required by the Windows build)`);
  }
});

// Issue #421: the Signal Ribbon must follow the monitor under the pointer, not the primary display.
test("signal ribbon is placed on the monitor under the pointer, not PrimaryScreen", () => {
  const ribbonSrc = readFileSync(new URL("../desktop/PulseBar.cs", import.meta.url), "utf8");
  assert.ok(!ribbonSrc.includes("Screen.PrimaryScreen"), "Signal Ribbon must not place itself on Screen.PrimaryScreen");
  assert.ok(ribbonSrc.includes("Screen.FromPoint(Cursor.Position).WorkingArea"), "Signal Ribbon must use the working area of the monitor containing the pointer");
  assert.ok(ribbonSrc.includes("RibbonLogic.PlaceOnArea(area, clampedW, clampedH)"), "ApplyBounds must position the ribbon with the pure RibbonLogic.PlaceOnArea helper");
  assert.match(ribbonSrc, /public static Point PlaceOnArea\(Rectangle area, int w, int h\)[\s\S]*?x = Math\.Max\(area\.Left, Math\.Min\(x, area\.Right - clampedW\)\);/, "PlaceOnArea must clamp x inside the working area");
  assert.match(ribbonSrc, /y = Math\.Max\(area\.Top, Math\.Min\(y, area\.Bottom - clampedH\)\);/, "PlaceOnArea must also clamp y inside the working area");
});

test("desktop install is one command and the ribbon falls back to silent typing when voice is down", () => {
  const bin = readFileSync(new URL("../bin/quasnooze.js", import.meta.url), "utf8");
  assert.ok(bin.includes('case "install":'), "CLI must expose `quasnooze install`");
  assert.ok(bin.includes('run("scripts/install-desktop.js", rest)'), "install must dispatch to scripts/install-desktop.js");
  const installer = readFileSync(new URL("../scripts/install-desktop.js", import.meta.url), "utf8");
  assert.match(installer, /"-ShortcutDir", "Desktop"/);
  assert.match(installer, /"-ShortcutDir", "StartMenu"/);
  assert.match(installer, /"-Stable", "-CheckOnly"/, "install must warm the stable compile cache at install time");
  const windowsPs1 = readFileSync(new URL("../desktop/windows.ps1", import.meta.url), "utf8");
  assert.match(windowsPs1, /\[switch\]\$Stable/, "windows.ps1 must accept -Stable for the cached compile");
  assert.match(windowsPs1, /QuasnoozeCompanion\.dll/, "stable compile must target a fixed cache path");
  assert.match(windowsPs1, /\$useCache/, "stable compile must skip csc when the source stamp matches");
  const startupPs1 = readFileSync(new URL("../desktop/startup.ps1", import.meta.url), "utf8");
  assert.match(startupPs1, /\[string\]\$ShortcutDir/, "startup.ps1 must accept a shortcut directory");
  assert.match(startupPs1, /GetFolderPath\('DesktopDirectory'\)/);
  const ribbon = readFileSync(new URL("../desktop/PulseBar.cs", import.meta.url), "utf8");
  assert.ok(ribbon.includes('MapPhase("voice unavailable") != RibbonMode.Muted'), "voice-down must rest as the silent pill, not a loud alert");
  assert.ok(ribbon.includes("TYPE A COMMAND"), "resting pill must invite typing when voice is down");
  assert.ok(ribbon.includes("hoverPulse"), "voice-down pill pulses gently on hover only");
  const companion = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  assert.ok(companion.includes("static void Summon()"), "native summon-to-type must exist");
  assert.ok(companion.includes("Window.Hotkey = () => ShowChat();"), "Ctrl+Alt+P must open native chat");
  assert.ok(companion.includes("pulseRibbon.OnPrimaryClick = () => ShowChat();"), "pill click must open native chat");
});

test("phase 22 slice: one tray owner, native history, configurable summon, precompiled companion", () => {
  assert.deepEqual(parseSummonKey(""), { modifiers: 0x0003, key: "P", label: "Ctrl+Alt+P" });
  assert.deepEqual(parseSummonKey("ctrl+alt+k"), { modifiers: 0x0003, key: "K", label: "Ctrl+Alt+K" });
  assert.deepEqual(parseSummonKey("Win+Shift+F5"), { modifiers: 0x000c, key: "F5", label: "Win+Shift+F5" });
  assert.deepEqual(parseSummonKey("bogus++"), { modifiers: 0x0003, key: "P", label: "Ctrl+Alt+P" });
  assert.deepEqual(parseSummonKey("Ctrl+Alt+P+K"), { modifiers: 0x0003, key: "P", label: "Ctrl+Alt+P" });
  const companion = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  assert.ok(companion.includes("launcherOwnsTray"), "companion must defer its tray icon to the launcher when packaged");
  assert.ok(companion.includes("static ListBox History"), "native widget must carry conversation history");
  assert.ok(companion.includes("static Keys SummonVk()"), "summon shortcut must be configurable");
  assert.ok(companion.includes('case "summon": Summon(); break;'), "summon op must open the native conversation");
  const launcher = readFileSync(new URL("../desktop/QuasnoozeLauncher.cs", import.meta.url), "utf8");
  assert.ok(launcher.includes("SummonAssistant"), "launcher must summon the native assistant on tray/second launch instead of opening a browser");
  assert.ok(launcher.includes("x-quasnooze-key"), "launcher summon must authenticate with the desktop key");
  const windowsPs1 = readFileSync(new URL("../desktop/windows.ps1", import.meta.url), "utf8");
  assert.match(windowsPs1, /\$prebuiltDll/, "stable launch must prefer the precompiled companion shipped in the stage");
  const desktopJs = readFileSync(new URL("../src/desktop.js", import.meta.url), "utf8");
  assert.ok(desktopJs.includes('"summon"'), "desktop control must allow summon");
});

test("deck opens the compact native chat window; browser dashboard stays an explicit tray choice", () => {
  const companion = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  assert.ok(companion.includes("static void ShowChat()"), "native chat window must exist");
  assert.ok(companion.includes('ButtonAt("Deck", 367, 296, 68, ShowChat)'), "widget Deck must open native chat, not the browser");
  assert.ok(companion.includes("pulseRibbon.OnDeckClick = () => ShowChat();"), "ribbon deck chip must open native chat");
  assert.ok(companion.includes('"Full dashboard (browser)"'), "browser dashboard must remain an explicit tray choice");
  assert.ok(companion.includes("static bool SendCommand(string raw)"), "native chat must reuse the shared command path");
  assert.ok(companion.includes("HistoryLines"), "widget and chat must share one history");
  const ribbon = readFileSync(new URL("../desktop/PulseBar.cs", import.meta.url), "utf8");
  assert.ok(!ribbon.includes("w - 62") && !ribbon.includes("rightEdge - 34"), "pill text must get the wider rect (no truncation)");
});

test("manual stop cancels speech and settles the ribbon instead of leaving it stuck in SPEAKING", () => {
  const companion = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  assert.ok(companion.includes("static void StopSpeaking()"), "UI-settling stop must exist");
  assert.ok(companion.includes("Action stopVoice = () => StopSpeaking();"), "widget/ribbon stop must settle UI state");
  assert.ok(companion.includes('case "stop-voice": StopSpeaking(); break;'), "backend stop-voice must settle UI state");
  assert.ok(companion.includes("stop.Click += (s, e) => StopSpeaking();"), "chat Stop must settle UI state");
});

test("phase 22.1: click opens chat (never mic), native settings + voice modes, launcher tray is native-first", () => {
  const companion = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  assert.ok(!companion.includes("SummonOrListen"), "click/hotkey must never implicitly start listening");
  assert.ok(companion.includes("pulseRibbon.OnPrimaryClick = () => ShowChat();"), "pill click opens native chat");
  assert.ok(companion.includes("Window.Hotkey = () => ShowChat();"), "summon shortcut opens native chat");
  assert.ok(companion.includes("static void ShowSettings()"), "native settings window must exist");
  assert.ok(companion.includes('SetVoiceMode("hands-free")'), "hands-free opt-in must be a settings choice");
  assert.ok(companion.includes("voice-mode.txt"), "voice mode must persist");
  assert.ok(companion.includes('case "chat": ShowChat(); break;'), "chat op must open native chat");
  assert.ok(companion.includes("static void ClearHistory()"), "new conversation must clear native history");
  assert.ok(companion.includes("chat-history.log"), "history must persist across restarts");
  assert.ok(companion.includes("AttachFileToChat"), "chat must offer native file attachment");
  assert.ok(companion.includes("SetChatDraft"), "streaming drafts must surface in native chat");
  const launcher = readFileSync(new URL("../desktop/QuasnoozeLauncher.cs", import.meta.url), "utf8");
  assert.ok(launcher.includes('SendControl("chat")'), "launcher tray must route to native chat");
  assert.ok(launcher.includes('"Advanced dashboard (browser)"'), "browser must be one explicit advanced tray entry");
  assert.ok(!launcher.includes("Voice Calibration"), "launcher must not open browser voice pages");
  assert.ok(!launcher.includes("if (!noBrowser) OpenBrowser(startUrl)"), "first launch must not auto-open a browser");
  const installer = readFileSync(new URL("../scripts/install-desktop.js", import.meta.url), "utf8");
  assert.ok(installer.includes('!args.includes("--autostart")'), "autostart must be explicit opt-in like the packaged installer");
});

test("desktop control ops for chat/settings/new-chat reach the native companion", () => {
  const runtime = new DesktopRuntime();
  const native = bridge();
  runtime.attach(native);
  for (const op of ["chat", "settings", "new-chat"]) {
    runtime.control(op);
    assert.ok(native.messages.some((m) => m.op === op), `control ${op} must be sent to the companion`);
  }
});

test("hands-free computer-only mode is local, approval-gated and single-use", () => {
  const companion = readFileSync(new URL("../desktop/Companion.cs", import.meta.url), "utf8");
  assert.ok(companion.includes('"Computer only"'), "native window must expose the Computer only mode");
  assert.ok(companion.includes("static bool BeginComputer(string input, bool spoken, float confidence)"), "computer route must be a dedicated gate inside the companion");
  assert.ok(companion.includes('case "local_command":'), "bounded local_command op must exist");
  assert.ok(companion.includes("ComputerUsed = true;"), "each nonce must be single-use");
  assert.ok(companion.includes("MessageBoxDefaultButton.Button2"), "approvals must default to No");
  const bridge = readFileSync(new URL("../src/windows-companion.js", import.meta.url), "utf8");
  assert.ok(bridge.includes('event.type === "computer"'), "bridge must route computer events to the local handler");
  assert.ok(bridge.includes("handlingComputerCommand"), "bridge must suppress concurrent duplicates");
  assert.ok(companion.includes('"Use local AI"'), "resident window must expose the Local AI toggle");
  assert.ok(companion.includes("static bool BeginAnswer(string input, bool voice, float confidence)"), "AI questions must route through a dedicated gate");
  assert.ok(companion.includes('case "ask_local"') === false && companion.includes('"ask_local"'), "companion must emit ask_local to the bridge");
  assert.ok(companion.includes("CancelLocal()"), "reply/working/approval paths must cancel pending local answers");
  assert.ok(bridge.includes("local-answers.js"), "bridge must load the local answer engine");
  assert.ok(bridge.includes('event.type === "ask_local"'), "bridge must route ask_local events to Ollama");
  assert.ok(bridge.includes("AbortSignal.timeout(240000)"), "local answers must carry the four-minute overall timeout");
});
