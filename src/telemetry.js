/**
 * telemetry.js — a local record of what each turn actually did.
 *
 * "Local" is the whole point: one append-only NDJSON file in data/, readable
 * with `tail`, never sent anywhere. There was no instrumentation at all before,
 * so "it got slow" and "it lied to me" had no artefact to look at — and the
 * honesty guard's false-positive rate, which decides whether the guard survives
 * contact with real users, could not be measured.
 *
 * What is recorded per turn: duration, rounds, tool count, approximate tokens,
 * guard flags, error class, and — since the voice budget became enforceable —
 * a `stages` object saying *where* the turn spent its time. Not the message
 * text — a log of everything you ever asked is a second copy of your
 * conversations with none of the protections.
 */
import { appendFileSync, statSync, renameSync, openSync, readSync, closeSync, fstatSync } from "node:fs";
import { join } from "node:path";
import { config, loadEnv } from "./config.js";
import { sanitizeTelemetryEvent } from "./guard.js";

const FILE = join(config.dataDir, "telemetry.ndjson");
const ROTATE_BYTES = 5 * 1024 * 1024;
const KEEP = 3;
const RING = 200;

/**
 * The five stages of one spoken turn, in the order they happen.
 *
 * Every value is a duration in whole milliseconds. Two anchors are in play and
 * that is deliberate: a browser and a server do not share a clock, so pretending
 * they do would produce a number nobody could defend. The client stages are
 * offsets from its own turn start (the microphone opening); `firstTokenMs` is
 * offset from the moment the request reached this server, which is the only
 * instant both sides can agree on.
 *
 * `captureEndMs` is the utterance length, not a latency: it is here so a long
 * sentence is not mistaken for a slow turn. It therefore has no target, which is
 * why the docs table says so in words instead of inventing one.
 */
export const STAGES = Object.freeze(["captureEndMs", "endpointMs", "transcriptMs", "firstTokenMs", "firstAudioMs"]);

/**
 * The budget this instrumentation exists to hold. Targets come from the voice
 * roadmap: endpoint and final transcript after the speaker stops, first token on
 * a local model, and first audio from the end of speech. `docs/VOICE.md` carries
 * the same table and a test asserts the two agree — a budget that only lives in
 * a doc is a wish.
 */
export const VOICE_BUDGET = Object.freeze({
  captureEndMs: { targetMs: null, from: "microphone opened", to: "speaker stopped", note: "utterance length, the anchor the client stages are measured from" },
  endpointMs: { targetMs: 300, from: "speaker stopped", to: "endpoint decided (utterance closed, final transcript accepted)" },
  transcriptMs: { targetMs: 300, from: "endpoint decided", to: "request written to the server" },
  firstTokenMs: { targetMs: 700, from: "request reached the server", to: "first assistant text ready to write" },
  firstAudioMs: { targetMs: 1200, from: "speaker stopped", to: "first local audio started" },
});

/**
 * Coerce whatever a client sent into the stage object, or into nothing.
 *
 * Rules, in order of how much damage the alternative does:
 *   - unknown keys are dropped, so a bug in one client cannot widen the schema
 *     and cannot smuggle text into the log;
 *   - a missing or non-numeric mark is `null`, never `0`, because a fabricated
 *     zero is a perfect score;
 *   - a real `0` is kept, because "the fast path answered in under a millisecond"
 *     is a measurement and a bench that cannot say zero is a bench that lies.
 */
export function normalizeStages(input) {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const out = {};
  for (const stage of STAGES) {
    const value = source[stage];
    out[stage] = typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  return out;
}

/** Merge marks into a stage object, first real mark wins. Never invents a zero. */
export function mergeStages(into, from) {
  for (const stage of STAGES) {
    if (into[stage] === null && Number.isFinite(from?.[stage])) into[stage] = Math.round(from[stage]);
  }
  return into;
}

/** The last few hundred records, kept in memory so /api/health is a read of RAM. */
const ring = [];
let loaded = false;
/**
 * Lines THIS process has appended to FILE (reset when rotation starts a fresh
 * file). loadTail skips exactly that many trailing file lines: they are
 * already in the ring via record(), and re-reading them would double-count
 * every early turn in the stage waterfall and the speculative counters.
 * (A second process writing the same file was never supported — the tail
 * read already assumed a single writer.)
 */
let ownFileLines = 0;

function loadTail() {
  if (loaded) return;
  loaded = true;

  // Open first, then fstat the descriptor. Asking the path how big it is and
  // then opening it is a check-then-use window: the file can change in between,
  // and the read offset is then computed from a size that is no longer true.
  let fd;
  try {
    fd = openSync(FILE, "r");
  } catch {
    return; // no file yet, which is the normal first run
  }
  try {
    const size = fstatSync(fd).size;
    if (!size) return;
    const start = Math.max(0, size - 64 * 1024);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n").filter(Boolean);
    // The first line is very likely a partial record after a tail read. The
    // trailing ownFileLines lines were written by this process and are
    // already in the ring — loading them again counted them twice.
    const own = Math.min(ownFileLines, lines.length);
    const loadable = lines.slice(start === 0 ? 0 : 1, lines.length - own);
    for (const line of loadable.slice(-RING)) {
      try {
        ring.push(JSON.parse(line));
      } catch {
        /* a torn final line from a crash — skip it, it is not a fact */
      }
    }
  } catch {
    /* telemetry is never worth failing a turn over */
  } finally {
    try {
      closeSync(fd);
    } catch {}
  }
}

function rotate() {
  try {
    if (statSync(FILE).size < ROTATE_BYTES) return;
    for (let i = KEEP; i > 1; i--) {
      const from = `${FILE}.${i - 1}`;
      const to = `${FILE}.${i}`;
      try {
        renameSync(from, to);
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
      }
    }
    renameSync(FILE, `${FILE}.1`);
    ownFileLines = 0; // fresh file: nothing in it is ours yet
  } catch {
    /* if rotation fails we just keep appending */
  }
}

/**
 * Issue #173: the per-stage waterfall can be switched off with
 * `QUASNOOZE_TELEMETRY_STAGES=off` (the legacy `PINCH_` spelling reaches it
 * too). A record then matches the pre-stage format exactly — no `stages` key,
 * not a null object — because a disabled feature that leaves its shadow in the
 * log is a feature nobody can turn off. The .env file is read once, here; a
 * shell export is checked at record time so a one-off run can flip it without
 * a fresh import.
 */
const fileStageFlag = loadEnv().QUASNOOZE_TELEMETRY_STAGES ?? "";
function stageRecordingDisabled() {
  const raw = process.env.QUASNOOZE_TELEMETRY_STAGES ?? process.env.PINCH_TELEMETRY_STAGES ?? fileStageFlag;
  return /^(0|false|off|no)$/i.test(String(raw ?? "").trim());
}

/** Record one turn. Never throws: instrumentation must not break the product. */
export function record(event) {
  const safe = sanitizeTelemetryEvent(event);
  const entry = { at: new Date().toISOString(), ...safe };
  // Normalise at the door. Every other layer can be careless about shape; this
  // one cannot, because this is the object that reaches the disk.
  if (event && typeof event === "object" && Object.hasOwn(event, "stages")) {
    entry.stages = normalizeStages(event.stages);
  }
  if (entry.stages && stageRecordingDisabled()) delete entry.stages;
  ring.push(entry);
  if (ring.length > RING) ring.shift();
  try {
    rotate();
    appendFileSync(FILE, `${JSON.stringify(entry)}\n`);
    ownFileLines += 1;
  } catch {
    /* a full disk is the user's problem, not this turn's */
  }
  return entry;
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : null);

/**
 * The rolling window for per-stage percentiles (issue #173): p50/p95 over the
 * last 50 turns, never over the whole ring. A waterfall that averages in a
 * turn from three days ago cannot say whether yesterday's change helped.
 */
export const STAGE_WINDOW = 50;

/** The last `limit` turn records, in order. Loads the ring once, as ever. */
function recentTurns(limit = STAGE_WINDOW) {
  loadTail();
  return ring.filter((record) => record.kind === "turn").slice(-limit);
}

/**
 * Per-stage p50/p95 over the records that actually carry that stage.
 *
 * The sample count is part of the answer, not a detail: a p95 over four turns is
 * four turns, and a reader who cannot see that will believe the number. A stage
 * with no samples reports `null` percentiles rather than zeroes for the same
 * reason a missing mark does.
 */
export function stageStats(records) {
  const rows = Array.isArray(records) ? records : null;
  const source = rows ?? (loadTail(), ring);
  const out = {};
  for (const stage of STAGES) {
    const budget = VOICE_BUDGET[stage];
    const values = [];
    for (const record of source) {
      if (record?.kind !== "turn") continue;
      const value = record.stages?.[stage];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) values.push(value);
    }
    values.sort((a, b) => a - b);
    out[stage] = {
      samples: values.length,
      p50: pct(values, 50),
      p95: pct(values, 95),
      targetMs: budget.targetMs,
      // How often the budget was missed. A target nobody counts against is a
      // slogan; this is the count.
      overTarget: budget.targetMs === null ? null : values.filter((value) => value > budget.targetMs).length,
      from: budget.from,
      to: budget.to,
    };
  }
  return out;
}

/** The block `quasnooze health --json` prints. Local measurements, one machine. */
/**
 * The speculative-prefetch counters (issue #179): started / adopted /
 * discarded / capped. The server records one delta event per outcome
 * (`{ kind: "speculative", speculativeStarted: 1 }` and friends, counters
 * only — never a transcript or an answer), so the honest aggregate is a sum
 * over the ring. Sums, not last-wins: a snapshot-shaped record would still
 * add, but nothing in the server path writes one.
 *
 * Rates are `null` until something has actually started: an adoption rate
 * over zero starts is not 0%, it is unmeasured — the same rule as a missing
 * stage mark. The discard rate is the honest cost of the feature (wasted
 * provisional calls per started call), and the capped count is how often the
 * per-minute ceiling refused a start, so the cap is visible here rather than
 * only in the cache that enforced it.
 */
export const SPECULATIVE_COUNTERS = Object.freeze([
  "speculativeStarted",
  "speculativeAdopted",
  "speculativeDiscarded",
  "speculativeCapped",
]);

export function speculativeStats(records) {
  const source = Array.isArray(records) ? records : (loadTail(), ring);
  const totals = {
    speculativeStarted: 0,
    speculativeAdopted: 0,
    speculativeDiscarded: 0,
    speculativeCapped: 0,
  };
  for (const record of source) {
    if (record?.kind !== "speculative") continue;
    for (const key of SPECULATIVE_COUNTERS) {
      const value = record[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) totals[key] += value;
    }
  }
  const ratio = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 1000 : null);
  return {
    ...totals,
    adoptionRate: ratio(totals.speculativeAdopted, totals.speculativeStarted),
    discardRate: ratio(totals.speculativeDiscarded, totals.speculativeStarted),
  };
}

export function latencyReport() {
  const turns = recentTurns();
  const stages = stageStats(turns);
  // The slowest stage is named, with its sample count: a waterfall that does
  // not say where to look is a table. Only stages with samples compete — a
  // stage whose mark never happened is missing, not fast.
  let slowest = null;
  for (const stage of STAGES) {
    const row = stages[stage];
    if (row.samples > 0 && Number.isFinite(row.p50) && (!slowest || row.p50 > slowest.p50)) {
      slowest = { stage, p50: row.p50, samples: row.samples };
    }
  }
  return {
    source: `data/telemetry.ndjson (rolling window of the last ${STAGE_WINDOW} turns from the in-memory ring)`,
    scope: "local measurements from this machine; not a cross-device benchmark",
    window: STAGE_WINDOW,
    turns: turns.length,
    marked: turns.filter((turn) => STAGES.some((stage) => typeof turn.stages?.[stage] === "number")).length,
    stages,
    slowest,
    // Issue #179: what speculation did alongside the turns above — started,
    // adopted, discarded, capped. Summed over the whole loaded ring rather
    // than the 50-turn stage window: speculative events are sparse, and a
    // rate over the last 50 *turns* would mostly measure their absence.
    speculative: speculativeStats(),
  };
}

/**
 * Issue #173 — the regression gate. A stage has regressed when its p50 sits
 * more than `tolerance` above the baseline's. Both sides need `minSamples`
 * turns: a p50 over four turns is four turns, and a gate that fires on noise
 * teaches people to ignore it. Stages the baseline never measured are skipped,
 * not guessed.
 */
export function stageRegressions(current, baseline, { tolerance = 0.2, minSamples = 50 } = {}) {
  const regressions = [];
  for (const stage of STAGES) {
    const now = current?.[stage];
    const was = baseline?.[stage];
    if (!now || !was) continue;
    if (!Number.isFinite(now.p50) || !Number.isFinite(was.p50)) continue;
    if ((now.samples ?? 0) < minSamples || (was.samples ?? 0) < minSamples) continue;
    if (was.p50 <= 0) continue;
    if (now.p50 > was.p50 * (1 + tolerance)) {
      regressions.push({
        stage,
        baselineP50: was.p50,
        currentP50: now.p50,
        samples: now.samples,
        overByPercent: Math.round((now.p50 / was.p50 - 1) * 1000) / 10,
      });
    }
  }
  return regressions;
}

/**
 * The verdict `npm run health -- --stages-check` acts on. Four states, because
 * they fail differently: no baseline is a setup mistake (loud), too few samples
 * is an honest skip (quiet), ok is the goal, regressed names the stage.
 */
export function evaluateStageCheck({ current, baseline, tolerance = 0.2, minSamples = 50 } = {}) {
  if (!baseline || typeof baseline !== "object") {
    return { status: "no-baseline", checked: [], regressions: [], tolerance, minSamples };
  }
  const checked = STAGES.filter((stage) => {
    const now = current?.[stage];
    const was = baseline?.[stage];
    return Boolean(
      now && was &&
      Number.isFinite(now.p50) && Number.isFinite(was.p50) &&
      (now.samples ?? 0) >= minSamples && (was.samples ?? 0) >= minSamples &&
      was.p50 > 0,
    );
  });
  if (!checked.length) {
    return { status: "insufficient", checked: [], regressions: [], tolerance, minSamples };
  }
  const regressions = stageRegressions(current, baseline, { tolerance, minSamples });
  return { status: regressions.length ? "regressed" : "ok", checked, regressions, tolerance, minSamples };
}

export const STAGE_BASELINE_KIND = "quasnooze-stage-baseline";

/**
 * The committed/local stage baseline: durations only — p50, p95 and the sample
 * count per stage — never a target (targets live in code) and never a raw
 * value from a turn (this document is meant to be committed and read).
 */
export function stageBaselineDocument(stages, { window = STAGE_WINDOW, recordedAt = new Date().toISOString() } = {}) {
  const out = {};
  for (const stage of STAGES) {
    const row = stages?.[stage];
    out[stage] = row
      ? { p50: row.p50 ?? null, p95: row.p95 ?? null, samples: row.samples ?? 0 }
      : { p50: null, p95: null, samples: 0 };
  }
  return { kind: STAGE_BASELINE_KIND, schema_version: 1, recorded_at: recordedAt, window, stages: out };
}

/**
 * A summary small enough to sit in /api/health.
 *
 * p50/p95 of the last turns, plus the two rates that matter operationally: how
 * often a turn errors, and how often the honesty guard raises a flag (a number
 * that is worthless if it is always 0 and useless if it is always 1).
 */
export function stats() {
  loadTail();
  const turns = ring.filter((r) => r.kind === "turn");
  if (!turns.length) return { turns: 0 };

  const durations = turns.map((t) => t.ms).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  const guards = turns.filter((t) => (t.guardFlags || 0) > 0).length;
  const errors = turns.filter((t) => t.error).length;
  // Interrupted turns (`outcome: "interrupted"`, null error) are counted on
  // their own line — never inside errors. The two rates answer different
  // questions: "how often did it break?" and "how often did someone stop it?"
  const interrupts = turns.filter((t) => t.outcome === "interrupted").length;
  // Clarifications (issue #171): dangerous actions paused for one bounded
  // question instead of run on a guess. Their own event kind — the count is
  // the measurement, and the spoken text is never part of it.
  const clarifications = ring.filter((r) => r.kind === "clarification").length;

  return {
    turns: turns.length,
    p50Ms: pct(durations, 50),
    p95Ms: pct(durations, 95),
    errorRate: Number((errors / turns.length).toFixed(3)),
    interrupted: interrupts,
    interruptedRate: Number((interrupts / turns.length).toFixed(3)),
    clarifications,
    clarificationRate: Number((clarifications / turns.length).toFixed(3)),
    guardFlagRate: Number((guards / turns.length).toFixed(3)),
    avgRounds: Number((turns.reduce((n, t) => n + (t.rounds || 0), 0) / turns.length).toFixed(2)),
    // How many shell commands ran without a prompt because the risk tier proved
    // them read-only. If this stays 0, the tiers are off or unused; if it equals
    // total tool calls, something is wrong with the classifier.
    autoTotal: turns.reduce((n, t) => n + (t.auto || 0), 0),
    avgTokens: Math.round(turns.reduce((n, t) => n + (t.tokens || 0), 0) / turns.length),
    // Where the turn spent its time. Rolling window (issue #173): the last 50
    // turns, five rows, each with its own sample count — see stageStats() for
    // why the count travels with the number.
    stages: stageStats(recentTurns()),
  };
}

/** For tests and for anyone who wants to start clean. */
export function reset() {
  ring.length = 0;
  loaded = true;
}

export const TELEMETRY_FILE = FILE;
