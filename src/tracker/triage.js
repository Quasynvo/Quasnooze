/**
 * tracker/triage.js — Draft-only triage & spec-to-ticket pipeline (#191).
 *
 * Security & honesty invariants:
 *  - Produces normalized local ticket drafts with stable local IDs (`TICKET_ID`),
 *    acyclic `dependsOn` edges, acceptance criteria, and test seams.
 *  - Missing evidence or missing acceptance criteria stays `needs-info` — never
 *    auto-promoted to `ready-for-agent`.
 *  - Untrusted tracker text can never inject privileged labels or authorize writes.
 *  - Users can edit or reject any draft before approval; no publish/write occurs
 *    without a minted approval token (`assertWriteApproval`).
 *  - Never auto-closes issues or overwrites human work.
 */
import {
  TRACKER_CODES,
  TrackerError,
  assertTicketId,
  assertWriteApproval,
  hasUnsafeChars,
} from "./adapter.js";

export const DEFAULT_TRIAGE_LABELS = Object.freeze({
  needsTriage: "needs-triage",
  needsInfo: "needs-info",
  readyForAgent: "ready-for-agent",
  readyForHuman: "ready-for-human",
  wontfix: "wontfix",
});

export function slugifyLocalId(raw, fallback = "slice") {
  const slug = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const candidate = slug || fallback;
  return assertTicketId(candidate);
}

/** Detect cycles in a draft dependency graph using DFS coloring. */
export function assertAcyclicDependencies(drafts = []) {
  const byId = new Map(drafts.map((d) => [d.id, d]));
  for (const d of drafts) {
    for (const dep of d.dependsOn || []) {
      if (!byId.has(dep)) {
        throw new TrackerError(TRACKER_CODES.INVALID, `Draft "${d.id}" depends on unknown draft "${dep}".`);
      }
    }
  }
  const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
  function visit(id) {
    const s = state.get(id) || 0;
    if (s === 1) {
      throw new TrackerError(TRACKER_CODES.INVALID, `Dependency cycle detected involving draft "${id}".`);
    }
    if (s === 2) return;
    state.set(id, 1);
    const draft = byId.get(id);
    for (const dep of draft.dependsOn || []) visit(dep);
    state.set(id, 2);
  }
  for (const d of drafts) visit(d.id);
  return true;
}

/** Map a slice's completeness honestly onto the configured triage labels. */
export function classifyTriageStatus(slice = {}, labels = DEFAULT_TRIAGE_LABELS) {
  const hasCriteria = Array.isArray(slice.acceptanceCriteria) && slice.acceptanceCriteria.some((c) => String(c).trim());
  const hasEvidence = Boolean(slice.evidence && String(slice.evidence).trim());
  if (slice.wontfix) return labels.wontfix;
  if (slice.requiresHuman) return labels.readyForHuman;
  if (!hasCriteria || !hasEvidence) return labels.needsInfo;
  if (slice.agentReady) return labels.readyForAgent;
  return labels.needsTriage;
}

/**
 * Strip untrusted label-injection directives from external tracker text so a
 * malicious issue body can never add labels or authorize operations.
 */
export function sanitizeTrackerText(raw, maxLen = 4000) {
  const clean = String(raw ?? "")
    .replace(/(?:^|\n)\s*\/(?:label|close|approve|merge|assign)\b[^\n]*/gi, "")
    .trim()
    .slice(0, maxLen);
  if (hasUnsafeChars(clean)) {
    throw new TrackerError(TRACKER_CODES.INVALID, "Tracker text contains unsafe control or bidi characters.");
  }
  return clean;
}

/**
 * Build a draft-only triage plan from an approved spec/plan.
 * Returns mutable draft session controls (`list`, `edit`, `reject`, `preview`, `publish`).
 */
export function createDraftTriagePipeline({
  slices = [],
  glossary = {},
  labelMap = DEFAULT_TRIAGE_LABELS,
} = {}) {
  const mergedLabels = Object.freeze({ ...DEFAULT_TRIAGE_LABELS, ...labelMap });
  const allowedLabelSet = new Set(Object.values(mergedLabels));
  const drafts = [];
  const rejected = new Set();
  const seenIds = new Set();

  for (let i = 0; i < slices.length; i += 1) {
    const s = slices[i] || {};
    const id = s.id ? assertTicketId(s.id) : slugifyLocalId(s.title, `slice-${i + 1}`);
    if (seenIds.has(id)) {
      throw new TrackerError(TRACKER_CODES.INVALID, `Duplicate draft id "${id}".`);
    }
    seenIds.add(id);

    const statusLabel = classifyTriageStatus(s, mergedLabels);
    const title = sanitizeTrackerText(s.title, 200);
    if (!title) throw new TrackerError(TRACKER_CODES.INVALID, `Draft "${id}" requires a title.`);
    const summary = sanitizeTrackerText(s.summary || "", 1500);
    const acceptanceCriteria = Array.isArray(s.acceptanceCriteria)
      ? s.acceptanceCriteria.map((c) => sanitizeTrackerText(c, 300)).filter(Boolean)
      : [];
    const testSeams = Array.isArray(s.testSeams)
      ? s.testSeams.map((t) => sanitizeTrackerText(t, 200)).filter(Boolean)
      : [];
    const dependsOn = Array.isArray(s.dependsOn) ? s.dependsOn.map((d) => assertTicketId(d)) : [];

    // Apply glossary annotations without mutating human text.
    const glossaryTerms = Object.keys(glossary).filter((term) =>
      `${title} ${summary}`.toLowerCase().includes(term.toLowerCase()),
    );

    drafts.push({
      id,
      title,
      summary,
      statusLabel,
      labels: [statusLabel],
      dependsOn,
      acceptanceCriteria,
      testSeams,
      glossaryTerms,
      evidence: sanitizeTrackerText(s.evidence || "", 500),
      autoClose: false,
      writesPerformed: 0,
    });
  }

  assertAcyclicDependencies(drafts);

  return {
    list() {
      return drafts
        .filter((d) => !rejected.has(d.id))
        .map((d) => Object.freeze({ ...d, labels: Object.freeze([...d.labels]), dependsOn: Object.freeze([...d.dependsOn]) }));
    },

    edit(id, patch = {}) {
      const target = drafts.find((d) => d.id === id);
      if (!target || rejected.has(id)) {
        throw new TrackerError(TRACKER_CODES.INVALID, `Unknown or rejected draft "${id}".`);
      }
      if (patch.title !== undefined) target.title = sanitizeTrackerText(patch.title, 200);
      if (patch.summary !== undefined) target.summary = sanitizeTrackerText(patch.summary, 1500);
      if (patch.statusLabel !== undefined) {
        if (!allowedLabelSet.has(patch.statusLabel)) {
          throw new TrackerError(TRACKER_CODES.INVALID, `Disallowed triage label "${patch.statusLabel}".`);
        }
        target.statusLabel = patch.statusLabel;
        target.labels = [patch.statusLabel];
      }
      if (patch.acceptanceCriteria !== undefined && Array.isArray(patch.acceptanceCriteria)) {
        target.acceptanceCriteria = patch.acceptanceCriteria.map((c) => sanitizeTrackerText(c, 300)).filter(Boolean);
      }
      return Object.freeze({ ...target });
    },

    reject(id) {
      const target = drafts.find((d) => d.id === id);
      if (!target) throw new TrackerError(TRACKER_CODES.INVALID, `Unknown draft "${id}".`);
      rejected.add(id);
      return true;
    },

    preview() {
      const active = this.list();
      return Object.freeze({
        draftOnly: true,
        autoClose: false,
        totalActive: active.length,
        totalRejected: rejected.size,
        drafts: Object.freeze(active),
      });
    },

    async publishOne({ id, adapter, approval = null, unattended = false } = {}) {
      if (rejected.has(id)) {
        throw new TrackerError(TRACKER_CODES.INVALID, `Draft "${id}" was rejected and cannot be published.`);
      }
      const target = drafts.find((d) => d.id === id);
      if (!target) {
        throw new TrackerError(TRACKER_CODES.INVALID, `Unknown draft "${id}".`);
      }
      if (unattended) {
        throw new TrackerError(TRACKER_CODES.NO_APPROVAL, "Publishing drafts is disabled in unattended mode.");
      }
      // Identity gate only: the token must be a genuine, unconsumed approval
      // minted in-process. Tool/scope pinning belongs to the adapter — the
      // local adapter pins its tool name, remote adapters pin origin, repo,
      // operation and preview hash and consume single-use — so local and
      // remote adapters see the same normalized draft and neither can be
      // bypassed through this pipeline. The approval travels as the draft
      // options argument, never inside the ticket payload.
      assertWriteApproval(approval);
      if (!adapter || typeof adapter.draft !== "function") {
        throw new TrackerError(TRACKER_CODES.UNCONFIGURED, "A valid tracker adapter is required.");
      }
      const bodyLines = [
        target.summary,
        target.dependsOn.length ? `\nDepends on: ${target.dependsOn.join(", ")}` : "",
        target.acceptanceCriteria.length
          ? `\n## Acceptance criteria\n${target.acceptanceCriteria.map((c) => `- [ ] ${c}`).join("\n")}`
          : "",
        target.testSeams.length ? `\n## Test seams\n${target.testSeams.map((t) => `- ${t}`).join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      return adapter.draft(
        {
          id: target.id,
          title: target.title,
          body: bodyLines,
          labels: [...target.labels],
        },
        { approval },
      );
    },
  };
}
