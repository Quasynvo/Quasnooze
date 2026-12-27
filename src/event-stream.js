/**
 * event-stream.js — bounded per-session SSE replay buffers, monotonic event IDs,
 * idempotent turn submission, and channel delivery deduplication (issue #321).
 *
 * Pure in-memory primitives with strict session isolation and hard count/TTL
 * bounds. Nothing here can execute a tool, bypass approvals, or leak events
 * from one session to another.
 */
import { randomBytes } from "node:crypto";

export const STREAM_DEFAULTS = Object.freeze({
  maxEvents: 500,
  maxAgeMs: 5 * 60_000,
  maxTurns: 64,
  idempotencyTtlMs: 5 * 60_000,
  maxIdempotencyKeys: 500,
});

const EVENT_ID_RE = /^([a-zA-Z0-9_-]{1,64}):([1-9]\d{0,9})$/;
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,128}$/;

/** Strictly parse `<turnId>:<seq>` (1-based positive integer). */
export function parseEventId(raw) {
  if (typeof raw !== "string") return null;
  const m = EVENT_ID_RE.exec(raw.trim());
  if (!m) return null;
  const seq = Number(m[2]);
  if (!Number.isSafeInteger(seq) || seq < 1) return null;
  return { turnId: m[1], seq };
}

/** Validate an `Idempotency-Key` header/body value. Returns null when invalid or absent. */
export function normalizeIdempotencyKey(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!IDEMPOTENCY_KEY_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Create a bounded per-session replay store for resumable SSE turns.
 *
 * Each turn gets an opaque `turnId` and monotonic 1-based `seq` values (`<turnId>:<seq>`).
 * Replay is strictly scoped to `sessionId`: presenting another session's `Last-Event-ID`
 * always returns `{ status: "not_found", events: [], turn: null }`.
 */
export function createTurnStreamStore(options = {}) {
  const maxEvents = Math.max(1, Number(options.maxEvents ?? STREAM_DEFAULTS.maxEvents));
  const maxAgeMs = Math.max(1, Number(options.maxAgeMs ?? STREAM_DEFAULTS.maxAgeMs));
  const maxTurns = Math.max(1, Number(options.maxTurns ?? STREAM_DEFAULTS.maxTurns));
  const idempotencyTtlMs = Math.max(1, Number(options.idempotencyTtlMs ?? STREAM_DEFAULTS.idempotencyTtlMs));
  const maxIdempotencyKeys = Math.max(1, Number(options.maxIdempotencyKeys ?? STREAM_DEFAULTS.maxIdempotencyKeys));
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const makeTurnId = typeof options.makeTurnId === "function"
    ? options.makeTurnId
    : () => randomBytes(8).toString("hex");

  /** @type {Map<string, object>} turnId -> turn state (insertion order = LRU-ish) */
  const turns = new Map();
  /** @type {Map<string, { turnId: string, sessionId: string, expiresAt: number }>} */
  const idempotency = new Map();

  function pruneTurnEvents(turn, ts = now()) {
    const cutoff = ts - maxAgeMs;
    while (turn.events.length && turn.events[0].ts < cutoff) {
      turn.events.shift();
      turn.evictedBeforeSeq = turn.events.length ? turn.events[0].seq : turn.nextSeq;
    }
    while (turn.events.length > maxEvents) {
      turn.events.shift();
      turn.evictedBeforeSeq = turn.events.length ? turn.events[0].seq : turn.nextSeq;
    }
  }

  function pruneExpiredTurns(ts = now()) {
    const cutoff = ts - maxAgeMs;
    for (const [turnId, turn] of turns) {
      pruneTurnEvents(turn, ts);
      if (turn.status === "done" && turn.completedAt && turn.completedAt < cutoff && turn.subscribers.size === 0) {
        turns.delete(turnId);
      }
    }
    while (turns.size > maxTurns) {
      // Prefer evicting completed turns with no active subscribers first.
      let victim = null;
      for (const [turnId, turn] of turns) {
        if (turn.status === "done" && turn.subscribers.size === 0) {
          victim = turnId;
          break;
        }
      }
      if (!victim) victim = turns.keys().next().value;
      if (!victim) break;
      turns.delete(victim);
    }
  }

  function pruneIdempotency(ts = now()) {
    for (const [key, entry] of idempotency) {
      if (entry.expiresAt <= ts) idempotency.delete(key);
    }
    while (idempotency.size > maxIdempotencyKeys) {
      idempotency.delete(idempotency.keys().next().value);
    }
  }

  function scopedKey(sessionId, key) {
    return `${String(sessionId)}\0${String(key)}`;
  }

  function createTurn({ sessionId, resumable = false, idempotencyKey = null, abortController = new AbortController() }) {
    const ts = now();
    pruneExpiredTurns(ts);
    pruneIdempotency(ts);

    const turnId = makeTurnId();
    const turn = {
      turnId,
      sessionId: String(sessionId),
      resumable: Boolean(resumable),
      status: "running",
      nextSeq: 1,
      evictedBeforeSeq: 1,
      events: [],
      subscribers: new Set(),
      abortController,
      createdAt: ts,
      completedAt: null,
      emit(event, data) {
        const emitTs = now();
        const seq = turn.nextSeq++;
        const id = `${turn.turnId}:${seq}`;
        const entry = { id, seq, event: String(event), data, ts: emitTs };
        turn.events.push(entry);
        pruneTurnEvents(turn, emitTs);
        for (const sub of turn.subscribers) {
          try {
            sub.send(entry);
          } catch {
            turn.subscribers.delete(sub);
          }
        }
        return entry;
      },
      finish() {
        if (turn.status === "done") return;
        turn.status = "done";
        turn.completedAt = now();
        for (const sub of turn.subscribers) {
          try {
            sub.close();
          } catch {
            /* subscriber already gone */
          }
        }
        turn.subscribers.clear();
      },
      subscribe(sub) {
        if (turn.status === "done") {
          try { sub.close(); } catch { /* ignore */ }
          return () => {};
        }
        turn.subscribers.add(sub);
        return () => {
          turn.subscribers.delete(sub);
        };
      },
    };

    turns.set(turnId, turn);
    if (idempotencyKey) {
      idempotency.set(scopedKey(sessionId, idempotencyKey), {
        turnId,
        sessionId: String(sessionId),
        expiresAt: ts + idempotencyTtlMs,
      });
    }
    return turn;
  }

  /**
   * Look up an existing turn for `(sessionId, idempotencyKey)` or create a new one.
   * Never matches across sessions.
   */
  function acquireTurn({ sessionId, idempotencyKey = null, resumable = Boolean(idempotencyKey), abortController }) {
    const ts = now();
    pruneIdempotency(ts);
    const safeSession = String(sessionId);
    if (idempotencyKey) {
      const entry = idempotency.get(scopedKey(safeSession, idempotencyKey));
      if (entry && entry.sessionId === safeSession && entry.expiresAt > ts) {
        const existing = turns.get(entry.turnId) || null;
        if (existing && existing.sessionId === safeSession) {
          return { duplicate: true, evicted: false, turn: existing };
        }
        // Key is still inside TTL, so refuse to re-run tools even though the
        // replay buffer evicted the completed turn.
        return { duplicate: true, evicted: true, turn: null, turnId: entry.turnId };
      }
    }
    const turn = createTurn({ sessionId: safeSession, resumable, idempotencyKey, abortController });
    return { duplicate: false, evicted: false, turn };
  }

  /** Strictly session-scoped lookup. */
  function getTurn(sessionId, turnId) {
    if (!turnId) return null;
    const turn = turns.get(String(turnId));
    if (!turn || turn.sessionId !== String(sessionId)) return null;
    pruneTurnEvents(turn, now());
    return turn;
  }

  /**
   * Replay all buffered events after `lastEventId` (or after seq `0` if `turnId`
   * is passed directly without a `lastEventId`).
   *
   * Returns:
   *   - `{ status: "not_found", events: [], turn: null }` when unknown or another session's turn
   *   - `{ status: "evicted", evictedBeforeSeq, events, turn }` when any requested event was evicted
   *   - `{ status: "ok", events, turn }` when every event after `lastEventId` is intact
   */
  function replay(sessionId, lastEventId, expectedTurnId = null) {
    const parsed = parseEventId(lastEventId);
    const turnId = parsed ? parsed.turnId : expectedTurnId;
    if (!turnId) return { status: "not_found", events: [], turn: null };
    if (parsed && expectedTurnId && parsed.turnId !== expectedTurnId) {
      return { status: "not_found", events: [], turn: null };
    }
    const turn = getTurn(sessionId, turnId);
    if (!turn) return { status: "not_found", events: [], turn: null };

    const afterSeq = parsed ? parsed.seq : 0;
    const events = turn.events.filter((e) => e.seq > afterSeq);
    const evicted = afterSeq < turn.evictedBeforeSeq - 1;
    return {
      status: evicted ? "evicted" : "ok",
      evictedBeforeSeq: turn.evictedBeforeSeq,
      lastSeq: turn.nextSeq - 1,
      events,
      turn,
    };
  }

  /** Cancel a running turn scoped strictly to `sessionId`. */
  function cancelTurn(sessionId, turnId) {
    const turn = getTurn(sessionId, turnId);
    if (!turn) return { ok: false, reason: "not_found" };
    if (turn.status === "done") return { ok: true, alreadyDone: true };
    turn.abortController.abort();
    return { ok: true, alreadyDone: false };
  }

  return {
    createTurn,
    acquireTurn,
    getTurn,
    replay,
    cancelTurn,
    stats() {
      pruneExpiredTurns(now());
      pruneIdempotency(now());
      return {
        turns: turns.size,
        idempotencyKeys: idempotency.size,
        maxEvents,
        maxAgeMs,
        maxTurns,
        idempotencyTtlMs,
      };
    },
  };
}

/**
 * Bounded TTL deduplication cache for at-least-once channel deliveries
 * (Telegram, Discord, Slack, Matrix, WhatsApp).
 *
 * Scoped by `(channel, sessionId, messageId)`. Prevents concurrent or retried
 * inbound deliveries from running the agent or its tools twice.
 */
export function createDeliveryDedupe(options = {}) {
  const ttlMs = Math.max(1, Number(options.ttlMs ?? STREAM_DEFAULTS.idempotencyTtlMs));
  const maxEntries = Math.max(1, Number(options.maxEntries ?? 1000));
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  /** @type {Map<string, { expiresAt: number, status: string }>} */
  const seen = new Map();

  function prune(ts = now()) {
    for (const [k, v] of seen) {
      if (v.expiresAt <= ts) seen.delete(k);
    }
    while (seen.size > maxEntries) {
      seen.delete(seen.keys().next().value);
    }
  }

  function makeKey(channel, sessionId, messageId) {
    return `${String(channel || "")}\0${String(sessionId || "")}\0${String(messageId || "")}`;
  }

  return {
    /**
     * Attempt to claim a delivery key.
     * Returns `{ duplicate: false, key }` on first sight, or `{ duplicate: true, key }`
     * when already in-flight or completed inside TTL.
     */
    claim(channel, sessionId, messageId) {
      if (messageId === undefined || messageId === null || String(messageId).trim() === "") {
        return { duplicate: false, key: null };
      }
      const ts = now();
      prune(ts);
      const key = makeKey(channel, sessionId, String(messageId).trim());
      if (seen.has(key)) return { duplicate: true, key };
      seen.set(key, { expiresAt: ts + ttlMs, status: "in-flight" });
      return { duplicate: false, key };
    },
    complete(key) {
      if (!key || !seen.has(key)) return;
      seen.set(key, { expiresAt: now() + ttlMs, status: "done" });
    },
    release(key) {
      if (key) seen.delete(key);
    },
    clear() {
      seen.clear();
    },
    size() {
      prune(now());
      return seen.size;
    },
  };
}
