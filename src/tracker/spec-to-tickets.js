/**
 * tracker/spec-to-tickets.js — approved plan → vertical-slice ticket drafts (#191).
 *
 * Consumes the approved plan produced by the phased agent flow
 * (`src/agent/workflow.js`: a goal, a scope, at most eight steps, and success
 * checks — approved by a person before anything executes) and proposes one
 * draft ticket per plan step. Each step becomes a vertical slice: a bounded
 * unit that can be described, approved and tested on its own. Slices feed
 * `createDraftTriagePipeline` (./triage.js), which owns the draft session —
 * preview, edit, reject, and publish-behind-approval. This module writes
 * nothing and publishes nothing.
 *
 * Honesty rules, mirroring triage.js:
 *  - Nothing in the plan JSON is trusted. Every text field is bounded and
 *    sanitized (directive lines such as `/label …` are stripped, control or
 *    bidi characters are refused), malformed shapes throw `TrackerError`
 *    instead of becoming partial drafts, and oversized fields are refused
 *    rather than truncated — a truncated slice is a slice nobody approved.
 *  - `agentReady` is recomputed here from evidence, criteria and test seams
 *    found in the plan. An `agentReady: true` smuggled into the plan object
 *    is ignored: a model (or a tracker response) cannot self-certify.
 *  - Plan-level success checks are end-state verifications for the whole
 *    plan, so they are quoted in every slice's summary — they are NOT
 *    per-slice acceptance criteria. A slice's criteria come from its own
 *    step's check. A step with no check keeps no criteria and stays
 *    `needs-info` downstream, however approved the plan was.
 *  - Evidence has two tiers. The approved plan itself is provenance evidence
 *    for every slice ("from approved plan step N") — enough to triage, not
 *    enough to claim agent-readiness. `agentReady` additionally requires
 *    evidence the step itself carries.
 *  - Blocking edges (`dependsOn`) exist only where the plan declares them;
 *    steps are independent slices by default. Every declared edge must
 *    resolve to a minted slice id and the graph must be acyclic — both are
 *    verified here before any draft exists.
 *
 * Ids are stable and deterministic: the same plan always mints the same ids
 * in the same order (explicit step ids are honoured and must be unique;
 * derived ids come from the slice title with a deterministic suffix on
 * collision). No clock, no randomness, no network.
 */
import {
  TRACKER_CODES,
  TRACKER_LIMITS,
  TrackerError,
  assertTicketId,
} from "./adapter.js";
import {
  assertAcyclicDependencies,
  createDraftTriagePipeline,
  sanitizeTrackerText,
  slugifyLocalId,
} from "./triage.js";

/** Hard cap on slices minted from one plan; an approved plan is a short list. */
export const MAX_PLAN_SLICES = 64;

const FIELD_LIMITS = Object.freeze({
  goalChars: 400, // mirrors agent/workflow.js LIMITS.goalChars
  scopeItems: 12, // mirrors LIMITS.scopeItems
  scopeChars: 120, // mirrors LIMITS.scopeChars
  successChecks: 6, // mirrors LIMITS.checks
  actionChars: 1000,
  titleChars: 200, // mirrors TRACKER_LIMITS.titleChars
  checkChars: 300,
  criteriaItems: 8,
  evidenceChars: 500,
  seamItems: 8,
  seamChars: 200,
  glossaryTermChars: 64,
  glossaryDefChars: 500,
  summaryChars: 1500, // mirrors the triage pipeline's summary cap
});

function invalid(message) {
  throw new TrackerError(TRACKER_CODES.INVALID, message);
}

/**
 * One plan text field: must be a string within bounds, sanitized the same way
 * triage sanitizes tracker text. Length is refused, never truncated — the
 * slice that reaches a human must be the slice the plan actually described.
 */
function requirePlanText(value, field, max) {
  if (typeof value !== "string") invalid(`${field} must be text.`);
  if (value.length > max) invalid(`${field} is longer than ${max} characters.`);
  return sanitizeTrackerText(value, max).trim();
}

/** An optional plan list: absent is [], present-but-not-an-array is refused. */
function planTextList(value, field, { maxItems, maxChars }) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid(`${field} must be an array.`);
  if (value.length > maxItems) invalid(`${field} has more than ${maxItems} entries.`);
  const out = [];
  for (const item of value) {
    const text = requirePlanText(item, field, maxChars);
    if (text) out.push(text);
  }
  return out;
}

/** A boolean step flag: absent is false, present-but-not-boolean is refused. */
function planFlag(step, field) {
  const value = step[field];
  if (value === undefined) return false;
  if (typeof value !== "boolean") invalid(`step flag "${field}" must be true or false.`);
  return value;
}

/**
 * Validate the glossary once and return its entries in a deterministic order.
 * Glossary text is user configuration, but it lands inside ticket summaries,
 * so it gets the same bounds and sanitization as plan text.
 */
function normalizeGlossary(glossary) {
  if (glossary === undefined) return [];
  if (!glossary || typeof glossary !== "object" || Array.isArray(glossary)) {
    invalid("glossary must be an object mapping terms to definitions.");
  }
  const byLower = new Map();
  for (const [rawTerm, rawDefinition] of Object.entries(glossary)) {
    const term = requirePlanText(rawTerm, "a glossary term", FIELD_LIMITS.glossaryTermChars);
    if (!term) invalid("glossary terms cannot be empty.");
    const key = term.toLowerCase();
    if (byLower.has(key)) invalid(`glossary term "${term}" is defined twice (case-insensitive).`);
    const definition = requirePlanText(
      rawDefinition,
      `the glossary definition for "${term}"`,
      FIELD_LIMITS.glossaryDefChars,
    );
    if (!definition) invalid(`glossary term "${term}" needs a definition.`);
    byLower.set(key, { term, definition });
  }
  return [...byLower.values()].sort((a, b) => {
    const left = a.term.toLowerCase();
    const right = b.term.toLowerCase();
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

function glossaryMatchesFor(text, entries) {
  const haystack = text.toLowerCase();
  return entries.filter(({ term }) => haystack.includes(term.toLowerCase()));
}

/** Headline from a step action: first sentence of the first line, bounded. */
function deriveTitle(action) {
  const firstLine = action.split("\n").map((line) => line.trim()).find(Boolean) || "";
  const sentence = (firstLine.match(/^[^.!?]+/) || [firstLine])[0];
  let title = sentence.replace(/[.!?:;\s]+$/, "").trim();
  if (title.length > FIELD_LIMITS.titleChars) {
    const cut = title.slice(0, FIELD_LIMITS.titleChars);
    const lastSpace = cut.lastIndexOf(" ");
    title = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim();
  }
  return sanitizeTrackerText(title, FIELD_LIMITS.titleChars);
}

/**
 * Mint one stable local id per step, in plan order. Explicit step ids are
 * honoured and must be unique; derived ids come from the slice title, with a
 * deterministic numeric suffix when two steps would collide.
 */
function mintSliceIds(entries) {
  const taken = new Set();
  return entries.map(({ n, title, explicitId }) => {
    if (explicitId !== undefined) {
      const id = assertTicketId(explicitId);
      if (taken.has(id)) invalid(`two plan steps claim the id "${id}".`);
      taken.add(id);
      return id;
    }
    const base = slugifyLocalId(title, `step-${n}`);
    let candidate = base;
    let attempt = 0;
    while (taken.has(candidate)) {
      attempt += 1;
      const suffix = attempt === 1 ? `-${n}` : `-${n}-${attempt}`;
      const head = base.slice(0, TRACKER_LIMITS.idChars - suffix.length).replace(/-+$/, "");
      candidate = `${head}${suffix}`;
    }
    taken.add(candidate);
    return assertTicketId(candidate);
  });
}

/**
 * Convert an approved plan into validated vertical slices for the triage
 * pipeline. Returns `{ spec, slices }`: the sanitized plan-level spec (goal,
 * scope, success checks) and one slice per plan step, in plan order.
 */
export function planToSlices(plan, { glossary = {} } = {}) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
    invalid("An approved plan must be an object.");
  }
  const glossaryEntries = normalizeGlossary(glossary);

  const goal = plan.goal === undefined || plan.goal === ""
    ? "the approved request" // mirrors workflow.js parsePlan's default
    : requirePlanText(plan.goal, "the plan goal", FIELD_LIMITS.goalChars);
  if (!goal) invalid("An approved plan needs a goal.");

  if (!Array.isArray(plan.steps) || plan.steps.length === 0) {
    invalid("An approved plan needs at least one step to slice into tickets.");
  }
  if (plan.steps.length > MAX_PLAN_SLICES) {
    invalid(`The plan has ${plan.steps.length} steps; at most ${MAX_PLAN_SLICES} slices can be drafted from one plan.`);
  }

  const scope = planTextList(plan.scope, "a scope entry", {
    maxItems: FIELD_LIMITS.scopeItems,
    maxChars: FIELD_LIMITS.scopeChars,
  });
  const successChecks = planTextList(plan.successChecks, "a success check", {
    maxItems: FIELD_LIMITS.successChecks,
    maxChars: FIELD_LIMITS.checkChars,
  });

  // Pass 1: sanitize each step's own text and derive its title. Nothing from
  // the plan survives into a slice unsanitized, and ids are minted only from
  // text that has already passed.
  const prepared = plan.steps.map((rawStep, index) => {
    const n = index + 1;
    if (!rawStep || typeof rawStep !== "object" || Array.isArray(rawStep)) {
      invalid(`plan step ${n} must be an object.`);
    }
    const action = requirePlanText(rawStep.action, `plan step ${n}`, FIELD_LIMITS.actionChars);
    if (!action) invalid(`plan step ${n} needs an action.`);
    let title;
    if (rawStep.title !== undefined) {
      title = requirePlanText(rawStep.title, `plan step ${n} title`, FIELD_LIMITS.titleChars);
      if (!title) invalid(`plan step ${n} needs a title.`);
    } else {
      title = deriveTitle(action);
      if (!title) invalid(`plan step ${n} needs a title.`);
    }
    return { n, step: rawStep, action, title, explicitId: rawStep.id };
  });

  const ids = mintSliceIds(prepared.map(({ n, title, explicitId }) => ({ n, title, explicitId })));
  const byNumber = new Map(ids.map((id, index) => [index + 1, id]));
  const idSet = new Set(ids);

  function resolveDependency(entry, ownerId) {
    if (typeof entry === "number") {
      if (!Number.isInteger(entry) || !byNumber.has(entry)) {
        invalid(`draft "${ownerId}" depends on unknown step ${String(entry)}.`);
      }
      return byNumber.get(entry);
    }
    if (typeof entry === "string") {
      const text = entry.trim();
      if (/^\d+$/.test(text)) {
        const num = Number(text);
        if (!byNumber.has(num)) invalid(`draft "${ownerId}" depends on unknown step ${text}.`);
        return byNumber.get(num);
      }
      if (idSet.has(text)) return text;
      invalid(`draft "${ownerId}" depends on unknown draft "${text.slice(0, 64)}".`);
    }
    return invalid(`draft "${ownerId}" has a dependency that is not a step number or id.`);
  }

  // Pass 2: build the slices. `agentReady` is recomputed from what the step
  // itself carries — criteria, test seams, and step-supplied evidence. Any
  // `agentReady`/`labels` smuggled into the plan object is never read.
  const slices = prepared.map(({ n, step, action, title }, index) => {
    const id = ids[index];

    const criteria = [];
    if (step.check !== undefined) {
      const check = requirePlanText(step.check, `plan step ${n} check`, FIELD_LIMITS.checkChars);
      if (check) criteria.push(check);
    }
    criteria.push(...planTextList(step.acceptanceCriteria, `plan step ${n} acceptance criteria`, {
      maxItems: FIELD_LIMITS.criteriaItems,
      maxChars: FIELD_LIMITS.checkChars,
    }));

    const testSeams = planTextList(step.testSeams, `plan step ${n} test seam`, {
      maxItems: FIELD_LIMITS.seamItems,
      maxChars: FIELD_LIMITS.seamChars,
    });

    const stepEvidence = step.evidence === undefined
      ? ""
      : requirePlanText(step.evidence, `plan step ${n} evidence`, FIELD_LIMITS.evidenceChars);
    const evidence = stepEvidence || `From approved plan step ${n} of ${prepared.length}: ${goal}`;

    const rawDependsOn = step.dependsOn === undefined ? [] : step.dependsOn;
    if (!Array.isArray(rawDependsOn)) invalid(`plan step ${n} dependsOn must be an array.`);
    const dependsOn = [];
    for (const entry of rawDependsOn) {
      const resolved = resolveDependency(entry, id);
      if (resolved === id) invalid(`draft "${id}" cannot depend on itself.`);
      if (!dependsOn.includes(resolved)) dependsOn.push(resolved);
    }

    const matchedGlossary = glossaryMatchesFor(`${goal}\n${title}\n${action}`, glossaryEntries);
    const summaryParts = [action];
    if (successChecks.length) {
      summaryParts.push(`Plan success checks:\n${successChecks.map((check) => `- ${check}`).join("\n")}`);
    }
    if (matchedGlossary.length) {
      summaryParts.push(`Glossary:\n${matchedGlossary.map(({ term, definition }) => `- ${term}: ${definition}`).join("\n")}`);
    }
    const summary = sanitizeTrackerText(summaryParts.join("\n\n"), FIELD_LIMITS.summaryChars);

    const agentReady = criteria.length > 0 && testSeams.length > 0 && stepEvidence.length > 0;

    return Object.freeze({
      id,
      title,
      summary,
      acceptanceCriteria: Object.freeze(criteria),
      testSeams: Object.freeze(testSeams),
      evidence,
      agentReady,
      requiresHuman: planFlag(step, "requiresHuman"),
      wontfix: planFlag(step, "wontfix"),
      dependsOn: Object.freeze(dependsOn),
    });
  });

  // Resolvable and acyclic, verified before any draft exists — the pipeline
  // re-checks on drafts, but a slice set that only fails there would be a
  // slicing bug discovered one layer too late.
  assertAcyclicDependencies(slices);

  return Object.freeze({
    spec: Object.freeze({
      goal,
      scope: Object.freeze(scope),
      successChecks: Object.freeze(successChecks),
    }),
    slices: Object.freeze(slices),
  });
}

/**
 * Draft tickets straight from an approved plan: slice it with
 * `planToSlices`, then hand the slices to the draft-only triage pipeline,
 * which owns preview/edit/reject and approval-gated publishing.
 */
export function draftTicketsFromPlan(plan, { glossary = {}, labelMap } = {}) {
  const { slices } = planToSlices(plan, { glossary });
  return createDraftTriagePipeline({ slices, glossary, labelMap });
}
