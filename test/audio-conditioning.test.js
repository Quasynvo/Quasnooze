/**
 * audio-conditioning.test.js — local denoise + gain before recognition (#185).
 *
 * The fixture is synthetic and seeded: a harmonic "voice" (syllable envelope,
 * gliding f0) alone (clean) and buried in fan rumble + hiss (noisy). The
 * metric is magnitude-spectrum SNR against the known clean signal (Goertzel
 * magnitudes at log-spaced frequencies, gain fitted) — phase-insensitive,
 * which is what a recogniser front-end sees. Published baseline for this
 * fixture (docs/VOICE.md): raw noisy ≈ −5.7 dB; conditioning must improve it
 * by ≥3 dB here (measured ≈ +5.6 dB) and leave clean audio within ≥18 dB of
 * itself (measured ≈ 20 dB — the residue is the high-pass skirt + gain ride,
 * not lost words). This is a proxy measured on synthetic audio, labelled as
 * such; the hypothesis-corpus WER baseline is docs/SPEECH-BASELINE-V1.md.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const {
  CONDITIONING_DEFAULTS, CONDITIONING_CONSTRAINTS,
  highPassCoefficients, createConditioner, describeConstraintState,
  planConditioning, buildConditioningGraph,
} = await import("../public/audio-conditioning.js");

const RATE = 16000;
const SECONDS = 2;
const N = RATE * SECONDS;

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

function cleanSignal() {
  const out = new Float32Array(N);
  for (let i = 0; i < N; i += 1) {
    const t = i / RATE;
    const seg = Math.floor(t / 0.45);
    const ph = (t - seg * 0.45) / 0.45;
    const env = ph < 0.15 ? ph / 0.15 : ph > 0.8 ? (1 - ph) / 0.2 : 1;
    const f0 = 110 + 30 * Math.sin(t * 0.7);
    let v = 0;
    for (let k = 1; k <= 12; k += 1) v += Math.sin(2 * Math.PI * f0 * k * t) / Math.pow(k, 0.8);
    out[i] = v * env;
  }
  let sum = 0;
  for (const v of out) sum += v * v;
  const scale = 0.11 / Math.sqrt(sum / N);
  for (let i = 0; i < N; i += 1) out[i] *= scale;
  return out;
}

function noisySignal(clean) {
  const rnd = seededRandom(1234567);
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 0.5;
  const out = new Float32Array(N);
  for (let i = 0; i < N; i += 1) {
    const t = i / RATE;
    out[i] = clean[i]
      + 0.30 * Math.sin(2 * Math.PI * 55 * t)
      + 0.20 * Math.sin(2 * Math.PI * 110 * t)
      + gauss() * 0.05;
  }
  return out;
}

const FREQS = [];
for (let f = 40; f <= 8000; f *= 1.18) FREQS.push(f);

function goertzelMagnitudes(x) {
  return FREQS.map((f) => {
    const coeff = 2 * Math.cos((2 * Math.PI * f) / RATE);
    let s0 = 0, s1 = 0, s2 = 0;
    for (let i = 0; i < x.length; i += 1) { s0 = x[i] + coeff * s1 - s2; s2 = s1; s1 = s0; }
    return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2));
  });
}

function magnitudeSnrDb(referenceMagnitudes, x) {
  const X = goertzelMagnitudes(x);
  let cc = 0, xc = 0;
  for (let k = 0; k < FREQS.length; k += 1) { cc += referenceMagnitudes[k] ** 2; xc += X[k] * referenceMagnitudes[k]; }
  const g = xc / cc;
  let sig = 0, res = 0;
  for (let k = 0; k < FREQS.length; k += 1) {
    sig += (g * referenceMagnitudes[k]) ** 2;
    const d = X[k] - g * referenceMagnitudes[k];
    res += d * d;
  }
  return 10 * Math.log10(sig / res);
}

function condition(input, opts = {}) {
  const cond = createConditioner({ sampleRate: RATE, ...opts });
  const out = new Float32Array(N);
  const BLOCK = 160; // 10 ms, the analyser-frame cadence the page steers from
  for (let off = 0; off < N; off += BLOCK) {
    const blk = input.subarray(off, off + BLOCK);
    let ss = 0;
    for (const v of blk) ss += v * v;
    cond.update(Math.sqrt(ss / blk.length), (BLOCK / RATE) * 1000);
    out.set(cond.process(blk), off);
  }
  return { out, gain: cond.gain };
}

const clean = cleanSignal();
const noisy = noisySignal(clean);
const cleanMags = goertzelMagnitudes(clean);

/* ─────────────────────────────── fixture outcomes ─────────────────────────────── */

test("noisy fixture: conditioning improves recogniser-input spectrum by ≥3 dB", () => {
  const rawDb = magnitudeSnrDb(cleanMags, noisy);
  const { out } = condition(noisy);
  const conditionedDb = magnitudeSnrDb(cleanMags, out);
  assert.ok(conditionedDb - rawDb >= 3, `improvement ${(conditionedDb - rawDb).toFixed(2)} dB < 3 dB (raw ${rawDb.toFixed(2)}, conditioned ${conditionedDb.toFixed(2)})`);
});

test("clean fixture: conditioning is near-transparent (≥18 dB vs itself)", () => {
  const { out, gain } = condition(clean);
  const db = magnitudeSnrDb(cleanMags, out);
  assert.ok(db >= 18, `clean fidelity ${db.toFixed(2)} dB < 18 dB`);
  assert.ok(gain > 0.7 && gain < 1.8, `end gain ${gain.toFixed(2)} wandered away from unity`);
});

test("bypass is exact identity — the degraded path adds nothing", () => {
  const cond = createConditioner({ sampleRate: RATE, enabled: false });
  const out = cond.process(noisy.subarray(0, 1600));
  assert.deepEqual([...out], [...noisy.subarray(0, 1600)]);
  assert.equal(cond.update(0.5, 100), 1);
});

/* ─────────────────────────────── conditioner units ─────────────────────────────── */

test("high-pass coefficients reject rumble and pass speech frequencies", () => {
  const cond = createConditioner({ sampleRate: RATE });
  const rmsOf = (a) => { let s = 0; for (let i = a.length / 2; i < a.length; i += 1) s += a[i] * a[i]; return Math.sqrt(s / (a.length / 2)); };
  const sine = (f) => { const a = new Float32Array(RATE); for (let i = 0; i < RATE; i += 1) a[i] = Math.sin((2 * Math.PI * f * i) / RATE); return a; };
  const low = rmsOf(cond.process(sine(30)));
  const high = rmsOf(cond.process(sine(1000)));
  assert.ok(low < 0.15, `30 Hz should be attenuated, rms ${low.toFixed(3)}`);
  assert.ok(high > 0.65, `1 kHz should pass, rms ${high.toFixed(3)}`);
  const c = highPassCoefficients(RATE, 85);
  assert.ok(c.b0 > 0 && c.a2 > 0 && c.a2 < 1);
});

test("gain freezes in silence instead of pumping the room tone", () => {
  const cond = createConditioner({ sampleRate: RATE });
  for (let i = 0; i < 20; i += 1) cond.update(0.2, 100); // loud speech for 2 s
  const loudGain = cond.gain;
  assert.ok(loudGain < 1, "loud speech should pull gain down toward target");
  for (let i = 0; i < 80; i += 1) cond.update(0.0005, 100); // 8 s of near-silence
  const frozen = cond.gain;
  cond.update(0.0005, 100);
  assert.equal(cond.gain, frozen, "gain moved during silence");
});

test("conditioning cost is one cheap pass (well under a core-second per 10 s)", () => {
  const cond = createConditioner({ sampleRate: 48000 });
  const block = new Float32Array(480);
  for (let i = 0; i < block.length; i += 1) block[i] = Math.sin(i / 7) * 0.2;
  const started = performance.now();
  for (let b = 0; b < 1000; b += 1) { cond.update(0.1, 10); cond.process(block); }
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `10 s of audio took ${elapsed.toFixed(0)} ms to condition`);
});

/* ─────────────────────────────── honest constraint state ─────────────────────────────── */

test("constraint state never claims more than getSettings() reports", () => {
  assert.equal(describeConstraintState("noiseSuppression", true, { noiseSuppression: true }).label, "on (browser-confirmed)");
  const unavailable = describeConstraintState("noiseSuppression", true, {});
  assert.equal(unavailable.effective, null);
  assert.match(unavailable.label, /unavailable/);
  const refused = describeConstraintState("autoGainControl", true, { autoGainControl: false });
  assert.equal(refused.effective, false);
  assert.match(refused.label, /browser reports off/);
  const off = describeConstraintState("echoCancellation", false, { echoCancellation: true });
  assert.equal(off.effective, false);
  assert.match(off.label, /your toggle/);
  assert.deepEqual([...CONDITIONING_CONSTRAINTS], ["noiseSuppression", "autoGainControl", "echoCancellation"]);
});

test("planConditioning degrades to raw when the graph cannot be built", () => {
  assert.equal(planConditioning({ enabled: true, context: null }).mode, "raw");
  assert.equal(planConditioning({ enabled: false, context: {} }).mode, "raw");
  const full = { createBiquadFilter() {}, createMediaStreamDestination() {} };
  assert.equal(planConditioning({ enabled: true, context: full }).mode, "conditioned");
  const partial = { createBiquadFilter() {} };
  const plan = planConditioning({ enabled: true, context: partial });
  assert.equal(plan.mode, "raw");
  assert.match(plan.reason, /raw stream/);
});

/* ─────────────────────────────── graph wiring (fake context) ─────────────────────────────── */

function fakeNode(extra = {}) {
  return {
    connectedTo: [],
    disconnected: false,
    connect(node) { this.connectedTo.push(node); },
    disconnect() { this.disconnected = true; },
    ...extra,
  };
}

test("graph: source → high-pass → gain → recorder tap; analyser taps pre-gain; nothing reaches destination", () => {
  const source = fakeNode();
  const highPass = fakeNode({ type: "", frequency: { value: 0 }, Q: { value: 0 } });
  const gainNode = fakeNode({ gain: { value: 1, setTargetAtTime(v) { this.value = v; } } });
  const destination = fakeNode({ stream: { fakeStream: true } });
  const analyser = fakeNode();
  const context = {
    currentTime: 0,
    createBiquadFilter: () => highPass,
    createGain: () => gainNode,
    createMediaStreamDestination: () => destination,
  };
  const graph = buildConditioningGraph(context, source);
  assert.deepEqual(source.connectedTo, [highPass]);
  assert.deepEqual(highPass.connectedTo, [gainNode]);
  assert.deepEqual(gainNode.connectedTo, [destination]);
  assert.equal(highPass.type, "highpass");
  assert.equal(highPass.frequency.value, CONDITIONING_DEFAULTS.highPassHz);
  graph.connectAnalyser(analyser);
  assert.deepEqual(highPass.connectedTo, [gainNode, analyser], "analyser taps pre-gain, after the gain node");
  assert.equal(graph.stream, destination.stream);
  graph.setGain(99);
  assert.equal(gainNode.gain.value, CONDITIONING_DEFAULTS.maxGain, "gain clamped to the ceiling");
  graph.setGain(0.01);
  assert.equal(gainNode.gain.value, CONDITIONING_DEFAULTS.minGain, "gain clamped to the floor");
  graph.disconnect();
  assert.equal(source.disconnected, true);
});

/* ─────────────────────────────── source-level guarantees ─────────────────────────────── */

test("no audio path connects to the speakers (no mic monitoring trickery)", () => {
  for (const file of ["public/audio-input.js", "public/audio-conditioning.js"]) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.ok(!/\.connect\(\s*(context|ctx)\.destination/.test(src), `${file} connects a node to the speaker destination`);
  }
  const graph = readFileSync(new URL("../public/audio-conditioning.js", import.meta.url), "utf8");
  assert.match(graph, /createMediaStreamDestination\(\)/, "the recorder tap is a MediaStreamDestination, explicitly");
  assert.match(graph, /gain\.connect\(destination\)/);
});

test("the page exposes the three toggles, persists them, and renders honest state", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const id of ["condNS", "condAGC", "condEcho", "condState"]) {
    assert.match(html, new RegExp(`id="${id}"`), `index.html missing #${id}`);
  }
  assert.match(html, /quasnooze\.voice\.conditioning/, "toggles persist under a named key");
  assert.match(html, /constraints: readCondPrefs\(\)/, "capture sites pass the toggles through");
  assert.match(html, /session\.recordStream/, "recorders tap the conditioned stream");
  assert.match(html, /renderCondState\(session\.conditioning\)/, "session state is rendered after capture starts");
  assert.match(html, /unavailable/, "the state line can say unavailable instead of pretending on");
  // All three recorder sites use the conditioned tap, none the raw stream alone.
  const recorders = html.match(/new MediaRecorder\(session\.recordStream/g) || [];
  assert.equal(recorders.length, 3);
  assert.ok(!/new MediaRecorder\(session\.stream/.test(html), "a recorder still taps the raw stream");
});

test("the analysis path requests the three constraints from caller toggles, defaulting on", () => {
  const src = readFileSync(new URL("../public/audio-input.js", import.meta.url), "utf8");
  assert.match(src, /noiseSuppression: !!wanted\.noiseSuppression/);
  assert.match(src, /autoGainControl: !!wanted\.autoGainControl/);
  assert.match(src, /echoCancellation: !!wanted\.echoCancellation/);
  assert.match(src, /recordStream/);
  assert.match(src, /getSettings/);
});
