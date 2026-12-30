/**
 * voice/local-stt.js — on-device streaming STT as a local child process
 * (issue #181, ear-01): whisper.cpp or sherpa-onnx, user-installed, never
 * bundled (no weights, binaries or npm packages in this repo). Detection is
 * a filesystem probe; absence is a typed refusal with fallback intact.
 *
 * Plugs into the stream contract (stream.js) via its injectable `send`:
 * ordered partial/final events, bounds, cancellation, backpressure — all
 * unchanged; only the transport differs. A CLI recogniser is stateless, so
 * this send accumulates PCM16 across frames, re-runs the engine over the
 * audio so far at the partial cadence (200 ms of audio by default), and runs
 * it once more over the complete utterance for the final — the same engine
 * over the same audio as the whole-clip path, so streaming cannot regress
 * WER; partials are previews and never reach the final text.
 *
 * Zero network, structurally: no HTTP client is imported and the send
 * ignores the fetch/target it is handed. Audio touches disk once per engine
 * run — a WAV under the OS temp dir, deleted immediately after. Frames must
 * be `audio/wav` or `audio/L16`; anything else (e.g. MediaRecorder's WebM)
 * is refused with a typed code, never silently converted or remotely retried.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { VoiceStreamError, VOICE_STREAM_CODES, cleanTranscript, createTranscriptStream, createStablePrefixTracker } from "./stream.js";

export { createStablePrefixTracker };

export const LOCAL_STT_CODES = Object.freeze({
  BINARY_MISSING: "LOCAL_STT_BINARY_MISSING",
  MODEL_MISSING: "LOCAL_STT_MODEL_MISSING",
  UNSUPPORTED_ENGINE: "LOCAL_STT_UNSUPPORTED_ENGINE",
  UNSUPPORTED_AUDIO: "LOCAL_STT_UNSUPPORTED_AUDIO",
  ENGINE_FAILED: "LOCAL_STT_ENGINE_FAILED",
  TIMEOUT: "LOCAL_STT_TIMEOUT",
  TOO_LONG: "LOCAL_STT_TOO_LONG",
});

export const LOCAL_STT_DEFAULTS = Object.freeze({
  partialMs: 200,
  sampleRate: 16000,
  timeoutMs: 5_000,
  maxAudioMs: 300_000,
});

/** Engine catalogue. Binaries are looked up on PATH (or an explicit path); models are the user's files. */
export const LOCAL_STT_ENGINES = Object.freeze({
  "whisper-cpp-cli": Object.freeze({
    id: "whisper-cpp-cli",
    label: "whisper.cpp (CLI)",
    binaries: Object.freeze(["whisper-cli", "whisper"]),
    modelKind: "file",
    modelHint: "a ggml model file",
    installHint: "Build whisper.cpp, put `whisper-cli` on PATH, download a ggml model.",
    configHint: "Set QUASNOOZE_LOCAL_STT_ENGINE=whisper-cpp-cli and QUASNOOZE_LOCAL_STT_MODEL=/path/to/ggml.bin.",
  }),
  "sherpa-onnx-cli": Object.freeze({
    id: "sherpa-onnx-cli",
    label: "sherpa-onnx (CLI)",
    binaries: Object.freeze(["sherpa-onnx-offline"]),
    modelKind: "directory",
    modelHint: "a model directory (tokens.txt + encoder/decoder/joiner .onnx)",
    installHint: "Install sherpa-onnx, put `sherpa-onnx-offline` on PATH, get a model pack.",
    configHint: "Set QUASNOOZE_LOCAL_STT_ENGINE=sherpa-onnx-cli and QUASNOOZE_LOCAL_STT_MODEL=/path/to/model-dir.",
  }),
});

const err = (code, message) => new VoiceStreamError(code, message);

/* ─────────────────────────── detection (never throws, never spawns) ─────────────────────────── */

function isExecutableFile(path, platform) {
  try {
    if (!statSync(path).isFile()) return false;
  } catch {
    return false;
  }
  if (platform === "win32") return true; // X_OK is not meaningful for .exe/.cmd shims
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Find a binary by explicit path or PATH lookup. Filesystem only — no shell is ever involved. */
export function findBinary(nameOrPath, { env = process.env, platform = process.platform } = {}) {
  const candidate = String(nameOrPath ?? "").trim();
  if (!candidate) return null;
  if (/[/\\]/.test(candidate)) {
    return isExecutableFile(candidate, platform) ? candidate : null;
  }
  const extensions = platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  const dirs = String(env.PATH || "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  for (const dir of dirs) {
    for (const ext of extensions) {
      const full = join(dir, candidate + ext);
      if (isExecutableFile(full, platform)) return full;
    }
  }
  return null;
}

function sherpaFilesIn(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const pick = (re) => {
    const hit = names.filter((n) => re.test(n) && !n.endsWith(".data")).sort()[0];
    return hit ? join(dir, hit) : null;
  };
  const files = {
    tokens: pick(/^tokens\.txt$/i),
    encoder: pick(/encoder.*\.onnx$/i),
    decoder: pick(/decoder.*\.onnx$/i),
    joiner: pick(/joiner.*\.onnx$/i),
  };
  return Object.values(files).every(Boolean) ? files : null;
}

/** Detect a configured engine. Never throws, never spawns: a missing binary is a fast typed refusal, never a hang. */
export function detectLocalEngine({ engine = "", binary = null, model = null, env = process.env, platform = process.platform } = {}) {
  const id = String(engine || "").trim().toLowerCase();
  const base = { engine: id || null, binaryPath: null, modelPath: null, sherpaFiles: null };
  if (!id) {
    return Object.freeze({
      ...base, available: false, reason: "unconfigured", code: null,
      detail: "No on-device STT engine selected (QUASNOOZE_LOCAL_STT_ENGINE unset); nothing is recorded until you set one.",
    });
  }
  const spec = LOCAL_STT_ENGINES[id];
  if (!spec) {
    return Object.freeze({
      ...base, available: false, reason: "unsupported-engine", code: LOCAL_STT_CODES.UNSUPPORTED_ENGINE,
      detail: `Unknown local STT engine "${id}". Supported: ${Object.keys(LOCAL_STT_ENGINES).join(", ")}.`,
    });
  }
  const binaryPath = binary
    ? findBinary(binary, { env, platform })
    : spec.binaries.map((name) => findBinary(name, { env, platform })).find(Boolean) || null;
  if (!binaryPath) {
    return Object.freeze({
      ...base, available: false, reason: "binary-missing", code: LOCAL_STT_CODES.BINARY_MISSING,
      detail: `${spec.label} binary not found (looked for ${spec.binaries.join(", ")} on PATH${binary ? ` and at "${binary}"` : ""}). ${spec.installHint} ${spec.configHint}`,
    });
  }
  const modelPath = String(model || "").trim() || null;
  if (!modelPath) {
    return Object.freeze({
      ...base, binaryPath, available: false, reason: "model-missing", code: LOCAL_STT_CODES.MODEL_MISSING,
      detail: `${spec.label} was found at ${binaryPath}, but no model is configured. ${spec.configHint} Expected: ${spec.modelHint}.`,
    });
  }
  if (spec.modelKind === "file") {
    let ok = false;
    try { ok = statSync(modelPath).isFile(); } catch { ok = false; }
    if (!ok) {
      return Object.freeze({
        ...base, binaryPath, available: false, reason: "model-missing", code: LOCAL_STT_CODES.MODEL_MISSING,
        detail: `Configured model "${modelPath}" is not a readable file. Expected: ${spec.modelHint}. ${spec.configHint}`,
      });
    }
    return Object.freeze({ ...base, binaryPath, modelPath, available: true, reason: null, code: null, detail: `${spec.label} ready at ${binaryPath}.` });
  }
  const sherpaFiles = sherpaFilesIn(modelPath);
  if (!sherpaFiles) {
    return Object.freeze({
      ...base, binaryPath, available: false, reason: "model-missing", code: LOCAL_STT_CODES.MODEL_MISSING,
      detail: `Model directory "${modelPath}" lacks tokens.txt or encoder/decoder/joiner .onnx files. Expected: ${spec.modelHint}. ${spec.configHint}`,
    });
  }
  return Object.freeze({ ...base, binaryPath, modelPath, sherpaFiles: Object.freeze(sherpaFiles), available: true, reason: null, code: null, detail: `${spec.label} ready at ${binaryPath}.` });
}

/** Capability decision mirroring resolveStream: availability is a reasoned answer, never an exception. */
export function resolveLocalStream({ enabled = false, engine = "", binary = null, model = null, env = process.env, platform = process.platform } = {}) {
  if (!enabled) {
    return Object.freeze({
      available: false, reason: "disabled", code: null, transport: "process",
      detail: "On-device process STT is off (no QUASNOOZE_LOCAL_STT_ENGINE); the HTTP/buffered path or typing is used, never the browser recogniser.",
    });
  }
  const detected = detectLocalEngine({ engine, binary, model, env, platform });
  if (!detected.available) {
    return Object.freeze({
      available: false, reason: detected.reason, code: detected.code, transport: "process",
      engine: detected.engine, detail: detected.detail,
    });
  }
  return Object.freeze({
    available: true, transport: "process", localOnly: true,
    engine: detected.engine, binaryPath: detected.binaryPath, modelPath: detected.modelPath,
    sherpaFiles: detected.sherpaFiles, detail: detected.detail,
  });
}

/** Doctor line for the local engine, in the `[status, message]` shape checkVoice uses. */
export function localEngineDoctorLine({ engine = "", binary = null, model = null, env = process.env, platform = process.platform } = {}) {
  if (!String(engine || "").trim()) {
    return ["skip", "voice: no on-device STT engine configured — optional; the WHISPER_URL path is separate"];
  }
  const detected = detectLocalEngine({ engine, binary, model, env, platform });
  if (detected.available) {
    return ["ok", `voice: on-device STT ${detected.engine} detected at ${detected.binaryPath} (model ${detected.modelPath}); zero network calls`];
  }
  return ["warn", `voice: ${detected.detail}`];
}

/* ─────────────────────────── WAV / PCM handling ─────────────────────────── */

/** Encode raw PCM16-LE mono as a WAV file. The only disk format the CLI engines are fed. */
export function encodeWavPcm16(pcm, { sampleRate = LOCAL_STT_DEFAULTS.sampleRate } = {}) {
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm);
  const body = data.length % 2 ? data.subarray(0, data.length - 1) : data;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + body.length, 4);
  header.write("WAVE", 8, "latin1");
  header.write("fmt ", 12, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(body.length, 40);
  return Buffer.concat([header, body]);
}

/** Decode RIFF/WAVE PCM16 to mono. Refuses anything else typed — a misread format must never pose as silence. */
export function decodeWavPcm16(buffer) {
  const refuse = (why) => { throw err(LOCAL_STT_CODES.UNSUPPORTED_AUDIO, `Unsupported WAV audio: ${why}. Only PCM16 WAV is accepted.`); };
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  if (buf.length < 44 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") refuse("not a RIFF/WAVE file");
  let format = null;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  let dataStart = -1;
  let dataEnd = -1;
  for (let off = 12; off + 8 <= buf.length;) {
    const id = buf.toString("latin1", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= buf.length) {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === "data") {
      dataStart = body;
      dataEnd = Math.min(buf.length, body + size);
      break;
    }
    off = body + size + (size % 2);
  }
  if (format !== 1 || bits !== 16 || !channels || !sampleRate) refuse(`expected PCM16, got ${format}/${bits}bit/${channels}ch`);
  if (dataStart < 0 || dataEnd <= dataStart) refuse("no audio data chunk");
  const frameBytes = 2 * channels;
  const frames = Math.floor((dataEnd - dataStart) / frameBytes);
  if (channels === 1) {
    return Object.freeze({ pcm: buf.subarray(dataStart, dataStart + frames * 2), sampleRate, channels: 1 });
  }
  const mono = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i += 1) buf.copy(mono, i * 2, dataStart + i * frameBytes, dataStart + i * frameBytes + 2);
  return Object.freeze({ pcm: mono, sampleRate, channels: 1 });
}

export const pcmDurationMs = (byteLength, sampleRate) =>
  Math.round((Math.max(0, byteLength) / 2 / Math.max(1, sampleRate)) * 1000);

/* ─────────────────────────── engine execution ─────────────────────────── */

function runProcess(binary, args, { timeoutMs, signal, env, spawnImpl }) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    let child;
    try {
      child = spawnImpl(binary, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...(env || {}) }, windowsHide: true });
    } catch (spawnError) {
      finish(rejectPromise, err(LOCAL_STT_CODES.ENGINE_FAILED, `Could not launch ${binary}: ${spawnError?.message || spawnError}`));
      return;
    }
    const stdout = [];
    let stdoutBytes = 0;
    const stderrTail = [];
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      finish(rejectPromise, err(LOCAL_STT_CODES.TIMEOUT, `The local recogniser did not finish within ${timeoutMs} ms; the process was killed.`));
    }, Math.max(50, timeoutMs));
    timer.unref?.();
    const onAbort = () => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      finish(rejectPromise, err(VOICE_STREAM_CODES.CANCELLED, "Cancelled; the recogniser was stopped."));
    };
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > 1_000_000) {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
        finish(rejectPromise, err(LOCAL_STT_CODES.ENGINE_FAILED, "The local recogniser produced over 1 MB of output; refusing it."));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderrTail.push(chunk.toString("utf8"));
      if (stderrTail.length > 8) stderrTail.shift();
    });
    child.on("error", (spawnError) => {
      finish(rejectPromise, spawnError?.code === "ENOENT"
        ? err(LOCAL_STT_CODES.BINARY_MISSING, `The local recogniser binary "${binary}" could not be launched (not found); fix QUASNOOZE_LOCAL_STT_BINARY.`)
        : err(LOCAL_STT_CODES.ENGINE_FAILED, `Could not launch ${binary}: ${spawnError?.message || spawnError}`));
    });
    child.on("close", (code) => {
      const out = Buffer.concat(stdout).toString("utf8");
      if (code !== 0) {
        finish(rejectPromise, err(LOCAL_STT_CODES.ENGINE_FAILED,
          `The local recogniser (${binary}) exited with code ${code}. ${stderrTail.join("").replace(/\s+/g, " ").trim().slice(-200)}`.trim()));
        return;
      }
      finish(resolvePromise, out);
    });
  });
}

function whisperTextFromJson(prefix) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(`${prefix}.json`, "utf8"));
  } catch {
    return null;
  }
  const segments = Array.isArray(parsed?.transcription) ? parsed.transcription : [];
  const text = segments.map((s) => (typeof s?.text === "string" ? s.text : "")).join("");
  return text || null;
}

function sherpaTextFromStdout(stdout) {
  const lines = String(stdout || "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (typeof parsed?.text === "string") return parsed.text;
    } catch { /* keep scanning upwards */ }
  }
  return null;
}

/** Run the detected engine once over one WAV file; "" when it heard nothing. */
export async function runLocalEngine(detected, wavPath, { timeoutMs = LOCAL_STT_DEFAULTS.timeoutMs, signal, lang = "", env, spawnImpl = spawn } = {}) {
  if (!detected?.available) {
    throw err(detected?.code || LOCAL_STT_CODES.BINARY_MISSING, detected?.detail || "No local STT engine is configured.");
  }
  const dir = dirname(wavPath);
  if (detected.engine === "whisper-cpp-cli") {
    const prefix = join(dir, "out");
    const args = [detected.binaryPath, "-m", detected.modelPath, "-f", wavPath, "-oj", "-of", prefix, "-nt", "-np"];
    if (lang) args.push("-l", String(lang).slice(0, 16));
    await runProcess(args[0], args.slice(1), { timeoutMs, signal, env, spawnImpl });
    return cleanTranscript(whisperTextFromJson(prefix) || "");
  }
  const f = detected.sherpaFiles;
  const args = [
    `--tokens=${f.tokens}`, `--encoder=${f.encoder}`, `--decoder=${f.decoder}`, `--joiner=${f.joiner}`,
    ...(lang ? [`--language=${String(lang).slice(0, 16)}`] : []),
    wavPath,
  ];
  const stdout = await runProcess(detected.binaryPath, args, { timeoutMs, signal, env, spawnImpl });
  return cleanTranscript(sherpaTextFromStdout(stdout) || "");
}

/** Transcribe one complete PCM16 buffer with the detected engine (the whole-clip operation). */
export async function transcribeLocalAudio(pcm, detected, { sampleRate = LOCAL_STT_DEFAULTS.sampleRate, timeoutMs = LOCAL_STT_DEFAULTS.timeoutMs, signal, lang = "", env, spawnImpl = spawn, tmpDir = tmpdir() } = {}) {
  const dir = mkdtempSync(join(tmpDir, "quasnooze-stt-"));
  try {
    const wavPath = join(dir, "clip.wav");
    writeFileSync(wavPath, encodeWavPcm16(pcm, { sampleRate }));
    return await runLocalEngine(detected, wavPath, { timeoutMs, signal, lang, env, spawnImpl });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/* ─────────────────────────── the streaming send ─────────────────────────── */

/**
 * Stateful `send` for createTranscriptStream: accumulates PCM16 across frames,
 * re-runs the engine at the partial cadence. URL/fetch are ignored on purpose
 * — this transport has no network surface. One closure per utterance.
 */
export function createLocalProcessSend(detected, {
  partialMs = LOCAL_STT_DEFAULTS.partialMs,
  sampleRate = LOCAL_STT_DEFAULTS.sampleRate,
  maxAudioMs = LOCAL_STT_DEFAULTS.maxAudioMs,
  lang = "",
  env,
  spawnImpl = spawn,
  tmpDir = tmpdir(),
} = {}) {
  const chunks = [];
  let totalBytes = 0;
  let lockedRate = null;
  let sawFormat = null;
  // Cadence is decided synchronously at queue time: frames arrive faster than
  // runs complete, so gating on the last *completed* run would re-launch per frame.
  let lastQueuedAudioMs = -1;
  let lastText = "";
  let chain = Promise.resolve();

  const queueRun = (run) => {
    const task = chain.then(run, run);
    chain = task.then(() => {}, () => {});
    return task;
  };

  return async function localProcessSend(_target, frame, { timeoutMs = LOCAL_STT_DEFAULTS.timeoutMs, signal } = {}) {
    // Decode outside the queue so a format refusal fails fast and in order.
    let pcm;
    let rate;
    if (frame.mime === "audio/wav" || frame.mime === "audio/x-wav") {
      const decoded = decodeWavPcm16(frame.audio);
      pcm = decoded.pcm;
      rate = decoded.sampleRate;
    } else if (frame.mime === "audio/L16" || frame.mime === "audio/pcm") {
      pcm = Buffer.from(frame.audio);
      rate = sampleRate;
    } else {
      throw err(LOCAL_STT_CODES.UNSUPPORTED_AUDIO,
        `The on-device recogniser accepts audio/wav or audio/L16 frames; it received "${frame.mime}". Convert the capture to WAV/PCM first (a CLI engine cannot decode WebM).`);
    }
    const formatKey = `${frame.mime}|${rate}`;
    if (sawFormat === null) sawFormat = formatKey;
    if (formatKey !== sawFormat) {
      throw err(LOCAL_STT_CODES.UNSUPPORTED_AUDIO, `Audio format changed mid-utterance (${sawFormat} → ${formatKey}); refusing to mix formats in one stream.`);
    }
    if (lockedRate === null) lockedRate = rate;
    const body = pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm;
    chunks.push(Buffer.from(body));
    totalBytes += body.length;
    const audioMs = pcmDurationMs(totalBytes, lockedRate);

    if (!frame.final && audioMs - lastQueuedAudioMs < partialMs) {
      return lastText; // cadence gate: the previous hypothesis still stands
    }
    if (audioMs > maxAudioMs) {
      throw err(LOCAL_STT_CODES.TOO_LONG, `This utterance exceeds ${maxAudioMs} ms of audio; the on-device buffer is bounded — split it into shorter utterances.`);
    }
    lastQueuedAudioMs = audioMs;
    const snapshot = Buffer.concat(chunks, totalBytes);
    return queueRun(async () => {
      const text = await transcribeLocalAudio(snapshot, detected, { sampleRate: lockedRate, timeoutMs, signal, lang, env, spawnImpl, tmpDir });
      lastText = text;
      if (frame.final && !text) {
        throw err(LOCAL_STT_CODES.ENGINE_FAILED, "The local recogniser returned no transcript.");
      }
      return text;
    });
  };
}

/** One complete utterance through the local engine; same shape as transcribeStream. */
export async function transcribeLocalStream({
  detected,
  frames = [],
  finalAt = null,
  signal,
  limits,
  partialMs = LOCAL_STT_DEFAULTS.partialMs,
  sampleRate = LOCAL_STT_DEFAULTS.sampleRate,
  lang = "",
  env,
  spawnImpl = spawn,
  tmpDir = tmpdir(),
} = {}) {
  const send = createLocalProcessSend(detected, { partialMs, sampleRate, lang, env, spawnImpl, tmpDir });
  const stream = createTranscriptStream({ send, signal, ...(limits ? { limits } : {}) });
  const collected = [];
  const consumer = (async () => {
    for await (const event of stream.events()) collected.push(event);
  })();
  const list = Array.isArray(frames) ? frames : [];
  const lastIndex = finalAt === null ? list.length - 1 : finalAt;
  for (let i = 0; i < list.length; i += 1) {
    if (signal?.aborted) { stream.cancel("aborted"); break; }
    const result = await stream.push({ ...list[i], final: i === lastIndex });
    if (!result.accepted && result.reason === "cancelled") break;
    if (!result.accepted && result.reason === "backpressure") {
      if (stream.finished) break;
      await stream.waitForCapacity();
      if (signal?.aborted) { stream.cancel("aborted"); break; }
      if (stream.finished) break;
      i -= 1;
      continue;
    }
    if (!result.accepted) break;
  }
  stream.finish();
  await consumer;
  const final = collected.find((event) => event.type === "final");
  const cancelled = collected.some((event) => event.type === "cancelled");
  const failure = collected.find((event) => event.type === "failed") || null;
  return Object.freeze({
    events: Object.freeze(collected),
    text: final ? final.text : null,
    cancelled,
    failure,
  });
}
