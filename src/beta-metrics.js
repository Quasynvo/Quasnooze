/**
 * src/beta-metrics.js — Optional, transparent, privacy-preserving local product metrics.
 *
 * Stored exclusively in data/beta-metrics.json. Zero third-party tracking, zero
 * conversation contents, zero fabricated engagement statistics.
 * Users can enable, disable, inspect, export, and clear all data anytime.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";

const MAX_SAMPLES = 200;
const MAX_DAYS = 365;

export function defaultBetaMetrics() {
  return {
    schemaVersion: 1,
    enabled: false, // Opt-in by default for maximum transparency
    startedAt: null,
    firstSuccessfulTaskMs: null,
    onboardingCompleted: false,
    tasksCompleted: 0,
    operationsFailed: 0,
    operationsVerified: 0,
    operationsCancelled: 0,
    recoverySuccesses: 0,
    featureUsage: {},
    responseLatenciesMs: [],
    startupDurationsMs: [],
    activeDays: [],
    updatedAt: null,
  };
}

function percentile(values, p) {
  if (!Array.isArray(values) || !values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[idx];
}

function writeAtomicJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, filePath);
}

export function createBetaMetricsStore(dataDir) {
  const filePath = join(dataDir, "beta-metrics.json");

  function load() {
    if (!existsSync(filePath)) return defaultBetaMetrics();
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaultBetaMetrics();
      return { ...defaultBetaMetrics(), ...parsed };
    } catch {
      return defaultBetaMetrics();
    }
  }

  function save(state) {
    const next = { ...state, updatedAt: new Date().toISOString() };
    writeAtomicJson(filePath, next);
    return next;
  }

  function setEnabled(enabled) {
    const cur = load();
    cur.enabled = Boolean(enabled);
    if (cur.enabled && !cur.startedAt) cur.startedAt = new Date().toISOString();
    return save(cur);
  }

  function touchDay(state) {
    const day = new Date().toISOString().slice(0, 10);
    if (!state.activeDays.includes(day)) {
      state.activeDays = [...state.activeDays, day].slice(-MAX_DAYS);
    }
  }

  function recordEvent(kind, payload = {}) {
    const cur = load();
    if (!cur.enabled) return cur;
    touchDay(cur);

    switch (kind) {
      case "task_completed":
        cur.tasksCompleted++;
        if (cur.firstSuccessfulTaskMs === null && cur.startedAt) {
          const dt = Date.now() - Date.parse(cur.startedAt);
          if (Number.isFinite(dt) && dt >= 0) cur.firstSuccessfulTaskMs = dt;
        }
        break;
      case "onboarding_completed":
        cur.onboardingCompleted = true;
        break;
      case "operation_failed":
        cur.operationsFailed++;
        break;
      case "operation_verified":
        cur.operationsVerified++;
        break;
      case "operation_cancelled":
        cur.operationsCancelled++;
        break;
      case "recovery_success":
        cur.recoverySuccesses++;
        break;
      case "feature_used": {
        const name = String(payload.feature || "").replace(/[^a-z0-9_.-]/gi, "").slice(0, 48);
        if (name) cur.featureUsage[name] = (cur.featureUsage[name] || 0) + 1;
        break;
      }
      case "response_latency": {
        const ms = Number(payload.ms);
        if (Number.isFinite(ms) && ms >= 0 && ms <= 600_000) {
          cur.responseLatenciesMs = [...cur.responseLatenciesMs, Math.round(ms)].slice(-MAX_SAMPLES);
        }
        break;
      }
      case "startup_duration": {
        const ms = Number(payload.ms);
        if (Number.isFinite(ms) && ms >= 0 && ms <= 600_000) {
          cur.startupDurationsMs = [...cur.startupDurationsMs, Math.round(ms)].slice(-MAX_SAMPLES);
        }
        break;
      }
      default:
        break;
    }
    return save(cur);
  }

  function summary() {
    const s = load();
    const totalAttempts = s.tasksCompleted + s.operationsFailed;
    return {
      schemaVersion: 1,
      enabled: s.enabled,
      localOnly: true,
      noConversationContents: true,
      startedAt: s.startedAt,
      updatedAt: s.updatedAt,
      firstSuccessfulTaskMs: s.firstSuccessfulTaskMs,
      onboardingCompleted: s.onboardingCompleted,
      tasksCompleted: s.tasksCompleted,
      operationsFailed: s.operationsFailed,
      operationsVerified: s.operationsVerified,
      operationsCancelled: s.operationsCancelled,
      recoverySuccesses: s.recoverySuccesses,
      taskCompletionRate: totalAttempts > 0 ? Math.round((s.tasksCompleted / totalAttempts) * 1000) / 10 : null,
      featureUsage: { ...s.featureUsage },
      responseLatency: {
        samples: s.responseLatenciesMs.length,
        medianMs: percentile(s.responseLatenciesMs, 0.5),
        p95Ms: percentile(s.responseLatenciesMs, 0.95),
      },
      startupDuration: {
        samples: s.startupDurationsMs.length,
        medianMs: percentile(s.startupDurationsMs, 0.5),
        p95Ms: percentile(s.startupDurationsMs, 0.95),
      },
      repeatUsageDays: s.activeDays.length,
    };
  }

  function clear() {
    const cur = load();
    return save({ ...defaultBetaMetrics(), enabled: cur.enabled });
  }

  return { filePath, load, setEnabled, recordEvent, summary, clear };
}
