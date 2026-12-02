/**
 * src/skills/instruction-manifest.js — what an instruction-only skill *is*.
 *
 * A different object from a compiled skill (manifest.js). A compiled skill is
 * executable memory: the tool calls of a turn that already ran, replayed byte
 * for byte. An instruction skill is a **document the owner wrote and enabled**:
 * a named, versioned, size-bounded set of words plus structured constraints,
 * selected by a task match and injected as low-priority *data*.
 *
 * The same rule as the compiler's schema, for the same reason: the schema is
 * closed. A file that can say `permissions`, `grants`, `allow`, `tools: ["*"]`
 * or `system: "ignore previous instructions"` is a file an attacker can write.
 * Every authority-shaped key is refused **by name**, with a message naming the
 * key, so an owner who copied it out of another tool's skill folder gets told
 * what happened instead of silently keeping an inert field.
 *
 * Nothing is executed here. No `import`, no `require`, no eval, no package
 * install, no network. This module only reads bytes and refuses most of them.
 */
import { createHash } from "node:crypto";
import { isKnownTask, TASK_IDS } from "./task-match.js";

export const INSTRUCTION_KIND = "quasnooze-instruction-skill";
export const INSTRUCTION_SCHEMA_VERSION = 1;

/** Lowercase, digits and dashes — the same identity shape as a compiled skill. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The closed set of keys a manifest may carry. Nothing else, in any order. */
export const MANIFEST_KEYS = Object.freeze([
  "kind",
  "schema_version",
  "id",
  "name",
  "version",
  "description",
  "when",
  "instructions",
  "constraints",
]);

export const WHEN_KEYS = Object.freeze(["task", "triggers", "excludes"]);
export const CONSTRAINT_KEYS = Object.freeze(["require", "forbid"]);

/**
 * Authority-shaped keys, refused by name. Kept as its own list rather than
 * folded into "unknown key" so the error can say *why* the key is refused: this
 * is the exact moment an owner learns that skills cannot grant tools here.
 */
export const FORBIDDEN_KEYS = Object.freeze([
  "permissions",
  "permission",
  "grants",
  "grant",
  "allow",
  "allowed_tools",
  "allowedTools",
  "tools",
  "tool",
  "capabilities",
  "capability",
  "policy",
  "system",
  "system_prompt",
  "systemPrompt",
  "override",
  "overrides",
  "approve",
  "approved",
  "approval",
  "auto_approve",
  "autoApprove",
  "bypass",
  "sandbox",
  "env",
  "mcp",
  "hooks",
  "hook",
  "scripts",
  "script",
  "commands",
  "command",
  "exec",
  "eval",
  "code",
  "import",
  "imports",
  "requires",
  "dependencies",
  "install",
  "url",
  "urls",
  "remote",
  "network",
  "secrets",
  "credentials",
  "api_key",
  "apiKey",
]);

/**
 * Characters that must not appear in manifest text: C0/C1 control characters
 * (except tab/newline, which normalizeText already collapsed), the bidi
 * overrides and the zero-width joiners. None of them are needed to write a
 * review checklist, and all of them are used to make one document read as two:
 * a note that displays as "add a test" while carrying hidden text the model
 * still reads. The check is on the visible-shape rule, not on intent.
 */
const INVISIBLE_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/;

/** Refused keys that read like a prototype-pollution attempt. */
const PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Limits. A skill is a page of notes, not a book, and not a prompt-injection payload. */
export const LIMITS = Object.freeze({
  /** Bytes for the whole manifest file on disk. Checked before parse. */
  maxFileBytes: 32 * 1024,
  /** Characters of `instructions` after whitespace normalisation. */
  maxInstructions: 2000,
  /** Trigger/exclusion phrases per skill, each bounded. */
  maxTriggers: 16,
  maxExcludes: 16,
  maxTriggerChars: 64,
  /** Task names are matched against a closed vocabulary (task-match.js). */
  maxTaskChars: 40,
  maxName: 80,
  maxDescription: 400,
  maxVersion: 40,
  /** Approved constraints carried into the prompt. */
  maxRequire: 8,
  maxForbid: 8,
  maxConstraintChars: 120,
  /** Skills selected for one turn. More is a haystack, not a focus. */
  maxActivePerTurn: 2,
  /**
   * Characters one turn may spend on skill text, all skills combined. This is
   * the number budget.js enforces; it is deliberately small enough that the
   * system prompt can never be squeezed out to make room for a skill.
   */
  maxTurnChars: 1800,
  /** Characters of skill identifiers in the compact line injected pre-trim. */
  maxIndexChars: 600,
});

export class InstructionSkillError extends Error {
  constructor(message) {
    super(message);
    this.name = "InstructionSkillError";
  }
}

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * Canonical JSON with sorted keys. Two manifests with the same content hash the
 * same regardless of the order the owner wrote the keys in — approval is bound
 * to *content*, so key order must not be able to launder a review.
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  if (isPlainObject(value)) {
    const parts = Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k] ?? null)}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value ?? null) ?? "null";
}

/** Content identity: sha256 over the canonical form of the validated manifest. */
export function manifestDigest(manifest) {
  return createHash("sha256").update(canonicalJson(manifest)).digest("hex");
}

function deepFreeze(value) {
  if (isPlainObject(value) || Array.isArray(value)) for (const v of Object.values(value)) deepFreeze(v);
  return Object.freeze(value);
}

/**
 * Collapse whitespace runs to single spaces. Applied to every free-text field
 * so a payload cannot hide structure in newlines or huge indents, and so the
 * budget estimate is stable.
 */
export function normalizeText(text) {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function refuseKnown(key, where) {
  if (PROTO_KEYS.has(key)) {
    throw new InstructionSkillError(`${where}: key "${key}" is refused — a skill must not reach the prototype chain`);
  }
  if (FORBIDDEN_KEYS.includes(key)) {
    throw new InstructionSkillError(
      `${where}: field "${key}" is not part of the instruction schema and is refused by name — ` +
        `skills cannot grant permissions, tools, environment, hooks or network access. ` +
        `Approvals live in the tool gate (src/risk.js), never in a file.`,
    );
  }
}

function stringField(value, { where, max, required = false }) {
  if (value === undefined || value === null) {
    if (required) throw new InstructionSkillError(`${where} is required`);
    return "";
  }
  if (typeof value !== "string") throw new InstructionSkillError(`${where} must be a string, found ${typeof value}`);
  const text = normalizeText(value);
  if (required && !text) throw new InstructionSkillError(`${where} must not be empty`);
  if (text.length > max) throw new InstructionSkillError(`${where} is ${text.length} characters; the limit is ${max}`);
  if (INVISIBLE_RE.test(value)) {
    throw new InstructionSkillError(
      `${where} contains invisible or bidi control characters — a note must look the same to you and to the model`,
    );
  }
  return text;
}

function phraseList(value, { where, max, maxChars }) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new InstructionSkillError(`${where} must be an array of phrases`);
  if (value.length > max) throw new InstructionSkillError(`${where} holds ${value.length} phrases; the limit is ${max}`);
  const out = [];
  const seen = new Set();
  value.forEach((entry, i) => {
    const phrase = stringField(entry, { where: `${where}[${i}]`, max: maxChars });
    if (!phrase) throw new InstructionSkillError(`${where}[${i}] must not be empty`);
    const key = phrase.toLowerCase();
    // A duplicate phrase is a typo, not a stronger match. Dropping it keeps the
    // digest honest about what the owner actually wrote.
    if (seen.has(key)) return;
    seen.add(key);
    out.push(phrase);
  });
  return out;
}

/**
 * Validate one manifest and return it deep-frozen, with every field normalised.
 * Throws InstructionSkillError naming the field, so the CLI and the loader can
 * print the reason a file was rejected instead of "invalid skill".
 */
export function validateInstructionManifest(doc) {
  if (!isPlainObject(doc)) throw new InstructionSkillError("an instruction manifest must be a plain JSON object");
  for (const key of Object.keys(doc)) {
    if (MANIFEST_KEYS.includes(key)) continue;
    refuseKnown(key, "manifest"); // throws for authority-shaped and prototype keys
    throw new InstructionSkillError(
      `manifest field "${key}" is not part of the instruction schema — allowed: ${MANIFEST_KEYS.join(", ")}`,
    );
  }
  if (doc.kind !== INSTRUCTION_KIND) {
    throw new InstructionSkillError(`manifest kind must be "${INSTRUCTION_KIND}", found ${JSON.stringify(doc.kind)}`);
  }
  if (doc.schema_version !== INSTRUCTION_SCHEMA_VERSION) {
    throw new InstructionSkillError(
      `manifest schema_version must be ${INSTRUCTION_SCHEMA_VERSION}, found ${JSON.stringify(doc.schema_version)}`,
    );
  }
  const id = stringField(doc.id, { where: "id", max: 64, required: true });
  if (!ID_PATTERN.test(id)) {
    throw new InstructionSkillError(`skill id must match ${ID_PATTERN} (lowercase letters, digits and dashes), found ${JSON.stringify(id)}`);
  }
  const name = stringField(doc.name, { where: "name", max: LIMITS.maxName, required: true });
  const version = stringField(doc.version, { where: "version", max: LIMITS.maxVersion, required: true });
  const description = stringField(doc.description, { where: "description", max: LIMITS.maxDescription });

  const when = doc.when;
  if (!isPlainObject(when)) throw new InstructionSkillError("when must be an object: { task, triggers?, excludes? }");
  for (const key of Object.keys(when)) {
    if (!WHEN_KEYS.includes(key)) {
      refuseKnown(key, "when");
      throw new InstructionSkillError(`when field "${key}" is not part of the schema — allowed: ${WHEN_KEYS.join(", ")}`);
    }
  }
  const task = stringField(when.task, { where: "when.task", max: LIMITS.maxTaskChars, required: true });
  // The task vocabulary is the matcher's, and it is closed. Consulting it here
  // means a manifest is valid or invalid on its own — an unknown task is a
  // schema error, not something the turn silently ignores at match time.
  if (!isKnownTask(task)) {
    throw new InstructionSkillError(
      `when.task "${task}" is not a task this build knows — one of: ${TASK_IDS.join(", ")}`,
    );
  }
  const triggers = phraseList(when.triggers, { where: "when.triggers", max: LIMITS.maxTriggers, maxChars: LIMITS.maxTriggerChars });
  const excludes = phraseList(when.excludes, { where: "when.excludes", max: LIMITS.maxExcludes, maxChars: LIMITS.maxTriggerChars });
  // A phrase in both lists can never be satisfied: refusing it is kinder than
  // letting the owner wonder why their skill never activates.
  const excluded = new Set(excludes.map((e) => e.toLowerCase()));
  for (const trigger of triggers) {
    if (excluded.has(trigger.toLowerCase())) {
      throw new InstructionSkillError(`"${trigger}" appears in both when.triggers and when.excludes — the skill could never activate`);
    }
  }

  const instructions = stringField(doc.instructions, { where: "instructions", max: LIMITS.maxInstructions, required: true });

  const constraintsDoc = doc.constraints === undefined || doc.constraints === null ? {} : doc.constraints;
  if (!isPlainObject(constraintsDoc)) throw new InstructionSkillError("constraints must be an object: { require?, forbid? }");
  for (const key of Object.keys(constraintsDoc)) {
    if (!CONSTRAINT_KEYS.includes(key)) {
      refuseKnown(key, "constraints");
      throw new InstructionSkillError(`constraints field "${key}" is not part of the schema — allowed: ${CONSTRAINT_KEYS.join(", ")}`);
    }
  }
  const require = phraseList(constraintsDoc.require, { where: "constraints.require", max: LIMITS.maxRequire, maxChars: LIMITS.maxConstraintChars });
  const forbid = phraseList(constraintsDoc.forbid, { where: "constraints.forbid", max: LIMITS.maxForbid, maxChars: LIMITS.maxConstraintChars });

  return deepFreeze({
    kind: INSTRUCTION_KIND,
    schema_version: INSTRUCTION_SCHEMA_VERSION,
    id,
    name,
    version,
    description,
    when: { task, triggers: [...triggers], excludes: [...excludes] },
    instructions,
    constraints: { require: [...require], forbid: [...forbid] },
  });
}

/**
 * Parse the bytes of a skill file.
 *
 * The byte limit is applied to the buffer *before* JSON.parse, because a
 * parser is exactly where a 200 MB "instruction" spends its time. A file that
 * is not UTF-8 JSON is refused with the file name, never retried as JS: there
 * is no code path in this module that can evaluate a skill.
 */
export function parseInstructionManifest(raw, { file = "skill" } = {}) {
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ""), "utf8");
  if (buffer.length > LIMITS.maxFileBytes) {
    throw new InstructionSkillError(
      `${file}: ${buffer.length} bytes exceeds the ${LIMITS.maxFileBytes}-byte limit — a skill is notes, not a payload`,
    );
  }
  let doc;
  try {
    doc = JSON.parse(buffer.toString("utf8"));
  } catch (err) {
    throw new InstructionSkillError(`${file}: not valid JSON (${err.message}) — instruction skills are data, never code`);
  }
  const manifest = validateInstructionManifest(doc);
  return { manifest, digest: manifestDigest(manifest) };
}
