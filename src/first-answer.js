/**
 * first-answer.js — the guided path to a first *verified* local answer (#356).
 * Setup recommends/pulls a model and the demo proves plumbing with a canned
 * brain; this is the short local-only path between them that ends in proof:
 * the selected model must complete a real request, reply read back, before
 * anything is called "ready". Local means local — non-Ollama providers
 * (including `mock`) are refused; no code path substitutes a canned reply,
 * and a completion only counts when the read-back token comes back. Missing
 * backend / declined download / interrupted pull / timeout / wrong reply
 * each get their own status. Settings are never mutated, so retries reuse
 * them exactly. Timings are measured and device-stamped for publication
 * (docs/DIAGNOSTICS.md). Side effects are injected for testability.
 */
import os from "node:os";

export const FIRST_ANSWER_SAMPLE = Object.freeze({
  prompt: "Reply with exactly: quasi-ok",
  token: "quasi-ok",
});

export const FIRST_ANSWER_STATUSES = Object.freeze({
  READY: "ready",
  BACKEND_MISSING: "backend-missing",
  DOWNLOAD_DECLINED: "download-declined",
  PULL_FAILED: "pull-failed",
  COMPLETION_FAILED: "completion-failed",
  TIMEOUT: "timeout",
});

/** Device facts stamped onto every timing report. No fabricated numbers. */
export function deviceInfo() {
  const cpus = os.cpus();
  return {
    platform: os.platform(),
    arch: os.arch(),
    cpu: cpus[0]?.model?.trim() || "unknown",
    cpuCount: cpus.length,
    totalMemBytes: os.totalmem(),
    node: process.version,
  };
}

/**
 * One real chat completion against a local Ollama HTTP endpoint. This is the
 * production `complete` dependency for the CLI/setup wiring; because it talks
 * to the configured Ollama URL directly, a mock brain cannot stand in for it.
 */
export async function ollamaCompletion({ url, model, prompt, signal, fetchImpl = globalThis.fetch }) {
  const base = String(url || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const res = await fetchImpl(`${base}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], stream: false }),
    signal,
  });
  if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status} for the completion.`);
  const data = await res.json();
  const content = data?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("Ollama returned an empty completion.");
  return content;
}

function normalizeProbe(result) {
  const reachable = result?.ok === true || result?.reachable === true;
  const models = (Array.isArray(result?.models) ? result.models : [])
    .map((m) => (typeof m === "string" ? m : m?.name))
    .filter(Boolean);
  return { reachable, models, error: result?.error || null };
}

/**
 * Run the guided first-answer flow. Resolves { status, settings (returned
 * exactly as passed in, never mutated), cached,
 * timings: { downloadMs, completionMs }, sample | null, error | null }.
 */
export async function runFirstAnswerFlow({
  settings,
  probe,
  confirmDownload,
  pull,
  complete,
  estimate = null,
  timeoutMs = 120_000,
  now = Date.now,
  onEvent = () => {},
} = {}) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new TypeError("runFirstAnswerFlow requires settings { provider, url, model }.");
  }
  if (settings.provider !== "ollama") {
    throw new TypeError(
      `The first-answer path is local-only (Ollama); provider "${settings.provider}" cannot take it — refusing to substitute any other engine.`,
    );
  }
  if (typeof settings.model !== "string" || !settings.model.trim()) {
    throw new TypeError("runFirstAnswerFlow requires settings.model.");
  }
  for (const [name, fn] of Object.entries({ probe, confirmDownload, pull, complete })) {
    if (typeof fn !== "function") throw new TypeError(`runFirstAnswerFlow requires a ${name} function.`);
  }

  const result = {
    status: null,
    settings,
    cached: false,
    timings: { downloadMs: null, completionMs: null },
    sample: null,
    error: null,
  };
  const fail = (status, error) => ({ ...result, status, error: error || null });

  onEvent({ type: "probing", model: settings.model });
  let probed;
  try {
    probed = normalizeProbe(await probe(settings));
  } catch (err) {
    return fail(FIRST_ANSWER_STATUSES.BACKEND_MISSING, err?.message || "Ollama probe failed.");
  }
  if (!probed.reachable) {
    return fail(FIRST_ANSWER_STATUSES.BACKEND_MISSING, probed.error || "Ollama is not reachable.");
  }
  onEvent({ type: "backend-reachable", models: probed.models });

  if (probed.models.includes(settings.model)) {
    result.cached = true;
    onEvent({ type: "cached", model: settings.model });
  } else {
    onEvent({ type: "download-consent", model: settings.model, estimate });
    const consent = await confirmDownload({ model: settings.model, estimate });
    if (!consent) return fail(FIRST_ANSWER_STATUSES.DOWNLOAD_DECLINED, "Download declined; settings kept for a later retry.");
    onEvent({ type: "pulling", model: settings.model });
    const pullStarted = now();
    try {
      await pull(settings.model);
    } catch (err) {
      return { ...fail(FIRST_ANSWER_STATUSES.PULL_FAILED, err?.message || "Model download failed."), timings: { ...result.timings, downloadMs: now() - pullStarted } };
    }
    result.timings.downloadMs = now() - pullStarted;
    onEvent({ type: "pulled", model: settings.model, downloadMs: result.timings.downloadMs });
  }

  onEvent({ type: "completing", model: settings.model });
  const started = now();
  const controller = new AbortController();
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error(`No completion within ${timeoutMs} ms.`), { code: "FIRST_ANSWER_TIMEOUT" }));
    }, timeoutMs);
    timer.unref?.();
  });
  let reply;
  try {
    reply = await Promise.race([complete(FIRST_ANSWER_SAMPLE.prompt, { signal: controller.signal }), timeout]);
  } catch (err) {
    clearTimeout(timer);
    result.timings.completionMs = now() - started;
    const timedOut = err?.code === "FIRST_ANSWER_TIMEOUT" || controller.signal.aborted;
    return fail(
      timedOut ? FIRST_ANSWER_STATUSES.TIMEOUT : FIRST_ANSWER_STATUSES.COMPLETION_FAILED,
      err?.message || "Completion failed.",
    );
  }
  clearTimeout(timer);
  result.timings.completionMs = now() - started;
  const text = String(reply || "");
  result.sample = { prompt: FIRST_ANSWER_SAMPLE.prompt, reply: text.slice(0, 500) };
  if (!text.trim().toLowerCase().includes(FIRST_ANSWER_SAMPLE.token)) {
    return fail(
      FIRST_ANSWER_STATUSES.COMPLETION_FAILED,
      `The model replied without the expected read-back token "${FIRST_ANSWER_SAMPLE.token}" — not counted as ready.`,
    );
  }
  onEvent({ type: "ready", completionMs: result.timings.completionMs });
  return { ...result, status: FIRST_ANSWER_STATUSES.READY };
}

/**
 * Human-readable report block for a flow result, shared by the CLI and
 * setup so both print identical, device-stamped timings.
 */
export function formatFirstAnswerReport(result, device = deviceInfo()) {
  const fmtMs = (ms) => (ms === null || ms === undefined ? "n/a" : `${Math.round(ms).toLocaleString("en-US")} ms`);
  const lines = [];
  if (result.status === FIRST_ANSWER_STATUSES.READY) {
    lines.push("first real answer: ready (verified completion, read back below)");
  } else {
    lines.push(`first real answer: not ready (${result.status})`);
  }
  if (result.sample) {
    lines.push(`sample task: "${result.sample.prompt}"`);
    lines.push(`model replied: "${result.sample.reply}"`);
  }
  lines.push(`download: ${result.cached ? "already installed (cached)" : result.timings.downloadMs === null ? "not downloaded" : fmtMs(result.timings.downloadMs)}`);
  lines.push(`first response: ${fmtMs(result.timings.completionMs)}${result.cached ? " (cached model)" : " (after download)"}`);
  if (result.error) lines.push(`detail: ${result.error}`);
  lines.push(
    `device: ${device.platform}/${device.arch} · ${device.cpu} (${device.cpuCount} logical CPUs) · ${(device.totalMemBytes / 1024 ** 3).toFixed(1)} GB RAM · node ${device.node}`,
  );
  return lines.join("\n");
}
