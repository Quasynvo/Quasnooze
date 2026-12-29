/** Issue #179 browser scheduler: stable, scored partials only; no conversation writes. */
export const SPECULATIVE_CLIENT_DEFAULTS = Object.freeze({
  stabilityMs: 400,
  confidenceBar: 0.88,
});

const valueOf = (value) => (typeof value === "function" ? value() : value);

export function createSpeculativeClient({
  fetch: fetchImpl = globalThis.fetch,
  sessionId = "",
  key = "",
  enabled = true,
  stabilityMs = SPECULATIVE_CLIENT_DEFAULTS.stabilityMs,
  confidenceBar = SPECULATIVE_CLIENT_DEFAULTS.confidenceBar,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
  AbortControllerImpl = globalThis.AbortController,
  cancel: cancelImpl = null,
} = {}) {
  let generation = 0;
  let timer = null;
  let current = null;
  let pending = null;

  function cancelServer(entry) {
    const id = entry?.id || entry?.preview?.id;
    if (!id || !cancelImpl) return;
    try {
      const result = cancelImpl(id, entry.sessionId);
      result?.catch?.(() => {});
    } catch { /* cancellation is best-effort; the server ttl is the backstop */ }
  }

  function invalidate({ preserveReady = false } = {}) {
    generation += 1;
    if (timer !== null) clearTimeoutImpl?.(timer);
    timer = null;
    const oldPending = pending;
    const oldCurrent = current;
    pending = null;
    current = null;
    if (oldPending?.controller) {
      try { oldPending.controller.abort(); } catch { /* already aborted */ }
    }
    oldPending?.resolve(null);
    if (oldPending?.id) cancelServer(oldPending);
    if (!preserveReady && oldCurrent?.id) cancelServer({ ...oldCurrent, sessionId: oldCurrent.sessionId });
  }

  function currentSession() {
    try { return String(valueOf(sessionId) || ""); } catch { return ""; }
  }

  function currentKey() {
    try { return String(valueOf(key) || ""); } catch { return ""; }
  }

  function isEnabled() {
    try { return valueOf(enabled) !== false; } catch { return false; }
  }

  function schedule(text, confidence) {
    const clean = String(text ?? "").replace(/\s+/g, " ").trim();
    const session = currentSession();
    if (!isEnabled() || !session || !clean || clean.length > 2000) {
      invalidate();
      return Promise.resolve(null);
    }

    const score = Number(confidence);
    if (!Number.isFinite(score) || score < confidenceBar || score > 1) {
      invalidate();
      return Promise.resolve(null);
    }

    if (current?.text === clean && current.sessionId === session) return Promise.resolve(current);
    if (pending?.text === clean && pending.sessionId === session) return pending.promise;

    invalidate();
    const myGeneration = generation;
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    const entry = { text: clean, sessionId: session, generation: myGeneration, promise, resolve, controller: null, id: null };
    pending = entry;
    timer = setTimeoutImpl(() => {
      timer = null;
      if (entry.generation !== generation || pending !== entry) {
        entry.resolve(null);
        return;
      }
      if (AbortControllerImpl) {
        try { entry.controller = new AbortControllerImpl(); } catch { entry.controller = null; }
      }
      const request = (async () => {
        try {
          const response = await fetchImpl("/api/voice/speculative", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(currentKey() ? { "x-quasnooze-key": currentKey() } : {}),
            },
            body: JSON.stringify({ sessionId: entry.sessionId, text: entry.text, confidence: score }),
            ...(entry.controller ? { signal: entry.controller.signal } : {}),
          });
          const data = await response?.json?.().catch(() => ({})) || {};
          if (!response?.ok || data.accepted !== true || typeof data.id !== "string" || !data.id) return null;
          return { id: data.id, text: entry.text, sessionId: entry.sessionId };
        } catch {
          return null;
        }
      })();
      request.then((preview) => {
        if (preview?.id) entry.id = preview.id;
        if (entry.generation !== generation || pending !== entry) {
          if (preview?.id) cancelServer({ id: preview.id, sessionId: entry.sessionId });
          entry.resolve(null);
          return;
        }
        pending = null;
        current = preview;
        entry.resolve(preview);
      }, () => entry.resolve(null));
    }, Math.max(0, Number(stabilityMs) || 0));
    return promise;
  }

  function take() {
    const session = currentSession();
    if ((current && current.sessionId !== session) || (pending && pending.sessionId !== session)) {
      invalidate();
      return null;
    }
    const id = current?.id || null;
    invalidate({ preserveReady: true });
    return id;
  }

  function cancel() {
    invalidate();
  }

  return Object.freeze({ schedule, take, cancel });
}
