/**
 * Explicitly opt-in microphone analysis. No recording, upload, playback or recognition.
 * Call startAudioAnalysis() directly from a user gesture on HTTPS or loopback HTTP.
 * The caller owns the returned session and MUST call stop() on mute/unmount.
 */
import {
  CONDITIONING_CONSTRAINTS, createConditioner, describeConstraintState,
  planConditioning, buildConditioningGraph,
} from "./audio-conditioning.js";

export async function startAudioAnalysis({ fftSize = 1024, deviceId, constraints, conditioning = true, signal, onEnded } = {}) {
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone analysis needs HTTPS or a trustworthy loopback origin and a browser with Web Audio support.");
  }
  const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContextClass) throw new Error("This browser does not support Web Audio analysis.");
  if (![512, 1024, 2048, 4096].includes(fftSize)) throw new RangeError("fftSize must be 512, 1024, 2048 or 4096.");
  let stream, context, source, analyser, stopped = false;
  let graph = null, conditioner = null, lastSampleAt = 0;
  const wanted = {
    noiseSuppression: true, autoGainControl: true, echoCancellation: true,
    ...(constraints && typeof constraints === "object" ? constraints : {}),
  };
  const bands = new Float32Array(48);
  const abort = () => cleanup();
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    signal?.removeEventListener("abort", abort);
    stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    if (graph) graph.disconnect(); else source?.disconnect();
    analyser?.disconnect();
    if (context && context.state !== "closed") context.close().catch(() => {});
  };
  try {
    if (signal?.aborted) throw new DOMException("Capture cancelled.", "AbortError");
    signal?.addEventListener("abort", abort, { once: true });
    // Preserve user activation: do not await a network request before resume/getUserMedia.
    context = new AudioContextClass();
    let resumeFailure;
    const resumed = context.resume().catch(error => { resumeFailure = error; });
    // The three browser constraints are the caller's toggles (defaults on).
    // Bare booleans, as before: an unsupported constraint must not fail capture.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: !!wanted.echoCancellation,
        noiseSuppression: !!wanted.noiseSuppression,
        autoGainControl: !!wanted.autoGainControl,
      },
      video: false,
    });
    await resumed;
    if (stopped) { stream.getTracks().forEach(track => { track.onended = null; track.stop(); }); throw new DOMException("Capture cancelled.", "AbortError"); }
    if (resumeFailure) throw resumeFailure;
    analyser = context.createAnalyser();
    analyser.fftSize = fftSize;
    analyser.smoothingTimeConstant = 0.72;
    analyser.minDecibels = -85;
    analyser.maxDecibels = -20;
    source = context.createMediaStreamSource(stream);
    const track = stream.getAudioTracks()[0];
    // Conditioning graph (issue #185): source → high-pass → adaptive gain →
    // recorder tap, with the analyser on the pre-gain hop. Deliberately never
    // connected to context.destination: no mic monitoring/feedback. Any
    // failure degrades to the previous raw graph — capture never fails for
    // conditioning's sake — and the session says so in `conditioning`.
    const graphPlan = planConditioning({ enabled: conditioning !== false, context });
    let graphError = null;
    if (graphPlan.mode === "conditioned") {
      try {
        graph = buildConditioningGraph(context, source);
        graph.connectAnalyser(analyser);
        conditioner = createConditioner({ sampleRate: context.sampleRate });
      } catch (error) {
        graph = null; conditioner = null; graphError = error;
        source.connect(analyser);
      }
    } else {
      source.connect(analyser); // raw graph, exactly as before conditioning existed
    }
    const settings = (() => { try { return track?.getSettings?.() || {}; } catch { return {}; } })();
    const conditioningState = Object.freeze({
      mode: graph ? "conditioned" : "raw",
      degraded: conditioning !== false && !graph,
      detail: graph
        ? "high-pass + adaptive gain in this page; browser constraint state is as getSettings() reports it"
        : (graphError ? `conditioning graph unavailable (${graphError?.message || graphError}); recording the raw stream` : graphPlan.reason),
      constraints: Object.freeze(Object.fromEntries(
        CONDITIONING_CONSTRAINTS.map((name) => [name, describeConstraintState(name, wanted[name], settings)]),
      )),
    });
    const bytes = new Uint8Array(analyser.frequencyBinCount);
    const samples = new Float32Array(analyser.fftSize);
    const hzPerBin = context.sampleRate / fftSize;
    const edges = Array.from({ length: 49 }, (_, i) => 60 * Math.pow(8000 / 60, i / 48));
    const session = {
      sample() {
        if (stopped || track?.readyState !== "live" || context.state !== "running") return null;
        analyser.getByteFrequencyData(bytes);
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const value of samples) sum += value * value;
        const rms = Math.sqrt(sum / samples.length);
        // Steer the adaptive gain from the (pre-gain) level. The conditioner
        // freezes below its gate, so silence never pumps the room tone up.
        if (conditioner && graph) {
          const now = performance.now();
          conditioner.update(rms, lastSampleAt ? now - lastSampleAt : 16);
          lastSampleAt = now;
          graph.setGain(conditioner.gain);
        }
        for (let band = 0; band < 48; band++) {
          const low = Math.max(1, Math.floor(edges[band] / hzPerBin));
          const high = Math.min(bytes.length - 1, Math.max(low, Math.ceil(edges[band + 1] / hzPerBin)));
          let energy = 0;
          for (let bin = low; bin <= high; bin++) energy += (bytes[bin] / 255) ** 2;
          bands[band] = Math.sqrt(energy / (high - low + 1));
        }
        // A pitch *proxy* from the same bands, so the semantic turn detector has
        // a falling-fundamental signal without a separate f0 estimator. Voice
        // fundamentals and their first harmonics live in the low bands, so a
        // low-band energy-weighted centroid is a usable "pitch" for a heuristic
        // drop. It is a proxy, not a true f0 — see docs/VOICE.md.
        let centroidHz = 0, centroidWeight = 0;
        for (let band = 0; band < 12; band++) {
          const centre = (edges[band] + edges[band + 1]) / 2;
          centroidHz += centre * bands[band];
          centroidWeight += bands[band];
        }
        const pitch = centroidWeight > 0 ? centroidHz / centroidWeight : 0;
        return { source: "spectrum", level: Math.min(1, rms * 5), bands, pitch, timestamp: performance.now() };
      },
      stop: cleanup,
      get active() { return !stopped && track?.readyState === "live"; },
      // The same stream this session analyses. A caller that also records (for
      // local dictation) must not open a second microphone: on some platforms
      // the second getUserMedia fails, and on the others the user sees two
      // permission prompts for one button.
      get stream() { return stream; },
      // What a recorder should tap: the conditioned stream when the graph
      // built, the raw mic stream when it degraded. Either way there is
      // exactly one getUserMedia and one permission prompt per session.
      get recordStream() { return graph ? graph.stream : stream; },
      // Honest conditioning state for the UI: effective constraint values as
      // getSettings() reports them (null = browser doesn't say), graph mode,
      // and why it degraded when it did. Never a claim the browser didn't make.
      conditioning: conditioningState,
    };
    if (track) track.onended = () => { cleanup(); onEnded?.(); };
    return session;
  } catch (error) {
    cleanup();
    if (error.name === "NotAllowedError" || error.name === "SecurityError") throw new Error("Microphone permission was denied. Enable it in your browser’s site settings, then try again.");
    if (error.name === "NotFoundError") throw new Error("No microphone was found. Connect one or continue with text.");
    if (error.name === "NotReadableError") throw new Error("The microphone is busy or unavailable. Check the OS input device and other apps.");
    if (error.name === "OverconstrainedError") throw new Error("That microphone is unavailable. Choose the default input device.");
    throw error;
  }
}

/* ─────────────────────────── endpointing (VAD) ───────────────────────────
   Deciding that someone finished speaking, without a model and without a
   dependency. A browser `SpeechRecognition` does this for you and may send the
   audio to its vendor; a local path has to do it here, from the same analyser
   frames the visualiser already draws.

   It is a fixed-threshold detector with hysteresis, not a speech classifier:
   a noisy room raises the floor, and the honest response is to say so rather
   than to claim the segments are correct. See docs/VOICE.md.                */

export const ENDPOINTER_DEFAULTS = Object.freeze({
  // `sample().level` is an RMS scaled into 0..1, so these are fractions of full scale.
  speechThreshold: 0.06,
  // Below this a frame counts as silence. The gap between the two thresholds is
  // the hysteresis that stops a quiet consonant from ending the sentence.
  silenceThreshold: 0.03,
  onsetFrames: 2,
  // Trailing silence that ends the utterance. 300 ms is the published endpoint
  // budget, so the default holds the budget instead of describing it.
  silenceMs: 300,
  // A cough is not a question. Anything shorter is endpointed and discarded.
  minSpeechMs: 250,
  // A cap, so a stuck microphone cannot upload a lecture.
  maxUtteranceMs: 15_000,
});

/**
 * Feed it frames, get events. Pure: same frames, same events, no clock of its own.
 * @param {{speechThreshold?: number, silenceThreshold?: number, onsetFrames?: number,
 *          silenceMs?: number, minSpeechMs?: number, maxUtteranceMs?: number}} [options]
 */
export function createEndpointer(options = {}) {
  const cfg = { ...ENDPOINTER_DEFAULTS, ...options };
  let speaking = false, loud = 0, speechStart = 0, lastVoiceAt = 0, silenceSince = 0, now = 0;

  const reset = () => { speaking = false; loud = 0; speechStart = 0; lastVoiceAt = 0; silenceSince = 0; };
  const end = (reason, at) => {
    const speechMs = Math.max(0, lastVoiceAt - speechStart);
    const event = {
      type: "endpoint", reason, at, speechMs,
      // How long after the last voiced frame the decision came: the number the
      // voice budget calls `endpointMs`.
      endpointMs: Math.max(0, at - lastVoiceAt),
      discarded: speechMs < cfg.minSpeechMs,
    };
    reset();
    return event;
  };

  return {
    /**
     * @param {number} level 0..1 from `sample().level`
     * @param {number} at milliseconds on the caller's clock
     * @returns {null | {type: "speech-start", at: number} | {type: "endpoint", reason: string, at: number, speechMs: number, endpointMs: number, discarded: boolean}}
     */
    push(level, at) {
      now = Number.isFinite(at) ? at : now;
      const value = Number.isFinite(level) ? Math.max(0, level) : 0;
      if (!speaking) {
        if (value < cfg.speechThreshold) { loud = 0; return null; }
        if (loud === 0) speechStart = now;
        loud += 1;
        if (loud < cfg.onsetFrames) return null;
        speaking = true;
        lastVoiceAt = now;
        silenceSince = 0;
        return { type: "speech-start", at: now };
      }
      if (value >= cfg.silenceThreshold) { lastVoiceAt = now; silenceSince = 0; }
      else if (silenceSince === 0) silenceSince = now;
      if (lastVoiceAt - speechStart >= cfg.maxUtteranceMs) return end("max-length", now);
      if (silenceSince !== 0 && now - lastVoiceAt >= cfg.silenceMs) return end("silence", now);
      return null;
    },
    get speaking() { return speaking; },
    get speechMs() { return speaking ? Math.max(0, lastVoiceAt - speechStart) : 0; },
    reset,
  };
}

/* ── semantic end-of-turn detection (issue #177) ──────────────────────────
   Silence is a bad proxy for "finished": people pause mid-sentence, and they
   also stop talking without pausing. A fixed silence window picks one failure
   and lives with it. This layer reads the *same* local features the endpointer
   already has — trailing-silence length, recent speech rate, whether the
   partial transcript ends in a conjunction/preposition/article, and the pitch
   drop from the analyser — and returns two numbers, `likelyDone` and
   `confidence`, so the UI can show that it is still waiting.

   It is a heuristic, not comprehension, and it never sends audio or text off
   the machine. The safety rule is the whole design: a wrong endpoint is worse
   than a slow one, so when it is uncertain it waits — and a hard ceiling
   (~1.5 s) means it can never hold a turn open indefinitely. With no semantic
   signal at all it falls back to the exact voice-02 silence window rather than
   guessing, and `enabled: false` restores that behaviour bit-for-bit.          */

/** Words that mean the speaker is mid-phrase, not finished. */
export const CONTINUATION_WORDS = Object.freeze(new Set([
  "and", "but", "or", "so", "because", "then", "also", "just", "very",
  "the", "a", "an", "of", "to", "in", "on", "at", "with", "for", "that",
  "which", "when", "while", "more", "most", "some", "any", "about",
]));

export const SEMANTIC_TURN_DEFAULTS = Object.freeze({
  // Off by default in the sense that it only acts when it has a signal; but the
  // layer is on unless a caller passes `enabled: false`.
  enabled: true,
  // The hard ceiling: even an uncertain classifier must end the turn by here.
  ceilingMs: 1500,
  // Confidence at or above this gates an early semantic endpoint.
  confidenceThreshold: 0.6,
  // Minimum trailing silence before a semantic endpoint may fire at all.
  earlySilenceMs: 120,
  // A pitch drop of at least this fraction of the window peak reads as
  // sentence-final.
  pitchDropRatio: 0.25,
});

/** Last word of a transcript, lowercased and stripped of punctuation. */
export function lastWordOf(transcript) {
  const words = String(transcript ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return words.at(-1) || "";
}

/**
 * The on-device classifier. Pure over its inputs: same features, same verdict,
 * no clock of its own and nothing leaves the machine.
 *
 * @param {{enabled?: boolean, ceilingMs?: number, confidenceThreshold?: number,
 *          earlySilenceMs?: number, pitchDropRatio?: number}} [options]
 */
export function createSemanticTurnDetector(options = {}) {
  const cfg = { ...SEMANTIC_TURN_DEFAULTS, ...options };
  let peakPitch = 0, lastPitch = 0, hasPitch = false;
  let lastWord = "", hasWord = false;
  let wordCount = 0, firstWordAt = 0;

  const reset = () => {
    peakPitch = 0; lastPitch = 0; hasPitch = false;
    lastWord = ""; hasWord = false; wordCount = 0; firstWordAt = 0;
  };

  return {
    reset,
    get lastWord() { return lastWord; },
    get hasSignal() { return hasPitch || hasWord; },
    /**
     * @param {{trailingSilenceMs?: number, speechMs?: number, transcript?: string,
     *          pitch?: number, at?: number}} f
     * @returns {{likelyDone: boolean, confidence: number, reason: string, hasSignal: boolean}}
     */
    push(f = {}) {
      const at = Number.isFinite(f.at) ? f.at : 0;
      const pitch = Number.isFinite(f.pitch) && f.pitch > 0 ? f.pitch : 0;
      if (pitch > 0) {
        if (!hasPitch || pitch > peakPitch) peakPitch = pitch;
        lastPitch = pitch;
        hasPitch = true;
      }
      const transcript = String(f.transcript ?? "").trim();
      if (transcript) {
        const word = lastWordOf(transcript);
        if (word && word !== lastWord) {
          wordCount += 1;
          if (firstWordAt === 0) firstWordAt = at;
        }
        lastWord = word;
        hasWord = true;
      }
      const hasSignal = hasPitch || hasWord;
      if (!cfg.enabled || !hasSignal) {
        // No semantic signal (or disabled): the honest answer is "don't guess".
        // The endpointer falls back to the fixed silence window here.
        return { likelyDone: false, confidence: 0, reason: cfg.enabled ? "no-signal" : "disabled", hasSignal };
      }

      const trailingSilenceMs = Math.max(0, Number(f.trailingSilenceMs) || 0);
      const speechMs = Math.max(0, Number(f.speechMs) || 0);
      const spanMs = firstWordAt > 0 ? Math.max(0, at - firstWordAt) : speechMs;
      const speechRate = spanMs > 0 ? wordCount / (spanMs / 1000) : 0;

      let score = 0;
      const reasons = [];

      // A falling pitch near the end of an utterance is a strong sentence-final
      // cue. Measured as the drop from the window peak to the last voiced pitch.
      if (hasPitch && peakPitch > 0) {
        const drop = (peakPitch - lastPitch) / peakPitch;
        if (drop >= cfg.pitchDropRatio) { score += 0.4; reasons.push("pitch-drop"); }
        else if (drop > 0) { score += 0.4 * (drop / cfg.pitchDropRatio); reasons.push("pitch-partial"); }
      }

      // The last word: a continuation word means the phrase is still open.
      if (hasWord) {
        if (CONTINUATION_WORDS.has(lastWord)) {
          score -= 0.25;
          reasons.push("continuation");
        } else {
          score += 0.4;
          reasons.push("word-final");
        }
      }

      // Trailing silence: more silence strengthens "done", but the endpointer
      // enforces the minimum before this can fire.
      score += 0.25 * Math.min(1, trailingSilenceMs / cfg.earlySilenceMs);
      reasons.push("silence");

      // A slowing speech rate (few words over the recent span) weakly supports
      // "winding down", but never enough on its own to end a turn.
      if (speechRate > 0 && speechRate < 1.5) { score += 0.1; reasons.push("slow-rate"); }

      const confidence = Math.max(0, Math.min(1, score));
      return { likelyDone: confidence >= cfg.confidenceThreshold, confidence, reason: reasons.join("+"), hasSignal };
    },
  };
}

/**
 * The endpointer with the semantic layer composed on top. Same interface as
 * `createEndpointer` — `push(level, at, frame)`, `speaking`, `speechMs`,
 * `reset` — so the pipelines can swap it in without changing their shape.
 *
 * `push` takes an optional third `frame` carrying the local features the
 * classifier reads (`pitch`, `transcript`); absent features mean "no signal",
 * which falls back to the fixed silence window, never to a guess.
 *
 * With `enabled: false` every call delegates to the plain endpointer, so the
 * events are exactly voice-02's.
 *
 * @param {object} [options] endpointer options plus the semantic-turn options.
 */
export function createSemanticEndpointer(options = {}) {
  const cfg = { ...ENDPOINTER_DEFAULTS, ...SEMANTIC_TURN_DEFAULTS, ...options };
  const base = createEndpointer(cfg);
  const detector = createSemanticTurnDetector(cfg);
  let speaking = false, loud = 0, speechStart = 0, lastVoiceAt = 0, silenceSince = 0, now = 0;

  const reset = () => { base.reset(); detector.reset(); speaking = false; loud = 0; speechStart = 0; lastVoiceAt = 0; silenceSince = 0; };
  const end = (reason, at, semantic = null) => {
    const speechMs = Math.max(0, lastVoiceAt - speechStart);
    const event = {
      type: "endpoint", reason, at, speechMs,
      endpointMs: Math.max(0, at - lastVoiceAt),
      discarded: speechMs < cfg.minSpeechMs,
    };
    if (semantic) { event.confidence = semantic.confidence ?? null; event.semanticReason = semantic.reason ?? null; }
    reset();
    return event;
  };

  return {
    /**
     * @param {number} level 0..1
     * @param {number} at milliseconds
     * @param {{pitch?: number, transcript?: string}} [frame]
     */
    push(level, at, frame = {}) {
      if (!cfg.enabled) return base.push(level, at);
      now = Number.isFinite(at) ? at : now;
      const value = Number.isFinite(level) ? Math.max(0, level) : 0;
      if (!speaking) {
        if (value < cfg.speechThreshold) { loud = 0; return null; }
        if (loud === 0) speechStart = now;
        loud += 1;
        if (loud < cfg.onsetFrames) return null;
        speaking = true; lastVoiceAt = now; silenceSince = 0;
        return { type: "speech-start", at: now };
      }
      if (value >= cfg.silenceThreshold) { lastVoiceAt = now; silenceSince = 0; }
      else if (silenceSince === 0) silenceSince = now;
      if (lastVoiceAt - speechStart >= cfg.maxUtteranceMs) return end("max-length", now);

      const trailing = silenceSince !== 0 ? now - lastVoiceAt : 0;
      // Always update the classifier so its pitch/word history stays current.
      const verdict = detector.push({
        trailingSilenceMs: trailing,
        speechMs: Math.max(0, lastVoiceAt - speechStart),
        transcript: frame?.transcript,
        pitch: frame?.pitch,
        at: now,
      });

      if (silenceSince !== 0) {
        // The ceiling holds even when the classifier is uncertain: it can never
        // keep a turn open forever.
        if (trailing >= cfg.ceilingMs) return end("ceiling", now, { confidence: 0, reason: "ceiling" });
        if (verdict.hasSignal) {
          // Signal present: only end on a confident "done", otherwise wait.
          if (verdict.likelyDone && trailing >= cfg.earlySilenceMs) {
            return end("semantic", now, { confidence: verdict.confidence, reason: verdict.reason });
          }
          return null;
        }
        // No signal at all: the exact voice-02 silence window, not a guess.
        if (trailing >= cfg.silenceMs) return end("silence", now);
      }
      return null;
    },
    get speaking() { return speaking; },
    get speechMs() { return speaking ? Math.max(0, lastVoiceAt - speechStart) : 0; },
    get hasSemanticSignal() { return detector.hasSignal; },
    get lastWord() { return detector.lastWord; },
    setTranscript(text, at) { detector.push({ transcript: text, at }); },
    reset,
  };
}

/**
 * A provisional transcript that cannot become a message by accident.
 *
 * Partials replace each other in place — they are something to *show*. Only
 * `commit()` yields text a caller is allowed to store, and it happens once.
 */
export function createProvisionalTranscript({ limit = 4000 } = {}) {
  let live = "", committed = null;
  const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim().slice(-limit);
  return {
    get text() { return live; },
    get committed() { return committed; },
    update(chunk) { live = clean(chunk); return { text: live, provisional: true }; },
    commit(finalText = live) {
      const text = clean(finalText);
      live = "";
      committed = text || null;
      return committed ? { text: committed, provisional: false } : null;
    },
    discard() { live = ""; committed = null; },
  };
}

/**
 * The local dictation pipeline: analyser frames in, one final transcript out.
 *
 * Everything mutable is injected — frames, audio chunks and the transcription
 * call — so the whole thing runs in a test with synthetic silence and no
 * microphone, which is also how the endpoint window is proven.
 *
 * `streaming: false` is the whole-clip path: the same events, the same final
 * callback, one request at the end. That is what "no behavioural difference"
 * means here, and a test asserts the two modes emit the same status sequence.
 *
 * @param {{frames: AsyncIterable<{level: number, at: number}>,
 *          takeAudio: () => Blob, post: (audio: Blob, options: {prompt: string|null, final: boolean}) => Promise<{text: string}>,
 *          streaming?: boolean, chunkMs?: number, signal?: AbortSignal,
 *          onPartial?: (partial: {text: string, provisional: true}) => void,
 *          onFinal?: (final: {text: string, provisional: false}) => void,
 *          onStatus?: (status: object) => void}} options
 */
export async function startLocalDictation({
  frames, takeAudio, post,
  streaming = true,
  chunkMs = 1200,
  signal,
  onPartial = () => {},
  onFinal = () => {},
  onStatus = () => {},
} = {}) {
  if (typeof takeAudio !== "function" || typeof post !== "function" || !frames) {
    throw new TypeError("Local dictation needs frames, takeAudio and post.");
  }
  const endpointer = createSemanticEndpointer();
  const buffer = createProvisionalTranscript();
  let prompt = null, sinceUpload = 0, previousAt = null;
  onStatus({ state: "listening", streaming: Boolean(streaming), chunkMs });

  for await (const frame of frames) {
    if (signal?.aborted) {
      endpointer.reset();
      buffer.discard();
      onStatus({ state: "cancelled" });
      throw new DOMException("Dictation cancelled.", "AbortError");
    }
    const at = Number(frame?.at);
    if (!Number.isFinite(at)) continue;
    const delta = previousAt === null ? 0 : Math.max(0, at - previousAt);
    previousAt = at;

    const event = endpointer.push(frame?.level, at, frame);
    if (event?.type === "speech-start") onStatus({ state: "speech" });
    sinceUpload = endpointer.speaking ? sinceUpload + delta : 0;

    if (event?.type === "endpoint") {
      onStatus({ state: "endpoint", reason: event.reason, endpointMs: event.endpointMs, speechMs: event.speechMs, confidence: event.confidence ?? null });
      if (event.discarded) {
        buffer.discard();
        onStatus({ state: "discarded", reason: "too-short" });
        return { text: null, endpoint: event };
      }
      let text;
      try {
        const transcription = await post(takeAudio(), { prompt, final: true });
        text = transcription?.text;
      } catch (error) {
        buffer.discard();
        onStatus({ state: "failed", message: String(error?.message || error) });
        return { text: null, endpoint: event, error };
      }
      const committed = buffer.commit(text);
      if (!committed) {
        onStatus({ state: "empty" });
        return { text: null, endpoint: event };
      }
      onFinal(committed);
      onStatus({ state: "final" });
      return { text: committed.text, endpoint: event };
    }

    // Partial uploads only while there is real speech to transcribe: a 100 ms
    // blip must not become a request, and neither must the silence that follows
    // it. Anything captured after the last voiced frame rides on the final POST,
    // which is why stopping here loses no audio — it just stops paying for
    // requests that transcribe nothing but a room.
    const voiced = (Number.isFinite(frame?.level) ? frame.level : 0) >= ENDPOINTER_DEFAULTS.silenceThreshold;
    if (streaming && voiced && endpointer.speaking && endpointer.speechMs >= ENDPOINTER_DEFAULTS.minSpeechMs && sinceUpload >= chunkMs) {
      sinceUpload = 0;
      try {
        const transcription = await post(takeAudio(), { prompt, final: false });
        const text = transcription?.text;
        if (text) {
          prompt = text;
          onPartial({ ...buffer.update(text), confidence: transcription?.confidence ?? null });
          // Feed the partial transcript to the semantic layer so its
          // continuation-word feature sees the words as they arrive.
          endpointer.setTranscript?.(text, at);
        }
      } catch (error) {
        // A failed partial is a slow turn, not a lost turn: the final POST still runs.
        onStatus({ state: "partial-failed", message: String(error?.message || error) });
      }
    }
  }

  // The frame stream ended without an endpoint (a stop button, a closed tab).
  buffer.discard();
  onStatus({ state: "cancelled", reason: "stream-ended" });
  return { text: null, endpoint: null };
}

/* ── local streaming speech (issue #134) ─────────────────────────────────────
   The optional stream path: bounded chunks go to this machine's configured
   loopback endpoint as you speak, partials replace each other in place, and only
   the final transcript is returned as text a caller may send.

   Three things this module refuses to do, each of which the tests pin:

   1. Start capture on load. `microphoneState` begins `muted`; nothing touches
      getUserMedia until `start()` is called from a user gesture.
   2. Fall back to a remote recogniser. If `/api/voice/stream` reports no
      adapter, this rejects with the server's own reason — it never reaches for
      the browser vendor's recogniser or an OpenAI endpoint.
   3. Turn a partial into a result. `result.text` is null unless a final event
      arrived, so a caller that forgets to check `final` gets nothing to send.  */

export const MIC_STATES = Object.freeze({
  MUTED: 'muted',
  REQUESTING: 'requesting',
  RECORDING: 'recording',
  STOPPING: 'stopping',
  ERROR: 'error',
});

export const STREAM_CLIENT_LIMITS = Object.freeze({
  chunkMs: 1_200,
  maxChunkBytes: 64 * 1024,
  maxQueue: 8,
  maxFrames: 64,
});

/** Recording state that starts muted and never advances on its own. */
export function createMicrophoneState({ onChange = () => {} } = {}) {
  let state = MIC_STATES.MUTED;
  let reason = null;
  const set = (next, why = null) => {
    if (state === next && reason === why) return state;
    state = next;
    reason = why;
    onChange({ state, reason, recording: state === MIC_STATES.RECORDING });
    return state;
  };
  return Object.freeze({
    get state() { return state; },
    get reason() { return reason; },
    /** True only while audio is actually being captured. */
    get recording() { return state === MIC_STATES.RECORDING; },
    begin() { if (state !== MIC_STATES.MUTED && state !== MIC_STATES.ERROR) return state; return set(MIC_STATES.REQUESTING); },
    started() { return set(MIC_STATES.RECORDING); },
    /** `why` is shown to the user; it is never a vendor fallback. */
    fail(why) { return set(MIC_STATES.ERROR, String(why ?? 'microphone unavailable')); },
    stop() { if (state === MIC_STATES.MUTED) return state; return set(MIC_STATES.STOPPING); },
    muted() { return set(MIC_STATES.MUTED); },
  });
}

/** Ask the server what it will allow. Never throws: a refusal is an answer. */
export async function fetchStreamCapability({ fetch: fetchImpl = globalThis.fetch, key = '' } = {}) {
  const response = await fetchImpl('/api/voice/stream', {
    headers: key ? { 'x-quasnooze-key': key } : {},
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    return { available: false, reason: 'unreachable', detail: data.error || `HTTP ${response.status}`, fallback: { path: 'none', detail: 'No local stream adapter is reachable.' } };
  }
  return {
    available: data.available === true,
    reason: data.reason || (data.available === true ? null : 'disabled'),
    detail: data.detail || '',
    code: data.code || null,
    fallback: data.fallback || { path: 'none', detail: 'No local stream adapter is configured.' },
    maxChunkBytes: Number(data.maxChunkBytes) || STREAM_CLIENT_LIMITS.maxChunkBytes,
  };
}

/**
 * Stream one utterance to the local endpoint.
 *
 * `frames` yields `{ level, at }` like the buffered path; `takeAudio()` returns
 * the audio captured since the last call as a Blob/Uint8Array. Chunks are sent
 * only while there is real speech, so silence never costs a request.
 *
 * Resolves `{ text, events, cancelled }`, where `text` is null unless a final
 * transcript arrived — a partial is a preview, never a message.
 */
export async function startLocalSpeechStream({
  frames, takeAudio, capability,
  chunkMs = STREAM_CLIENT_LIMITS.chunkMs,
  maxChunkBytes = STREAM_CLIENT_LIMITS.maxChunkBytes,
  signal,
  post = null,
  fetch: fetchImpl = globalThis.fetch,
  key = '',
  onPartial = () => {},
  onFinal = () => {},
  onStatus = () => {},
  onRecording = () => {},
} = {}) {
  if (!frames || typeof takeAudio !== 'function') {
    throw new TypeError('Local speech streaming needs frames and takeAudio.');
  }
  // The capability is required: without it there is no evidence a local adapter
  // exists, and guessing is how a silent remote fallback gets in.
  const cap = capability || await fetchStreamCapability({ fetch: fetchImpl, key });
  if (!cap.available) {
    const error = new Error(cap.detail || 'No local streaming adapter is configured.');
    error.code = cap.code || `STREAM_${String(cap.reason || 'not_available').toUpperCase()}`;
    error.fallback = cap.fallback;
    onStatus({ state: 'unavailable', reason: cap.reason, detail: error.message, fallback: cap.fallback });
    onRecording({ state: MIC_STATES.MUTED, recording: false });
    throw error;
  }

  const endpointer = createSemanticEndpointer();
  const buffer = createProvisionalTranscript();
  const send = post || (async (blob, { prompt, final, seq, mime }) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.byteLength > maxChunkBytes) {
      throw Object.assign(new Error(`chunk exceeds ${maxChunkBytes} bytes`), { code: 'STREAM_CHUNK_TOO_LARGE' });
    }
    // base64 in bounded slices so a large chunk cannot blow the argument limit.
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    const response = await fetchImpl('/api/voice/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { 'x-quasnooze-key': key } : {}) },
      body: JSON.stringify({ frames: [{ seq, audio: btoa(binary), mime, final, prompt }] }),
      signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || `stream failed (HTTP ${response.status})`), { code: data.code });
    return { text: data.text ?? null, events: data.events || [] };
  });

  const events = [];
  let seq = 0, sinceUpload = 0, previousAt = null, prompt = '';
  onRecording({ state: MIC_STATES.RECORDING, recording: true });
  onStatus({ state: 'listening', chunkMs });

  const submit = async (final, at = 0) => {
    const current = seq++;
    const blob = takeAudio();
    const type = (blob && blob.type) || 'audio/webm';
    try {
      const result = await send(blob, { prompt, final, seq: current, mime: type });
      for (const event of result.events || []) events.push(event);
      if (final) {
        const committed = buffer.commit(result.text);
        if (!committed) { onStatus({ state: 'empty' }); return { text: null }; }
        onFinal(committed);
        onStatus({ state: 'final' });
        return { text: committed.text };
      }
      if (result.text) {
        prompt = result.text;
        onPartial({ ...buffer.update(result.text), confidence: result.confidence ?? null });
        endpointer.setTranscript?.(result.text, at);
      }
      return { text: null };
    } catch (error) {
      if (final) {
        buffer.discard();
        onStatus({ state: 'failed', message: String(error?.message || error), code: error?.code });
        return { text: null, error };
      }
      // A failed partial is a slow turn, not a lost turn.
      onStatus({ state: 'partial-failed', message: String(error?.message || error) });
      return { text: null };
    }
  };

  for await (const frame of frames) {
    if (signal?.aborted) {
      endpointer.reset(); buffer.discard();
      onStatus({ state: 'cancelled' });
      onRecording({ state: MIC_STATES.MUTED, recording: false });
      throw Object.assign(new DOMException('Speech stream cancelled.', 'AbortError'), { code: 'STREAM_CANCELLED' });
    }
    const at = Number(frame?.at);
    if (!Number.isFinite(at)) continue;
    const delta = previousAt === null ? 0 : Math.max(0, at - previousAt);
    previousAt = at;
    const event = endpointer.push(frame?.level, at, frame);
    if (event?.type === 'speech-start') onStatus({ state: 'speech' });
    sinceUpload = endpointer.speaking ? sinceUpload + delta : 0;

    if (event?.type === 'endpoint') {
      onStatus({ state: 'endpoint', reason: event.reason, endpointMs: event.endpointMs, speechMs: event.speechMs, confidence: event.confidence ?? null });
      if (event.discarded) {
        buffer.discard();
        onStatus({ state: 'discarded', reason: 'too-short' });
        onRecording({ state: MIC_STATES.MUTED, recording: false });
        return { text: null, events, endpoint: event };
      }
      onRecording({ state: MIC_STATES.STOPPING, recording: false });
      const result = await submit(true, at);
      onRecording({ state: MIC_STATES.MUTED, recording: false });
      return { text: result.text, events, endpoint: event, error: result.error };
    }

    const voiced = (Number.isFinite(frame?.level) ? frame.level : 0) >= ENDPOINTER_DEFAULTS.silenceThreshold;
    if (voiced && endpointer.speaking && endpointer.speechMs >= ENDPOINTER_DEFAULTS.minSpeechMs && sinceUpload >= chunkMs) {
      sinceUpload = 0;
      await submit(false, at);
    }
  }

  endpointer.reset();
  buffer.discard();
  onStatus({ state: 'cancelled', reason: 'stream-ended' });
  onRecording({ state: MIC_STATES.MUTED, recording: false });
  return { text: null, events, endpoint: null };
}

/* ─────────────────────── local wake gating (voice-04) ───────────────────────
   An on-device gate that decides *when to listen*, and is explicit that it
   decides nothing else.

   The phrase is a convenience trigger. It is not authentication: recorded audio
   replays it, a nearby speaker triggers it, and nothing here identifies a voice.
   No approval, permission or capability decision may be keyed to this signal —
   that is the whole safety property of the feature, and it is why the gate is a
   separate object from the capture path rather than a flag inside it.

   Two layers:

   1. `createWakeGate` — the state machine. Pure, no audio, no globals. States
      move idle → heard → listening → sending → idle, and an unexpected
      transition is a bug the caller sees, not something quietly tolerated.
   2. `startWakeListening` — the loop that makes "not yet awake" a real guarantee.
      Before the gate fires it *discards* audio instead of holding it: no blob is
      built, no chunk is posted, and `takeAudio` is not called. After it fires,
      the same capture answers one utterance and then goes back to idle.

   The matching is deliberately local: a transcript string, matched against a
   phrase, with no network call and no model. Whether a recogniser put that string
   there is the caller's business, and the caller is responsible for telling the
   user where audio went (see docs/VOICE.md).                                   */

/** The four states the issue names, plus `off` for "armed nowhere". */
export const WAKE_STATES = Object.freeze({
  OFF: 'off',
  IDLE: 'gate-idle',
  HEARD: 'gate-heard',
  LISTENING: 'listening',
  SENDING: 'sending',
});

/** Guards against a caller that keeps the gate open forever. */
export const WAKE_DEFAULTS = Object.freeze({
  // How long to wait for speech to start after the phrase. A phrase matched from
  // a stray word, a cough or a replayed clip must not hold the microphone open
  // waiting for an utterance that never comes.
  onsetTimeoutMs: 3_000,
  // How long one command may run before the gate closes itself again.
  maxUtteranceMs: 15_000,
  // After a command is sent, ignore the phrase briefly: a recogniser that repeats
  // its final result must not launch the same command twice.
  cooldownMs: 1_200,
});

const WAKE_WORD = 'quasnooze';

/**
 * Strip recogniser-inserted non-speech annotations (`[inaudible]`,
 * `(music playing)`, a bare `BLANK_AUDIO`) from heard text before wake
 * matching, so an annotation word can never become part of the command tail
 * and an annotations-only result is silence, not a command. Only known
 * annotation wordings inside brackets/parentheses are removed — genuine
 * bracketed dictation survives. Mirrors `stripNoiseAnnotations` in
 * `src/voice/stream.js` (the local-STT path); keep the word lists in sync.
 */
const NOISE_ANNOTATION_WORDS = new Set([
  'inaudible', 'music', 'music playing', 'musik', 'applause', 'laughter',
  'laughing', 'cough', 'coughing', 'sigh', 'sighing', 'silence', 'noise',
  'background noise', 'background music', 'blank audio', 'no speech',
  'radio playing', 'tv playing', 'television playing', 'phone ringing',
  'doorbell', 'thunder', 'rain', 'wind', 'static', 'beep', 'tone',
]);

export function cleanHeardTranscript(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\[([^\]]*)\]|\(([^)]*)\)/g, (whole, bracketed, parenthesised) => {
      const inner = (bracketed ?? parenthesised ?? '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
      return NOISE_ANNOTATION_WORDS.has(inner) ? ' ' : whole;
    })
    .replace(/\bblank[_ ]audio\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when a wake command tail carries no request — empty, or nothing but
 * spoken filler ("hey quasnooze thanks", "hey quasnooze please"). Such a
 * tail must open capture for the real utterance, not be sent to the model
 * as a message. The set is closed and matched on the whole normalised tail:
 * "set a timer please" is a command, "please" alone is not.
 */
const WAKE_FILLER_ONLY = new Set([
  'um', 'uh', 'erm', 'please', 'thanks', 'thank you', 'okay', 'ok', 'like', 'well', 'so',
]);

export function isBareWakeCommand(command) {
  const words = String(command ?? '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!words) return true;
  // Multi-word fillers ("thank you") collapse first so the check stays per-word.
  const collapsed = words.replace(/\bthank you\b/g, 'thanks');
  return collapsed.split(' ').filter(Boolean).every((word) => WAKE_FILLER_ONLY.has(word));
}

/**
 * Normalise a transcript for phrase matching.
 *
 * Only the words matter, so punctuation, case, extra whitespace, and the
 * pauses a recogniser renders as commas are all flattened. Kept ASCII so a
 * locale-specific "quasï¿½" style artefact in a transcript cannot smuggle a
 * different word past the match.
 */
export function normalizeWakeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The phrase, parsed once per gate.
 *
 * `match()` returns `{ heard, command }`. The command is the tail after the
 * phrase ("hey quasnooze, set a timer" → "set a timer"), which is how the
 * existing browser path already behaves: saying the phrase *and* the request in
 * one breath should work rather than needing two.
 */
export function parseWakePhrase(phrase = `hey ${WAKE_WORD}`) {
  const normalized = normalizeWakeText(phrase);
  const tokens = normalized.split(' ').filter(Boolean);
  if (!tokens.length) throw new TypeError('A wake phrase needs at least one word.');
  return Object.freeze({
    phrase: normalized,
    tokens: Object.freeze(tokens),
    /** True when the text contains the phrase as whole words, in order. */
    match(text) {
      const normalizedText = normalizeWakeText(text);
      if (!normalizedText) return { heard: false, command: '' };
      const words = normalizedText.split(' ');
      for (let start = 0; start + tokens.length <= words.length; start++) {
        if (tokens.every((token, offset) => words[start + offset] === token)) {
          return { heard: true, command: words.slice(start + tokens.length).join(' ').trim() };
        }
      }
      return { heard: false, command: '' };
    },
  });
}

/**
 * The gate state machine.
 *
 * Off by default — `createWakeGate()` with no arguments is `off`, and it takes an
 * explicit `arm()` to leave that state. Every transition notifies, so the UI can
 * always answer "is it armed?" without polling a private flag.
 */
export function createWakeGate({ phrase = 'hey quasnooze', armed = false, blocked = null, onChange = () => {}, now = () => Date.now() } = {}) {
  // `blocked` is an optional predicate the surface supplies (for example,
  // "an approval is pending"). While it returns true the gate hears nothing:
  // the wake phrase cannot open a command turn on top of a decision the user
  // has not made yet. It is consulted on every transcript, never cached, and
  // a blocked phrase does not consume the cooldown — the phrase can fire
  // again the moment the block clears.
  if (blocked !== null && typeof blocked !== 'function') {
    throw new TypeError('createWakeGate: `blocked` must be a function or null.');
  }
  const matcher = parseWakePhrase(phrase);
  let state = armed ? WAKE_STATES.IDLE : WAKE_STATES.OFF;
  let lastAt = null;
  let lastCommand = '';

  const emit = (detail = {}) => {
    onChange({ state, armed: state !== WAKE_STATES.OFF, phrase: matcher.phrase, ...detail });
    return state;
  };

  /** Refuse to move between states the diagram does not allow. */
  const allowed = {
    [WAKE_STATES.OFF]: [WAKE_STATES.IDLE],
    [WAKE_STATES.IDLE]: [WAKE_STATES.HEARD, WAKE_STATES.OFF],
    [WAKE_STATES.HEARD]: [WAKE_STATES.LISTENING, WAKE_STATES.IDLE, WAKE_STATES.OFF],
    [WAKE_STATES.LISTENING]: [WAKE_STATES.SENDING, WAKE_STATES.IDLE, WAKE_STATES.OFF],
    [WAKE_STATES.SENDING]: [WAKE_STATES.IDLE, WAKE_STATES.OFF],
  };

  const move = (next, detail) => {
    if (next === state) return state;
    if (!allowed[state].includes(next)) {
      throw new Error(`Wake gate cannot go from ${state} to ${next}.`);
    }
    state = next;
    emit(detail);
    return state;
  };

  return Object.freeze({
    get state() { return state; },
    get armed() { return state !== WAKE_STATES.OFF; },
    get phrase() { return matcher.phrase; },
    get lastCommand() { return lastCommand; },

    /** Arm the gate. Explicit, per surface, and never implied by construction. */
    arm() {
      // Deliberately does not touch `lastAt`: the cooldown belongs to a phrase
      // that was heard, not to the moment the gate was armed. Seeding it here
      // made the first real phrase after arming look like a repeat.
      if (state === WAKE_STATES.OFF) move(WAKE_STATES.IDLE, { reason: 'armed' });
      return state;
    },

    /** Disarm and return to `off`. Safe to call from a page-hide handler. */
    disarm(reason = 'disarmed') {
      if (state !== WAKE_STATES.OFF) {
        state = WAKE_STATES.OFF;
        emit({ reason });
      }
      return state;
    },

    /**
     * Feed one transcript. Returns what happened, and never starts a command on
     * its own: `heard` only moves the gate to `gate-heard`, and the caller decides
     * whether to proceed. That separation is what stops a stray match from
     * sending audio automatically.
     */
    hear(transcript, at = now()) {
      if (state !== WAKE_STATES.IDLE) {
        return { heard: false, state, reason: state === WAKE_STATES.OFF ? 'disarmed' : 'not-idle' };
      }
      // Hard block first: a pending approval (or any other surface block) means
      // the phrase is not even matched, so nothing downstream can act on it.
      if (blocked?.()) {
        return { heard: false, state, reason: 'blocked' };
      }
      // Cooldown: a recogniser that repeats its final result must not re-fire.
      // Only forward time counts — a caller on a different clock (or a test with
      // synthetic timestamps) must not be mistaken for a repeat.
      const since = lastAt === null ? Infinity : at - lastAt;
      if (since >= 0 && since < WAKE_DEFAULTS.cooldownMs) {
        return { heard: false, state, reason: 'cooldown' };
      }
      const match = matcher.match(transcript);
      if (!match.heard) return { heard: false, state, reason: 'no-phrase' };
      lastAt = at;
      lastCommand = match.command;
      move(WAKE_STATES.HEARD, { command: match.command });
      return { heard: true, state, command: match.command };
    },

    /** The phrase fired and capture may begin. */
    listen() { return move(WAKE_STATES.LISTENING, { reason: 'capturing' }); },

    /**
     * A command is on its way out; audio for this turn is over.
     *
     * Named `dispatch`, not `send`: this is a state transition, not a network
     * call, and the panel already has a `send()` that posts to the model. Two
     * different `send`s in one file is how a reader concludes the gate is doing
     * something it is not.
     */
    dispatch() { return move(WAKE_STATES.SENDING, { reason: 'sending' }); },

    /** Back to watching for the phrase, or off entirely if it was disarmed. */
    reset(reason = 'done') {
      if (state === WAKE_STATES.OFF) return state;
      state = WAKE_STATES.IDLE;
      emit({ reason });
      return state;
    },
  });
}

/**
 * Run the gate in front of a capture loop.
 *
 * The guarantee this function exists to make true: **before the gate fires, no
 * audio leaves this function.** Not "no audio is sent to a model" — no audio is
 * even assembled, because `takeAudio` is not called and nothing is posted. A
 * recording is discarded on read, not stored and then dropped.
 *
 * `frames` yields `{ level, at }`; `transcribe` is called only while awake, once
 * per utterance. On page hide the caller disarms, which stops the loop and
 * releases the input.
 */
export async function startWakeListening({
  frames,
  gate,
  capture,
  transcribe,
  signal,
  maxUtteranceMs = WAKE_DEFAULTS.maxUtteranceMs,
  onsetTimeoutMs = WAKE_DEFAULTS.onsetTimeoutMs,
  onStatus = () => {},
} = {}) {
  if (!frames || !gate) throw new TypeError('Wake listening needs frames and a gate.');
  if (typeof capture !== 'function' || typeof transcribe !== 'function') {
    throw new TypeError('Wake listening needs capture() and transcribe().');
  }
  if (!gate.armed) {
    // Disarmed is not an error, but it is also not listening: say so plainly
    // rather than spinning on frames that will never be used.
    onStatus({ state: WAKE_STATES.OFF, reason: 'disarmed', sent: false });
    return { text: null, sent: false, reason: 'disarmed' };
  }

  const endpointer = createSemanticEndpointer();
  let awakeAt = null;
  let previousAt = null;
  let spoke = false;

  onStatus({ state: WAKE_STATES.IDLE, armed: true, phrase: gate.phrase, sent: false });

  for await (const frame of frames) {
    if (signal?.aborted) {
      gate.disarm('aborted');
      onStatus({ state: WAKE_STATES.OFF, reason: 'aborted', sent: false });
      throw new DOMException('Wake listening cancelled.', 'AbortError');
    }

    const at = Number(frame?.at);
    if (!Number.isFinite(at)) continue;

    // Awake phase: exactly one utterance, then back to watching.
    if (awakeAt !== null) {
      const delta = previousAt === null ? 0 : Math.max(0, at - previousAt);
      previousAt = at;
      const event = endpointer.push(frame?.level, at, frame);
      if (event?.type === 'speech-start') spoke = true;
      const elapsed = at - awakeAt;

      // The phrase fired but nobody spoke: close the gate rather than hold the
      // microphone open for `maxUtteranceMs`. This is the difference between
      // "listening" and "waiting for something that is not coming".
      if (!spoke && elapsed >= onsetTimeoutMs) {
        endpointer.reset();
        gate.reset('no-speech');
        awakeAt = null;
        onStatus({ state: gate.state, reason: 'no-speech', sent: false });
        continue;
      }

      if (event?.type === 'endpoint' || elapsed >= maxUtteranceMs) {
        if (event?.discarded || elapsed >= maxUtteranceMs) {
          // Too short, or too long: either way there is nothing to send, and the
          // gate closes again rather than guessing at a command.
          gate.reset(event?.discarded ? 'too-short' : 'max-length');
          awakeAt = null;
          spoke = false;
          onStatus({ state: gate.state, reason: event?.discarded ? 'too-short' : 'max-length', sent: false });
          continue;
        }
        gate.dispatch();
        onStatus({ state: WAKE_STATES.SENDING, sent: true });
        try {
          const result = await transcribe(capture({ elapsedMs: elapsed, deltaMs: delta }));
          gate.reset('sent');
          awakeAt = null;
          onStatus({ state: gate.state, sent: true, text: result?.text ?? null });
          return { text: result?.text ?? null, sent: true };
        } catch (error) {
          gate.reset('failed');
          awakeAt = null;
          onStatus({ state: gate.state, reason: 'failed', message: String(error?.message || error), sent: true });
          return { text: null, sent: false, error };
        }
      }
      continue;
    }

    // Asleep phase. Audio is discarded, not accumulated: the frame's level is
    // used to decide nothing at all, because the phrase decides when to listen.
    const heard = frame?.transcript ? gate.hear(frame.transcript, at) : null;
    if (heard?.heard) {
      gate.listen();
      awakeAt = at;
      previousAt = null;
      spoke = false;
      endpointer.reset();
      onStatus({ state: WAKE_STATES.LISTENING, command: heard.command, sent: false });
    }
  }

  // The frame source ended — a closed tab, a mute, a released device.
  gate.disarm('stream-ended');
  onStatus({ state: WAKE_STATES.OFF, reason: 'stream-ended', sent: false });
  return { text: null, sent: false, reason: 'stream-ended' };
}

/**
 * Whether the gate may be used to authorise anything.
 *
 * It is a named function returning a constant `false` because the temptation is
 * real: a state machine that knows a phrase was said looks like it knows who said
 * it. It does not, and callers get an answer instead of a code comment.
 */
export function wakePhraseAuthenticates() {
  return false;
}

/* ── hold-to-talk (#532) ─────────────────────────────────────────────────── */

/**
 * createHoldToTalk — press-and-hold dictation on ONE button.
 *
 * Coucou and nus-desktop both lead with this: press and hold the mic,
 * speak, release — the transcript lands in the composer ready to edit
 * or send. Quasnooze already had click-to-toggle local dictation; this
 * adds the hold gesture on top of the same engine:
 *
 *   - pointerdown (or Space/Enter on a focused button) begins the turn;
 *   - pointerup/pointerleave, or releasing the key, ends it;
 *   - a quick tap (< holdMs) is treated as a toggle click by the caller —
 *     accessibility parity: keyboard-only and motor-noisy users keep the
 *     click path, hold users get the gesture. Both call the same
 *     start/stop pair, so behaviour cannot diverge.
 *
 * Pure state machine over injected callbacks; the DOM binding helper is
 * below. No audio is touched here.
 */
export const HOLD_TO_TALK_DEFAULTS = Object.freeze({ holdMs: 250 });

export function createHoldToTalk({ onStart = () => {}, onStop = () => {}, holdMs = HOLD_TO_TALK_DEFAULTS.holdMs, now = () => Date.now() } = {}) {
  let held = false;
  let pressedAt = 0;
  let active = false;
  return Object.freeze({
    get held() { return held; },
    get active() { return active; },
    /** Returns true when a hold-turn started (false for a plain tap). */
    press() {
      if (held) return false;
      held = true;
      pressedAt = now();
      return false; // start is deferred until the hold threshold passes
    },
    /** Poll-free check the caller runs on a timer: promote tap → hold. */
    poll() {
      if (held && !active && now() - pressedAt >= holdMs) {
        active = true;
        onStart();
        return true;
      }
      return active;
    },
    /** Release. Returns "hold" | "tap" | "none". */
    release() {
      if (!held) return "none";
      held = false;
      if (active) {
        active = false;
        onStop();
        return "hold";
      }
      return "tap";
    },
    /** Hard reset (e.g. pointercancel): stop audio, forget the gesture. */
    cancel() {
      const was = active;
      held = false;
      active = false;
      if (was) onStop();
      return was ? "hold" : "none";
    },
  });
}

/**
 * Bind the gesture to a button element. Click still fires for taps
 * (pointerup before holdMs promotes nothing), so existing toggle
 * handlers keep working untouched; hold turns call onStart/onStop.
 * Keyboard: Space/Enter keydown starts the hold (with repeat guard),
 * keyup ends it.
 */
export function bindHoldToTalk(el, { onStart, onStop, holdMs, pollMs = 50 } = {}) {
  if (!el || typeof el.addEventListener !== "function") return () => {};
  const gesture = createHoldToTalk({ onStart, onStop, holdMs });
  let timer = null;
  // Set when a hold was promoted: the click that follows release (pointerup
  // or Space keyup) must be swallowed, or the panel's click-toggle would
  // immediately restart what the hold just stopped. A tap never sets this,
  // so native button activation (including keyboard taps) is untouched.
  let swallowNextClick = false;
  const startPolling = () => {
    stopPolling();
    timer = setInterval(() => gesture.poll(), pollMs);
    timer?.unref?.();
  };
  const stopPolling = () => { if (timer) { clearInterval(timer); timer = null; } };
  const down = (e) => { gesture.press(); startPolling(); el.setPointerCapture?.(e?.pointerId); };
  const up = () => { stopPolling(); if (gesture.release() === "hold") swallowNextClick = true; };
  const cancel = () => { stopPolling(); if (gesture.cancel() === "hold") swallowNextClick = true; };
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", cancel);
  el.addEventListener("pointerleave", up);
  // Keyboard: Space only. Enter activates on keydown natively, so Enter is
  // left as a plain tap-click; Space activates on keyup, which lets a held
  // Space promote to a hold-turn and the follow-up click be swallowed.
  const keyDown = (e) => {
    if (e.key === " " && !e.repeat) down(e);
  };
  const keyUp = (e) => {
    if (e.key === " ") up();
  };
  el.addEventListener("keydown", keyDown);
  el.addEventListener("keyup", keyUp);
  const swallowClick = (e) => {
    if (!swallowNextClick) return;
    swallowNextClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  el.addEventListener("click", swallowClick, true);
  return () => {
    stopPolling();
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", cancel);
    el.removeEventListener("pointerleave", up);
    el.removeEventListener("keydown", keyDown);
    el.removeEventListener("keyup", keyUp);
    el.removeEventListener("click", swallowClick, true);
    gesture.cancel();
  };
}
