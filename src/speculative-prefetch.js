/** Issue #179 text-only provisional turns: no tools, history writes, UI deltas, or cloud fallback. */

export function normalizeTranscript(text) {
  return String(text ?? "")
    .replace(/\b(\d+(?:\s\d+)+)\b/g, (group) => group.replace(/\s/g, "")) // join digit groups
    .replace(/[’']/g, "")
    .replace(/[.,!?;:…।]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function normalizedEditDistance(a, b) {
  const ta = normalizeTranscript(a).split(/\s+/).filter(Boolean);
  const tb = normalizeTranscript(b).split(/\s+/).filter(Boolean);
  if (ta.length === 0 && tb.length === 0) return 0;
  if (ta.length === 0 || tb.length === 0) return 1;
  if (ta.length > 512 || tb.length > 512) return 1;
  const m = ta.length;
  const n = tb.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const cur = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = ta[i - 1] === tb[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n] / Math.max(m, n);
}

export function isToolCallFree(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const fields = [
    "toolCalls", "tool_calls", "toolCall", "tool_call",
    "functionCall", "function_call", "toolCallId", "tool_call_id",
  ];
  for (const field of fields) {
    if (!Object.hasOwn(result, field)) continue;
    if (!Array.isArray(result[field]) || result[field].length !== 0) return false;
  }
  return true;
}

export function isAdoptableTextResult(result) {
  return isToolCallFree(result) && typeof result.content === "string" && result.content.trim().length > 0;
}

/**
 * Serialise messages for the adoption-equality check, ignoring the system
 * prompt's clock line. buildTalkPrompt/buildSystemPrompt stamp the current
 * time ("Time: …" / "- Date and time: …"), so a preview built in one second
 * and adopted in the next would otherwise compare unequal and be discarded
 * for a reason that has nothing to do with context. Only the system-role
 * clock lines are normalised; every other byte must still match exactly.
 */
export function adoptionMessagesJson(messages) {
  const normalized = (Array.isArray(messages) ? messages : []).map((message) => {
    if (!message || message.role !== "system" || typeof message.content !== "string") return message;
    const content = message.content
      .replace(/^Time: .*$/m, "Time: <clock>")
      .replace(/^- Date and time: .*$/m, "- Date and time: <clock>");
    return content === message.content ? message : { ...message, content };
  });
  return JSON.stringify(normalized);
}

export class SpeculativePrefetch {
  constructor({
    runTurn,
    enabled = true,
    stabilityMs = 400,
    confidenceBar = 0.88,
    maxEditDistance = 0.15,
    perMinuteCap = 60,
    now = () => Date.now(),
    onTelemetry = null,
    setTimeoutImpl = globalThis.setTimeout,
    clearTimeoutImpl = globalThis.clearTimeout,
  } = {}) {
    if (typeof runTurn !== "function") throw new Error("SpeculativePrefetch needs a runTurn function");
    this.runTurn = runTurn;
    this.enabled = enabled !== false;
    this.stabilityMs = Math.max(0, Number(stabilityMs) || 0);
    this.confidenceBar = Number(confidenceBar);
    this.maxEditDistance = Math.max(0, Number(maxEditDistance) || 0);
    this.perMinuteCap = Math.max(0, Math.floor(Number(perMinuteCap) || 0));
    this.now = now;
    this.onTelemetry = onTelemetry;
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;

    this.telemetry = {
      speculativeStarted: 0,
      speculativeAdopted: 0,
      speculativeDiscarded: 0,
      speculativeCapped: 0,
    };
    this._minuteBucket = this._bucket(now());
    this._startedInBucket = 0;
    this._partial = null;
    this._partialText = null;
    this._confidence = null;
    this._stableSince = null;
    this._provisional = null; // { text, input, promise, controller }
    this._stabilityTimer = null;
    this._stabilityGeneration = 0;
    this._capReported = false;
  }

  _bucket(t) {
    return Math.floor(t / 60_000);
  }

  _bump(key, extra = {}) {
    this.telemetry[key] += 1;
    try {
      this.onTelemetry?.({ ...this.telemetry, ...extra });
    } catch {
    }
  }

  _clearStabilityTimer() {
    this._stabilityGeneration += 1;
    if (this._stabilityTimer !== null) {
      this.clearTimeoutImpl?.(this._stabilityTimer);
      this._stabilityTimer = null;
    }
  }

  _invalidateProvisional({ countDiscarded = true } = {}) {
    const provisional = this._provisional;
    if (!provisional) return;
    this._provisional = null;
    try { provisional.controller?.abort(); } catch { /* the guess is already abandoned */ }
    if (countDiscarded) this._bump("speculativeDiscarded");
  }

  _resetTurnState() {
    this._clearStabilityTimer();
    this._invalidateProvisional();
    this._partial = null;
    this._partialText = null;
    this._confidence = null;
    this._stableSince = null;
    this._capReported = false;
  }

  disable() {
    this.enabled = false;
    this._resetTurnState();
  }

  enable() {
    this.enabled = true;
  }

  reset() {
    this._resetTurnState();
  }

  _armStabilityTimer() {
    this._clearStabilityTimer();
    if (!this.enabled || !this._partial || this._stableSince === null || this._provisional) return;
    const remaining = this.stabilityMs - (this.now() - this._stableSince);
    if (remaining <= 0) {
      this._maybeStart();
      return;
    }
    const generation = this._stabilityGeneration;
    const timer = this.setTimeoutImpl(() => {
      if (generation !== this._stabilityGeneration || !this.enabled) return;
      this._stabilityTimer = null;
      this._maybeStart();
    }, remaining);
    this._stabilityTimer = timer;
    timer?.unref?.();
  }

  _maybeStart() {
    if (!this.enabled || !this._partial || this._stableSince === null || this._provisional) return false;
    if (this.now() - this._stableSince < this.stabilityMs) {
      this._armStabilityTimer();
      return false;
    }
    if (this._bucket(this.now()) !== this._minuteBucket) {
      this._minuteBucket = this._bucket(this.now());
      this._startedInBucket = 0;
      this._capReported = false;
    }
    if (this._startedInBucket >= this.perMinuteCap) {
      if (!this._capReported) {
        this._capReported = true;
        this._bump("speculativeCapped");
      }
      return false;
    }

    this._startedInBucket += 1;
    this._capReported = false;
    this._bump("speculativeStarted");
    const controller = new AbortController();
    let promise;
    try {
      promise = Promise.resolve(this.runTurn(this._partialText, {
        provisional: true,
        tools: [],
        onDelta: undefined,
        signal: controller.signal,
      }));
    } catch (error) {
      promise = Promise.reject(error);
    }
    const settled = promise.then(
      (result) => ({ ok: true, result }),
      (error) => ({ ok: false, error }),
    );
    this._provisional = { text: this._partial, input: this._partialText, promise: settled, controller };
    return true;
  }

  onPartial(text, confidence) {
    if (!this.enabled) return;
    if (text && typeof text === "object") {
      confidence = text.confidence;
      text = text.text;
    }
    const norm = normalizeTranscript(text);
    const input = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 4000);
    const conf = typeof confidence === "number" ? confidence : Number.NaN;
    const confident = Number.isFinite(conf) && conf >= 0 && conf <= 1 && conf >= this.confidenceBar;

    if (!norm) {
      this._resetTurnState();
      return;
    }

    if (this._partial !== norm) {
      this._invalidateProvisional();
      this._clearStabilityTimer();
      this._partial = norm;
      this._partialText = input;
      this._confidence = confident ? conf : null;
      this._stableSince = confident ? this.now() : null;
      this._capReported = false;
      if (confident) this._armStabilityTimer();
      return;
    }

    this._partialText = input;
    this._confidence = confident ? conf : null;
    if (!confident) {
      this._clearStabilityTimer();
      this._stableSince = null;
      this._invalidateProvisional();
      return;
    }
    if (this._stableSince === null) this._stableSince = this.now();
    if (this.now() - this._stableSince >= this.stabilityMs) {
      this._maybeStart();
    } else {
      this._armStabilityTimer();
    }
  }

  async finalize(finalText) {
    this._clearStabilityTimer();
    const provisional = this._provisional;
    this._provisional = null;
    this._partial = null;
    this._partialText = null;
    this._confidence = null;
    this._stableSince = null;
    this._capReported = false;

    if (!this.enabled || !provisional) {
      return this.runTurn(finalText, { provisional: false });
    }

    const distance = normalizedEditDistance(provisional.text, finalText);
    if (distance > this.maxEditDistance) {
      try { provisional.controller?.abort(); } catch { /* already settled */ }
    } else {
      const settled = await provisional.promise;
      if (settled.ok && isAdoptableTextResult(settled.result)) {
        this._bump("speculativeAdopted");
        return settled.result;
      }
      try { provisional.controller?.abort(); } catch { /* already settled */ }
    }

    this._bump("speculativeDiscarded");
    return this.runTurn(finalText, { provisional: false });
  }
}
