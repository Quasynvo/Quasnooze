/**
 * src/skills/registry.js — where compiled skills live, and the owner's review.
 *
 * The same discipline as the tool registry (docs/TOOL-INVENTORY.md): no
 * marketplace, no auto-install, no self-approval. A skill becomes runnable
 * only when the owner approves *its content* — approval is recorded against
 * the manifest's sha256, not its filename. Edit the skill after approval and
 * the approval goes stale: the loader says so and replay refuses until the
 * owner reviews again. Revoking is one command and never deletes the file.
 *
 * Storage: <data>/skills/<name>.json plus <data>/skills/approvals.json —
 * local files under PINCH_DATA like every other piece of state, mode 0600.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, openSync, fchmodSync, fsyncSync, closeSync, renameSync, unlinkSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { config } from "../config.js";
import { SkillError, NAME_PATTERN, validateSkill, skillDigest } from "./manifest.js";

const SKILLS_DIR = join(config.dataDir, "skills");
const SKILLS_ROOT = resolve(SKILLS_DIR);

export function skillsDir() {
  return SKILLS_DIR;
}

/** True only when `abs` is strictly inside `SKILLS_ROOT` (never a sibling sharing the prefix). */
function isStrictlyInsideSkills(abs) {
  return abs.startsWith(SKILLS_ROOT + sep);
}

/** The skills root itself, re-resolved and re-proven to be itself. Every
 *  directory-level file sink (readdir, mkdir) takes this value — never the
 *  raw configured constant. */
function skillsRoot() {
  const root = resolve(SKILLS_DIR);
  if (root !== SKILLS_ROOT) return null;
  return root;
}

/** Build a path under the skills root and prove it stays strictly inside it. */
function insideSkills(segment) {
  const file = join(SKILLS_ROOT, segment);
  const abs = resolve(file);
  if (!isStrictlyInsideSkills(abs)) return null;
  return abs;
}

function approvalsPath() {
  return insideSkills("approvals.json");
}

/** Skill names become file names — allowlist the shape, then prove containment.
 *
 *  When the file already exists, the name is resolved *through the directory
 *  listing*: the caller's string only selects an entry by exact equality, and
 *  the path handed to any file sink is built from the entry's own name — no
 *  caller-controlled byte ever becomes a path component. Only a first save
 *  (no entry yet) constructs the name directly, and that value is re-proven
 *  to sit inside the skills directory before it is used.
 */
function skillPath(name, { mustExist = false } = {}) {
  const raw = String(name ?? "");
  if (!NAME_PATTERN.test(raw)) {
    throw new SkillError(`invalid skill name ${JSON.stringify(raw)} — names match ${NAME_PATTERN}`);
  }
  if (raw === "approvals") {
    throw new SkillError('invalid skill name "approvals" — reserved for the approval records file');
  }
  const wanted = `${raw}.json`;
  let entry = null;
  const dir = skillsRoot();
  if (dir !== null) {
    try {
      entry = readdirSync(dir, { withFileTypes: true }).find((e) => e.isFile() && e.name === wanted) ?? null;
    } catch {
      /* the directory may not exist yet */
    }
  }
  if (entry) {
    const file = insideSkills(entry.name);
    if (file === null) throw new SkillError("invalid skill name");
    return file;
  }
  if (mustExist) return null;
  const file = insideSkills(wanted);
  if (file === null) throw new SkillError("invalid skill name");
  return file;
}

/** Approvals are keyed by skill name: build a null-prototype map and copy only
 *  allowlisted keys, so no stored content can ever reach Object.prototype. */
function readApprovals() {
  const out = Object.create(null);
  const path = approvalsPath();
  if (path === null) return out;
  try {
    const doc = JSON.parse(readFileSync(path, "utf8"));
    if (doc && typeof doc === "object" && !Array.isArray(doc)) {
      for (const key of Object.keys(doc)) {
        if (NAME_PATTERN.test(key)) out[key] = doc[key];
      }
    }
  } catch {
    /* no approvals yet */
  }
  return out;
}

function atomicWriteSkillFile(dir, target, content, label) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const abs = resolve(target);
  if (!isStrictlyInsideSkills(abs)) throw new SkillError(`refusing to write ${label}: outside the skills directory`);
  try {
    if (lstatSync(abs).isSymbolicLink()) throw new SkillError(`refusing to overwrite ${label}: symbolic link`);
  } catch (err) {
    if (err instanceof SkillError) throw err;
    if (err?.code !== "ENOENT") throw err;
  }
  const tmp = `${abs}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      try { fchmodSync(fd, 0o600); } catch { /* Windows ACLs handle user ownership */ }
      writeFileSync(fd, content, "utf8");
      try { fsyncSync(fd); } catch { /* some filesystems refuse fsync */ }
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, abs);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* best-effort tmp cleanup */ }
    throw err;
  }
}

function writeApprovals(doc) {
  const dir = skillsRoot();
  const path = approvalsPath();
  if (dir === null || path === null) throw new SkillError("invalid skills directory");
  atomicWriteSkillFile(dir, path, `${JSON.stringify(doc, null, 2)}\n`, "approvals.json");
}

/** Read a skill file the careful way: a regular file, not a symlink out. */
function readSkillFile(name) {
  const file = skillPath(name, { mustExist: true });
  if (file === null) return null;
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new SkillError(`refusing to load ${file}: not a regular file`);
  }
  const abs = resolve(file);
  if (!isStrictlyInsideSkills(abs)) {
    throw new SkillError(`refusing to load ${String(name ?? "")}: outside the skills directory`);
  }
  return readFileSync(abs, "utf8");
}

/**
 * Save a compiled (or re-validated) manifest. Saving never approves: the
 * approval gate is a separate, deliberate owner action.
 */
export function saveSkill(manifest) {
  const skill = validateSkill(manifest);
  const dir = skillsRoot();
  if (dir === null) throw new SkillError("invalid skills directory");
  atomicWriteSkillFile(dir, skillPath(skill.name), `${JSON.stringify(skill, null, 2)}\n`, `skill ${skill.name}`);
  return { name: skill.name, digest: skillDigest(skill) };
}

/**
 * Load a skill with its approval state.
 *
 * @returns {{manifest: object, digest: string, approval: {approved: boolean, stale: boolean, approved_at: string|null}}}
 *   `approved` is true only when the owner approved *this exact content*;
 *   `stale` marks content that changed after approval (approved: false for
 *   it as well — a stale approval is not an approval).
 */
export function loadSkill(name) {
  const raw = readSkillFile(name);
  if (raw === null) throw new SkillError(`no such skill: ${String(name ?? "")}`);
  const manifest = validateSkill(JSON.parse(raw));
  const digest = skillDigest(manifest);
  const record = readApprovals()[manifest.name];
  const matches = Boolean(record) && record.digest === digest;
  return {
    manifest,
    digest,
    approval: {
      approved: matches,
      stale: Boolean(record) && !matches,
      approved_at: matches ? (record.approved_at ?? null) : null,
    },
  };
}

/** True when a *compiled* skill of this name exists, without parsing it.
 *  The CLI uses this to disambiguate `skills show <name>`, which exists in both
 *  worlds: a compiled skill (executable memory) and an instruction skill (notes). */
export function skillPathExists(name) {
  try {
    return skillPath(name, { mustExist: true }) !== null;
  } catch {
    return false;
  }
}

/** List skills with their approval state. Never throws on one bad file: a
 *  corrupt skill is reported, not allowed to hide the healthy ones. */
export function listSkills() {
  let entries;
  const dir = skillsRoot();
  if (dir === null) return [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const rows = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name === "approvals.json") continue;
    const name = entry.name.slice(0, -5);
    if (!NAME_PATTERN.test(name)) continue;
    try {
      const loaded = loadSkill(name);
      rows.push({
        name,
        description: loaded.manifest.description,
        steps: loaded.manifest.steps.length,
        approved: loaded.approval.approved,
        stale: loaded.approval.stale,
      });
    } catch (err) {
      rows.push({ name, error: err.message });
    }
  }
  return rows;
}

/**
 * The owner's review: approve the *content* currently stored under this name.
 * Re-approving after an edit is the same call — review the diff first
 * (`quasnooze skills show`), then approve.
 */
export function approveSkill(name) {
  const raw = readSkillFile(name);
  if (raw === null) throw new SkillError(`no such skill: ${String(name ?? "")}`);
  const manifest = validateSkill(JSON.parse(raw));
  const digest = skillDigest(manifest);
  const approvals = readApprovals();
  approvals[manifest.name] = { digest, approved_at: new Date().toISOString() };
  writeApprovals(approvals);
  return { name: manifest.name, digest };
}

/** Revoke the approval, keep the file. Replay stops immediately. */
export function revokeSkill(name) {
  const safe = String(name ?? "");
  if (!NAME_PATTERN.test(safe)) throw new SkillError(`invalid skill name ${JSON.stringify(safe)}`);
  const approvals = readApprovals();
  const existed = Boolean(approvals[safe]);
  delete approvals[safe];
  writeApprovals(approvals);
  return { name: safe, revoked: existed };
}

/** Remove the skill and its approval record. */
export function deleteSkill(name) {
  const file = skillPath(name, { mustExist: true });
  const { revoked } = revokeSkill(name);
  let deleted = false;
  if (file !== null) {
    const abs = resolve(file);
    if (!isStrictlyInsideSkills(abs)) {
      throw new SkillError(`refusing to delete ${String(name ?? "")}: outside the skills directory`);
    }
    unlinkSync(abs);
    deleted = true;
  }
  return { name: String(name), deleted, approvalRevoked: revoked };
}
