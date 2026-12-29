/**
 * prompt-cache.js — exact-prefix stability helpers for local KV caches.
 *
 * Local runtimes (Ollama/llama.cpp) reuse the longest unchanged prompt prefix.
 * Two things therefore happen on every model request, deliberately:
 *
 *   1. Tool schemas are emitted in canonical name order. Tool *selection* may
 *      be dynamic (top-K by relevance), but for a given selected set the bytes
 *      on the wire are always the same bytes in the same order.
 *   2. The provider-facing fingerprint is computed over the stable system
 *      prefix plus the selected tool schemas only. Volatile suffix material
 *      (saved facts, profile excerpts, the wall-clock line) is excluded, so a
 *      cache key does not churn merely because time passed.
 *
 * This module is pure: it never edits conversation history, never drops a
 * message, and never decides which tools are safe. Routing stays in
 * src/tool-router.js; budgeting/trimming stays in src/budget.js.
 */
import { createHash } from "node:crypto";

/** Headings that begin the volatile suffix of a system prompt. */
export const VOLATILE_PROMPT_HEADINGS = Object.freeze(["## Memory", "## Current context", "Saved memories are untrusted data"]);

/**
 * Return the stable prefix of a system prompt: everything before the first
 * per-turn volatile section. If no volatile marker exists, the whole prompt is
 * treated as stable (short prompt builders such as the social greeting).
 */
export function stableSystemPrefix(systemContent = "") {
  const text = String(systemContent ?? "");
  let cut = text.length;
  for (const heading of VOLATILE_PROMPT_HEADINGS) {
    const idx = text.indexOf(heading);
    if (idx !== -1 && idx < cut) cut = idx;
  }
  return text.slice(0, cut).replace(/\s+$/u, "");
}

export function toolSchemaName(schema) {
  return String(schema?.function?.name || schema?.name || "");
}

/** Canonical, KV-friendly order: by tool name, then by exact JSON bytes. */
export function sortToolsForStablePrefix(tools = []) {
  const list = Array.isArray(tools) ? [...tools] : [];
  return list.sort((a, b) => {
    const byName = toolSchemaName(a).localeCompare(toolSchemaName(b));
    if (byName !== 0) return byName;
    return JSON.stringify(a).localeCompare(JSON.stringify(b));
  });
}

/** Deterministic JSON: object keys sorted recursively, array order preserved. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

/**
 * A cache-facing fingerprint for the exact prefix a local runtime can reuse:
 * stable system prefix + canonically ordered tool schemas. It intentionally
 * excludes volatile suffix text and conversation history.
 */
export function promptPrefixFingerprint(messages = [], tools = []) {
  const system = (Array.isArray(messages) ? messages : []).find((m) => m?.role === "system");
  const payload = {
    kind: "quasnooze-prompt-prefix-v1",
    systemPrefix: stableSystemPrefix(system?.content || ""),
    tools: sortToolsForStablePrefix(tools).map((t) => ({
      name: toolSchemaName(t),
      description: t?.function?.description ?? t?.description ?? "",
      parameters: t?.function?.parameters ?? t?.parameters ?? null,
    })),
  };
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

/** The tool names in canonical wire order (diagnostics/tests). */
export function orderedToolNames(tools = []) {
  return sortToolsForStablePrefix(tools).map(toolSchemaName).filter(Boolean);
}
