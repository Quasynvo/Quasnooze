/**
 * cascade.js — confidence-gated speculative cascade.
 *
 * The cheapest safe answer wins; expensive stages run only when the cheaper
 * ones cannot prove they are right:
 *
 *   zero-token fast path / compiled-skill replay / semantic cache
 *     → clarify (speech too uncertain to act on)
 *     → local model
 *     → escalate (only when the caller explicitly asks for it)
 *
 * `planTurnCascade` is pure: it turns the signals the turn already has
 * (deterministic fast match, compiled-skill candidate, semantic-cache score,
 * speech confidence) into a route plus an ordered stage list. `runCascade`
 * executes stage callbacks in that order and stops at the first accepted
 * result. Neither function can run a tool, approve an action, or touch the
 * network — the stage callbacks remain the caller's responsibility and keep
 * every existing gate.
 */

export const CASCADE_ROUTES = Object.freeze({
  FAST_PATH: "fast-path",
  SKILL_REPLAY: "skill-replay",
  SEMANTIC_CACHE: "semantic-cache",
  CLARIFY: "clarify",
  LOCAL_MODEL: "local-model",
  ESCALATE: "escalate",
});

export const CASCADE_THRESHOLDS = Object.freeze({
  fastPathMinSpeechConfidence: 0.65,
  skillReplayMinConfidence: 0.9,
  skillReplayMinSpeechConfidence: 0.8,
  semanticCacheMinScore: 0.92,
  semanticCacheMinSpeechConfidence: 0.75,
  clarifyBelowSpeechConfidence: 0.65,
});

function normalizeSpeechConfidence(confidence) {
  if (confidence === undefined) return { present: false, confidence: 1 };
  if (confidence === null) return { present: true, confidence: 0 };
  const value = Number(confidence);
  if (!Number.isFinite(value)) return { present: true, confidence: 0 };
  return { present: true, confidence: Math.min(1, Math.max(0, value)) };
}

function clamp01(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;
}

/**
 * Decide the cheapest safe route for one turn.
 *
 * `confidence` follows the agent convention: `undefined` = typed input,
 * `null` = speech present but confidence unknown, number = speech confidence.
 */
export function planTurnCascade({
  text = "",
  confidence = undefined,
  hasAttachments = false,
  unattended = false,
  aborted = false,
  fastMatch = null,
  skillMatch = null,
  cacheMatch = null,
  voiceAmbiguous = false,
  dangerousIntent = false,
  needsEscalation = false,
} = {}) {
  const speech = normalizeSpeechConfidence(confidence);
  const reasons = [];
  const done = (route, confidenceScore, stages) => ({
    route,
    confidence: Number(clamp01(confidenceScore).toFixed(3)),
    speechConfidence: speech.present ? speech.confidence : null,
    stages,
    reasons,
  });

  if (aborted) {
    reasons.push("turn-aborted");
    return done(CASCADE_ROUTES.CLARIFY, 0, [CASCADE_ROUTES.CLARIFY]);
  }
  if (needsEscalation) {
    reasons.push("explicit-escalation");
    return done(CASCADE_ROUTES.ESCALATE, 1, [CASCADE_ROUTES.LOCAL_MODEL, CASCADE_ROUTES.ESCALATE]);
  }

  if (fastMatch && !hasAttachments && !unattended) {
    if (!speech.present || speech.confidence >= CASCADE_THRESHOLDS.fastPathMinSpeechConfidence) {
      reasons.push("deterministic-fast-match", `fast:${fastMatch.name || "unknown"}`);
      return done(CASCADE_ROUTES.FAST_PATH, 0.99, [CASCADE_ROUTES.FAST_PATH, CASCADE_ROUTES.LOCAL_MODEL]);
    }
    reasons.push("fast-match-below-speech-confidence");
  }

  const skillConfidence = skillMatch ? clamp01(skillMatch.confidence, 0) : 0;
  if (skillMatch && skillConfidence >= CASCADE_THRESHOLDS.skillReplayMinConfidence
    && (!speech.present || speech.confidence >= CASCADE_THRESHOLDS.skillReplayMinSpeechConfidence)) {
    reasons.push("compiled-skill-replay", `skill:${skillMatch.name || "unknown"}`);
    return done(CASCADE_ROUTES.SKILL_REPLAY, skillConfidence, [CASCADE_ROUTES.SKILL_REPLAY, CASCADE_ROUTES.LOCAL_MODEL]);
  }

  const cacheScore = cacheMatch ? clamp01(cacheMatch.score, 0) : 0;
  if (cacheMatch && !hasAttachments && !dangerousIntent && cacheScore >= CASCADE_THRESHOLDS.semanticCacheMinScore
    && (!speech.present || speech.confidence >= CASCADE_THRESHOLDS.semanticCacheMinSpeechConfidence)) {
    reasons.push("semantic-cache-hit");
    return done(CASCADE_ROUTES.SEMANTIC_CACHE, cacheScore, [CASCADE_ROUTES.SEMANTIC_CACHE, CASCADE_ROUTES.LOCAL_MODEL]);
  }

  if (voiceAmbiguous || (speech.present && speech.confidence < CASCADE_THRESHOLDS.clarifyBelowSpeechConfidence)) {
    reasons.push(speech.present ? "low-speech-confidence" : "voice-ambiguous");
    return done(CASCADE_ROUTES.CLARIFY, speech.confidence, [CASCADE_ROUTES.CLARIFY, CASCADE_ROUTES.LOCAL_MODEL]);
  }

  reasons.push("no-zero-token-route-proved");
  return done(CASCADE_ROUTES.LOCAL_MODEL, speech.confidence, [CASCADE_ROUTES.LOCAL_MODEL, CASCADE_ROUTES.ESCALATE]);
}

/**
 * Run cascade stages in order until one accepts.
 *
 * Stage callbacks receive `{text, plan, stage, signal}` and return either
 * `{accepted: true, value}` / `{ok: true, value}` or `{accepted: false, reason}`.
 * A stage that throws is recorded as a refusal with that message — speculation
 * must fail closed into the next stage, never into an action.
 */
export async function runCascade(attempts = {}, plan, { text = "", signal = null } = {}) {
  const stages = Array.isArray(plan?.stages) && plan.stages.length ? plan.stages : [CASCADE_ROUTES.LOCAL_MODEL];
  const tried = [];
  let lastReason = "no-stage-accepted";
  for (const stage of stages) {
    if (signal?.aborted) {
      tried.push({ stage, accepted: false, reason: "aborted" });
      return { accepted: false, route: plan?.route || CASCADE_ROUTES.LOCAL_MODEL, stage: null, value: null, reason: "aborted", tried };
    }
    const attempt = attempts?.[stage];
    if (typeof attempt !== "function") {
      tried.push({ stage, accepted: false, reason: "stage-unavailable" });
      continue;
    }
    let outcome;
    try {
      outcome = await attempt({ text, plan, stage, signal });
    } catch (error) {
      const reason = String(error?.message || error || "stage-failed").slice(0, 240);
      tried.push({ stage, accepted: false, reason });
      lastReason = reason;
      continue;
    }
    const accepted = outcome?.accepted === true || outcome?.ok === true;
    const reason = accepted ? null : String(outcome?.reason || "not-accepted").slice(0, 240);
    tried.push({ stage, accepted, reason });
    if (accepted) {
      return {
        accepted: true,
        route: plan?.route || stage,
        stage,
        value: outcome.value ?? outcome,
        reason: null,
        tried,
      };
    }
    lastReason = reason;
  }
  return { accepted: false, route: plan?.route || CASCADE_ROUTES.LOCAL_MODEL, stage: null, value: null, reason: lastReason, tried };
}
