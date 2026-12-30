/**
 * audio-conditioning.js — mic conditioning before recognition (issue #185):
 * high-pass + adaptive gated gain, plus honest reporting of the browser's
 * noiseSuppression/autoGainControl/echoCancellation. Support is reported,
 * never assumed (absent from getSettings() = unavailable, not "on"), and
 * every failure degrades to the raw stream. The DSP core is pure (one pass,
 * no FFT) so tests run the identical code the page runs.
 */

export const CONDITIONING_DEFAULTS = Object.freeze({
  highPassHz: 85,
  targetRms: 0.12,
  minGain: 0.5, // −6 dB: never turn a loud voice down by more than this
  maxGain: 4, // +12 dB: never inflate a quiet room by more than this
  gateRms: 0.008, // below this the gain freezes — silence must not pump the room tone up
  attackTauMs: 250, // gain rising (too quiet): deliberate, never sudden
  releaseTauMs: 900, // gain falling (too loud): slow, to avoid pumping
  levelRiseTauMs: 40, // level estimate follows speech onset fast…
  levelFallTauMs: 1500, // …and forgets it slowly, so pauses don't pump the gain
});

/** RBJ biquad high-pass coefficients, normalised so a0 = 1. */
export function highPassCoefficients(sampleRate, cutoffHz = CONDITIONING_DEFAULTS.highPassHz, q = 0.707) {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return Object.freeze({
    b0: (1 + cos) / 2 / a0,
    b1: -(1 + cos) / a0,
    b2: (1 + cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  });
}

/**
 * The conditioning core. `update(rms, dtMs)` steers the gain from analyser
 * levels (voiced frames only — below the gate the gain freezes so silence
 * stays silent); `process(samples)` applies high-pass + a per-sample gain
 * ramp in one pass. With `enabled: false`, process is the identity.
 */
export function createConditioner({
  sampleRate = 48000,
  highPassHz = CONDITIONING_DEFAULTS.highPassHz,
  targetRms = CONDITIONING_DEFAULTS.targetRms,
  minGain = CONDITIONING_DEFAULTS.minGain,
  maxGain = CONDITIONING_DEFAULTS.maxGain,
  gateRms = CONDITIONING_DEFAULTS.gateRms,
  attackTauMs = CONDITIONING_DEFAULTS.attackTauMs,
  releaseTauMs = CONDITIONING_DEFAULTS.releaseTauMs,
  levelRiseTauMs = CONDITIONING_DEFAULTS.levelRiseTauMs,
  levelFallTauMs = CONDITIONING_DEFAULTS.levelFallTauMs,
  enabled = true,
} = {}) {
  const c = highPassCoefficients(sampleRate, highPassHz);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  let gain = 1;
  let appliedGain = 1;
  // The level the gain steers from is smoothed asymmetrically (fast rise,
  // slow fall): it tracks recent *speech* level and ignores the troughs
  // between syllables instead of pumping the gain on every pause.
  let levelSmooth = null;
  return Object.freeze({
    get gain() { return gain; },
    get enabled() { return enabled; },
    reset() { x1 = x2 = y1 = y2 = 0; gain = 1; appliedGain = 1; levelSmooth = null; },
    update(rms, dtMs = 16) {
      if (!enabled) return 1;
      const level = Number(rms);
      if (!Number.isFinite(level) || level < 0) return gain;
      const dt = Math.max(0, dtMs);
      if (levelSmooth === null) levelSmooth = level;
      else {
        const tau = level > levelSmooth ? levelRiseTauMs : levelFallTauMs;
        levelSmooth += (level - levelSmooth) * (1 - Math.exp(-dt / tau));
      }
      if (levelSmooth < gateRms) return gain; // freeze in silence
      const desired = Math.min(maxGain, Math.max(minGain, targetRms / levelSmooth));
      const tau = desired > gain ? attackTauMs : releaseTauMs;
      const k = 1 - Math.exp(-dt / tau);
      gain += (desired - gain) * k;
      return gain;
    },
    process(samples) {
      const input = samples instanceof Float32Array ? samples : Float32Array.from(samples ?? []);
      if (!enabled) return Float32Array.from(input);
      const out = new Float32Array(input.length);
      const from = appliedGain;
      const to = gain;
      const step = input.length > 0 ? (to - from) / input.length : 0;
      let g = from;
      for (let i = 0; i < input.length; i += 1) {
        const x = input[i];
        const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        g += step;
        out[i] = y * g;
      }
      appliedGain = to;
      return out;
    },
  });
}

/**
 * What the browser actually did with a requested constraint, from
 * track.getSettings(). Absent key = the browser does not report it = we
 * cannot claim it is on. `effective` is true/false, or null when unknown.
 */
export function describeConstraintState(name, requested, settings) {
  const want = requested !== false;
  const reported = settings && typeof settings === "object" && Object.hasOwn(settings, name)
    ? settings[name] === true
    : null;
  if (!want) return Object.freeze({ name, requested: false, effective: false, supported: reported !== null, label: "off (your toggle)" });
  if (reported === true) return Object.freeze({ name, requested: true, effective: true, supported: true, label: "on (browser-confirmed)" });
  if (reported === false) return Object.freeze({ name, requested: true, effective: false, supported: true, label: "requested but browser reports off" });
  return Object.freeze({ name, requested: true, effective: null, supported: false, label: "unavailable in this browser — nothing is being suppressed by the browser" });
}

/** The three getUserMedia constraints this module manages, in display order. */
export const CONDITIONING_CONSTRAINTS = Object.freeze(["noiseSuppression", "autoGainControl", "echoCancellation"]);

/**
 * Decide the capture graph shape. Pure: given what the context can build,
 * say whether we condition or pass the raw stream through untouched.
 */
export function planConditioning({ enabled = true, context = null } = {}) {
  if (!enabled) return Object.freeze({ mode: "raw", reason: "conditioning disabled by the caller" });
  const canFilter = typeof context?.createBiquadFilter === "function";
  const canTap = typeof context?.createMediaStreamDestination === "function";
  if (!context || !canFilter || !canTap) {
    return Object.freeze({ mode: "raw", reason: "this browser's Web Audio cannot build the conditioning graph (no BiquadFilter/MediaStreamDestination); recording the raw stream" });
  }
  return Object.freeze({ mode: "conditioned", reason: null });
}

/**
 * Build source → high-pass → gain → (analyser tap + recorder destination).
 * Never connects to context.destination: no mic monitoring, no feedback.
 * Throws when the context cannot build the graph; the caller degrades to raw.
 */
export function buildConditioningGraph(context, source, { highPassHz = CONDITIONING_DEFAULTS.highPassHz } = {}) {
  const plan = planConditioning({ enabled: true, context });
  if (plan.mode !== "conditioned") throw new Error(plan.reason);
  const highPass = context.createBiquadFilter();
  highPass.type = "highpass";
  highPass.frequency.value = highPassHz;
  highPass.Q.value = 0.707;
  const gain = context.createGain();
  gain.gain.value = 1;
  const destination = context.createMediaStreamDestination();
  source.connect(highPass);
  highPass.connect(gain);
  gain.connect(destination);
  return Object.freeze({
    highPass,
    gain,
    destination,
    /** Conditioned stream for the recorder; null-safe access via .stream. */
    get stream() { return destination.stream; },
    // The analyser taps the high-pass output, *before* the gain: levels and
    // endpointing then see the room as-is (minus rumble), and the gain
    // feedback loop steers from the un-amplified signal it is correcting.
    connectAnalyser(analyser) { highPass.connect(analyser); },
    setGain(value) { gain.gain.setTargetAtTime(Math.min(CONDITIONING_DEFAULTS.maxGain, Math.max(CONDITIONING_DEFAULTS.minGain, value)), context.currentTime, 0.03); },
    disconnect() {
      try { source.disconnect(); } catch { /* already gone */ }
      try { highPass.disconnect(); } catch { /* already gone */ }
      try { gain.disconnect(); } catch { /* already gone */ }
    },
  });
}
