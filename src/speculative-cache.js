/** Memory-only, session-bound preview ids with TTL, bounds, and exactly-once telemetry. */
import { randomBytes } from "node:crypto";

export class SpeculativePreviewCache {
  constructor({
    now = () => Date.now(),
    ttlMs = 30_000,
    maxEntries = 32,
    perMinuteCap = 60,
    onTelemetry = null,
    makeId = () => randomBytes(18).toString("base64url"),
  } = {}) {
    this.now = now;
    this.ttlMs = Math.max(1, Number(ttlMs) || 30_000);
    this.maxEntries = Math.max(1, Math.floor(Number(maxEntries) || 32));
    this.perMinuteCap = Math.max(0, Math.floor(Number(perMinuteCap) || 0));
    this.onTelemetry = onTelemetry;
    this.makeId = makeId;
    this.entries = new Map();
    this.telemetry = {
      speculativeStarted: 0,
      speculativeAdopted: 0,
      speculativeDiscarded: 0,
      speculativeCapped: 0,
    };
    this._minuteBucket = this._bucket(now());
    this._startedInBucket = 0;
  }

  _bucket(t) {
    return Math.floor(t / 60_000);
  }

  _bump(key, sessionId) {
    this.telemetry[key] += 1;
    try {
      this.onTelemetry?.({
        kind: "speculative",
        sessionId,
        channel: "web",
        [key]: 1,
      });
    } catch {
    }
  }

  _reservation(sessionId) {
    let settled = false;
    return {
      sessionId,
      settle: (adopted) => {
        if (settled) return false;
        settled = true;
        this._bump(adopted ? "speculativeAdopted" : "speculativeDiscarded", sessionId);
        return true;
      },
    };
  }

  _purge() {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, entry] of this.entries) {
      if (entry.createdAt <= cutoff) {
        this.entries.delete(id);
        entry.reservation.settle(false);
      }
    }
  }

  reserve(sessionId) {
    this._purge();
    const bucket = this._bucket(this.now());
    if (bucket !== this._minuteBucket) {
      this._minuteBucket = bucket;
      this._startedInBucket = 0;
    }
    if (this._startedInBucket >= this.perMinuteCap) {
      this._bump("speculativeCapped", sessionId);
      return { ok: false, reason: "capped" };
    }
    this._startedInBucket += 1;
    this._bump("speculativeStarted", sessionId);
    return { ok: true, reservation: this._reservation(sessionId) };
  }

  put(sessionId, preview, reservation) {
    this._purge();
    while (this.entries.size >= this.maxEntries) {
      const [oldestId, oldest] = this.entries.entries().next().value;
      this.entries.delete(oldestId);
      oldest.reservation.settle(false);
    }
    const id = this.makeId();
    const createdAt = this.now();
    this.entries.set(id, { id, sessionId, preview, reservation, createdAt });
    return { id, expiresAt: createdAt + this.ttlMs };
  }

  take(sessionId, id) {
    this._purge();
    const entry = this.entries.get(id);
    if (!entry || entry.sessionId !== sessionId) return null;
    this.entries.delete(id);
    return {
      ...entry.preview,
      cacheId: id,
      onOutcome: (adopted) => entry.reservation.settle(Boolean(adopted)),
    };
  }

  cancel(reservation) {
    reservation?.settle?.(false);
  }

  discard(sessionId, id) {
    const entry = this.entries.get(id);
    if (!entry || entry.sessionId !== sessionId) return false;
    this.entries.delete(id);
    entry.reservation.settle(false);
    return true;
  }

  get size() {
    this._purge();
    return this.entries.size;
  }

  snapshotTelemetry() {
    return { ...this.telemetry };
  }
}
