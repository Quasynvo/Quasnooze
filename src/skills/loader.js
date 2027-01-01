/**
 * src/skills/loader.js — the trusted directory, read the careful way.
 *
 * Owner-configured location (`QUASNOOZE_SKILLS_DIR`), never inside the
 * workspace, obeyed only when the path is absolute and free of `..`, and only
 * when every path component is a real directory — a symlinked parent is how a
 * "trusted" directory ends up pointing at `/tmp` written by somebody else.
 *
 * What this module will and will not do:
 *
 *   reads   the directory, one file at a time, `lstat` first, bytes capped
 *           before parse, name allowlisted (`<id>.v<version>.json`)
 *   refuses symlinks, non-regular files, oversized files, bad JSON, unknown
 *           or authority-shaped fields, duplicate ids, duplicate enablement
 *   never   imports, evaluates, spawns, installs or fetches anything
 *
 * Enablement is content-bound. `skills-enabled.json` records
 * `{ id: { digest, version, enabled_at } }`; a skill whose current digest does
 * not match the record is *not* enabled, it is *changed*. Re-enabling a changed
 * skill is the owner's deliberate act (CLI `enable`, or re-review after an edit),
 * which is why an edit cannot silently inherit an approval — the same rule the
 * compiled-skill registry uses for its manifests.
 */
import {
  lstatSync,
  openSync,
  fchmodSync,
  fsyncSync,
  fstatSync,
  closeSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  constants as FS,
} from "node:fs";
import { isAbsolute, join, resolve, sep, dirname } from "node:path";
import { config } from "../config.js";
import { ID_PATTERN, LIMITS, InstructionSkillError, parseInstructionManifest } from "./instruction-manifest.js";
import { isKnownTask, describeTasks } from "./task-match.js";

export const ENABLED_FILE = "skills-enabled.json";

/** `<id>.v<version>.json` — the only file shape the loader will even look at. */
export const SKILL_FILE_RE = /^([a-z0-9][a-z0-9-]{0,63})\.v([0-9A-Za-z][0-9A-Za-z.+-]{0,39})\.json$/;

/**
 * Resolve the owner-configured registry directory, or explain why it is not
 * usable. Returns `{ dir: null, reason }` rather than throwing: the agent asks
 * this on every coding turn and a misconfiguration must not fail the turn.
 *
 * @param {{ value?: string, workspaceRoots?: string[] }} [options]
 */
export function resolveSkillsDir({ value = config.skillsDir, workspaceRoots = config.workspaceRoots } = {}) {
  const configured = String(value ?? "").trim();
  if (!configured) return { dir: null, reason: "disabled", detail: "QUASNOOZE_SKILLS_DIR is empty: no instruction skills are loaded." };
  if (!isAbsolute(configured)) {
    return { dir: null, reason: "not-absolute", detail: `QUASNOOZE_SKILLS_DIR must be an absolute path, found ${JSON.stringify(configured)}.` };
  }
  if (configured.split(/[\\/]+/).includes("..")) {
    return { dir: null, reason: "traversal", detail: "QUASNOOZE_SKILLS_DIR must not contain '..' segments." };
  }
  const dir = resolve(configured);
  const inside = (parent) => dir === resolve(parent) || dir.startsWith(`${resolve(parent)}${sep}`);
  for (const root of workspaceRoots || []) {
    if (inside(root)) {
      return {
        dir: null,
        reason: "inside-workspace",
        detail: `${dir} is inside the workspace (${resolve(root)}). A skill the agent can write is a skill that can rewrite its own approval.`,
      };
    }
  }
  return { dir, reason: null, detail: null };
}

/**
 * True when `dir` and every ancestor is a real directory that is not a symlink.
 * Walks up to the filesystem root; cheap enough to call once per scan.
 */
export function isRealDirectoryChain(dir) {
  let current = resolve(dir);
  for (;;) {
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      return false;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const parent = dirname(current);
    if (parent === current) return true;
    current = parent;
  }
}

/**
 * The file mode a skill manifest must have: not writable by group or other.
 *
 * The registry never writes a skill file — the owner does — so the loader is
 * where an over-shared file is caught. A manifest any local user can edit is a
 * manifest whose approval belongs to whoever edits it next; enabling it would
 * bind a digest the owner did not choose. 0o022 is refused, and only on POSIX:
 * Windows reports synthetic mode bits, and refusing there would make the
 * feature unusable for a reason that is not true.
 */
export function modeProblem(stat, platform = process.platform) {
  if (platform === "win32") return null;
  if (!stat || typeof stat.mode !== "number") return null;
  const mode = stat.mode & 0o777;
  if ((mode & 0o022) !== 0) return `mode ${mode.toString(8)} is writable by group or others`;
  return null;
}

/**
 * Read one small file through a descriptor, refusing anything that is not a
 * regular file it opened itself.
 *
 * Every answer here comes from the descriptor, never from a name looked up
 * twice. `O_NOFOLLOW` refuses a symlink at open time, `fstat` describes the file
 * that was opened, and the bytes are read from that same fd — so a file swapped
 * between two calls cannot produce a signature over one set of bytes and text
 * from another. For a feature whose approval *is* a sha256, that is the whole
 * property, not a nicety.
 *
 * Bounded, because the size cannot be trusted: read one byte past the ceiling
 * and refuse if it arrives, so a file that grows while it is read still cannot
 * cost more than the ceiling.
 *
 * `maxBytes` is passed in rather than read from LIMITS so the enablement record
 * and the manifests can have different ceilings.
 */
export function readSmallFile(file, maxBytes) {
  let fd;
  try {
    fd = openSync(file, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0));
  } catch (err) {
    if (err.code === "ELOOP") return { error: "refused: a symbolic link is never followed" };
    if (err.code === "EISDIR") return { error: "refused: not a regular file" };
    return { error: `cannot open: ${err.code ?? err.message}` };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { error: "refused: not a regular file" };
    if (stat.size > maxBytes) {
      return { error: `refused: ${stat.size} bytes exceeds the ${maxBytes}-byte limit` };
    }
    const bytes = readFileSync(fd);
    if (bytes.length > maxBytes) {
      return { error: `refused: grew past the ${maxBytes}-byte limit while being read` };
    }
    return { bytes, stat };
  } catch (err) {
    return { error: `cannot read: ${err.code ?? err.message}` };
  } finally {
    closeSync(fd);
  }
}

/** Read one manifest: regular, not a link, small enough, then parsed. */
function readSkillBytes(dir, fileName) {
  return readSmallFile(join(dir, fileName), LIMITS.maxFileBytes);
}

/**
 * Read the enablement record. Null-prototype map, allowlisted keys only, so no
 * stored content can reach the prototype chain.
 */
export function readEnablement(dir) {
  const out = Object.create(null);
  const file = join(dir, ENABLED_FILE);
  if (!existsSync(file)) return out;
  const read = readSmallFile(file, 256 * 1024);
  if (read.error) return out;
  try {
    const doc = JSON.parse(read.bytes.toString("utf8"));
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return out;
    for (const key of Object.keys(doc)) {
      if (!ID_PATTERN.test(key)) continue;
      const record = doc[key];
      if (!record || typeof record !== "object" || Array.isArray(record)) continue;
      if (typeof record.digest !== "string" || !/^[a-f0-9]{64}$/.test(record.digest)) continue;
      out[key] = {
        digest: record.digest,
        version: typeof record.version === "string" ? record.version.slice(0, 40) : null,
        enabled_at: typeof record.enabled_at === "string" ? record.enabled_at.slice(0, 40) : null,
      };
    }
  } catch {
    /* a corrupt enablement file enables nothing: fail closed */
  }
  return out;
}

function writeEnablement(dir, doc) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, ENABLED_FILE);
  try {
    if (lstatSync(file).isSymbolicLink()) throw new InstructionSkillError(`refusing to overwrite symbolic link ${ENABLED_FILE}`);
  } catch (err) {
    if (err instanceof InstructionSkillError) throw err;
    if (err?.code !== "ENOENT") throw err;
  }
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      try { fchmodSync(fd, 0o600); } catch { /* Windows ACLs handle user ownership */ }
      writeFileSync(fd, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
      try { fsyncSync(fd); } catch { /* some filesystems refuse fsync */ }
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* best-effort tmp cleanup */ }
    throw err;
  }
  return file;
}

/** The state of one id in the enablement record, against current content. */
function enablementState(id, digest, enablement) {
  const record = enablement[id];
  if (!record) return "disabled";
  if (record.digest === digest) return "enabled";
  return "changed"; // content moved under an approval; disabled until re-reviewed
}

/**
 * Scan the registry.
 *
 * Never throws for a bad file: a broken skill is reported with its reason and
 * the healthy ones still load. The one thing it does refuse outright is an
 * unusable *directory*, because a half-scanned registry pretending to be whole
 * is how an owner ends up believing a skill is active when it is not.
 *
 * @returns {{
 *   dir: string|null, reason: string|null, detail: string|null,
 *   skills: Array<object>, rejected: Array<{file: string, reason: string}>,
 *   duplicates: Array<{id: string, kept: string, ignored: string[]}>
 * }}
 */
export function scanSkills({ dir: dirOverride, workspaceRoots, value } = {}) {
  const resolved = resolveSkillsDir({ ...(value === undefined ? {} : { value }), ...(workspaceRoots ? { workspaceRoots } : {}) });
  const result = { dir: resolved.dir, reason: resolved.reason, detail: resolved.detail, skills: [], rejected: [], duplicates: [] };
  if (!resolved.dir) return result;
  if (!isRealDirectoryChain(resolved.dir)) {
    return { ...result, dir: null, reason: "not-a-real-directory", detail: `${resolved.dir} is missing, or a symlink sits in its path.` };
  }
  let entries;
  try {
    entries = readdirSync(resolved.dir, { withFileTypes: true });
  } catch (err) {
    return { ...result, dir: null, reason: "unreadable", detail: `cannot read ${resolved.dir}: ${err.code ?? err.message}` };
  }
  const enablement = readEnablement(resolved.dir);
  const byId = new Map();

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === ENABLED_FILE) continue;
    if (!entry.name.endsWith(".json")) continue;
    const nameMatch = SKILL_FILE_RE.exec(entry.name);
    if (!nameMatch) {
      result.rejected.push({ file: entry.name, reason: `file name must be <id>.v<version>.json with a lowercase id (allowed: ${ID_PATTERN}), found ${entry.name}` });
      continue;
    }
    if (!entry.isFile()) {
      // dirents report a symlink as neither file nor directory: refuse by name.
      result.rejected.push({ file: entry.name, reason: "refused: not a regular file (a directory or symbolic link)" });
      continue;
    }
    const read = readSkillBytes(resolved.dir, entry.name);
    if (read.error) {
      result.rejected.push({ file: entry.name, reason: read.error });
      continue;
    }
    const unsafeMode = modeProblem(read.stat);
    if (unsafeMode) {
      result.rejected.push({ file: entry.name, reason: `refused: ${unsafeMode} — chmod 644 ${entry.name} once it is yours alone` });
      continue;
    }
    let parsed;
    try {
      parsed = parseInstructionManifest(read.bytes, { file: entry.name });
    } catch (err) {
      result.rejected.push({ file: entry.name, reason: err.message });
      continue;
    }
    const { manifest, digest } = parsed;
    const [, fileId, fileVersion] = nameMatch;
    if (manifest.id !== fileId) {
      result.rejected.push({ file: entry.name, reason: `id "${manifest.id}" does not match the file name (${fileId}) — one file, one identity` });
      continue;
    }
    if (manifest.version !== fileVersion) {
      result.rejected.push({ file: entry.name, reason: `version "${manifest.version}" does not match the file name (v${fileVersion})` });
      continue;
    }
    if (!isKnownTask(manifest.when.task)) {
      result.rejected.push({ file: entry.name, reason: `when.task "${manifest.when.task}" is not a task this build knows:\n${describeTasks()}` });
      continue;
    }
    const skill = Object.freeze({
      manifest,
      digest,
      file: entry.name,
      state: enablementState(manifest.id, digest, enablement),
      approved_at: enablement[manifest.id]?.digest === digest ? (enablement[manifest.id].enabled_at ?? null) : null,
    });
    if (byId.has(manifest.id)) {
      // Same id twice is a refusal, not a "latest wins": two owners' edits in
      // one directory must not race for control of one identity. The first file
      // in filename order is reported and the rest are recorded as ignored.
      const kept = byId.get(manifest.id);
      result.duplicates.push({ id: manifest.id, kept: kept.file, ignored: [entry.name] });
      continue;
    }
    byId.set(manifest.id, skill);
    result.skills.push(skill);
  }
  // A duplicate id disables *every* copy: honouring the first silently is the
  // same failure as honouring the last, with better manners.
  const duplicated = new Set(result.duplicates.map((d) => d.id));
  result.skills = result.skills.map((skill) =>
    duplicated.has(skill.manifest.id) ? Object.freeze({ ...skill, state: "duplicate" }) : skill,
  );
  return result;
}

/** Enabled skills only, in stable id order. The one list a turn may use. */
export function enabledSkills(scan = scanSkills()) {
  return scan.skills
    .filter((skill) => skill.state === "enabled")
    .sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
}

/** Look one up by id, from a fresh scan. Returns `{ skill }` or `{ skill: null, reason }`. */
export function findSkill(scan, id) {
  const skill = scan.skills.find((s) => s.manifest.id === String(id ?? ""));
  return skill ? { skill, reason: null } : { skill: null, reason: `no skill with id ${JSON.stringify(String(id ?? ""))}` };
}

/**
 * Enable one skill, binding the approval to its current content digest.
 * Refuses anything not currently loadable, and a duplicate id (an ambiguous
 * identity must be fixed in the directory, not resolved by an approval).
 */
export function enableSkill(id, { dir = scanSkills().dir } = {}) {
  if (!dir) throw new InstructionSkillError("the skills registry has no usable directory — set QUASNOOZE_SKILLS_DIR first");
  const scan = scanSkills({ value: dir });
  const { skill, reason } = findSkill(scan, id);
  if (!skill) throw new InstructionSkillError(reason);
  if (skill.state === "duplicate") {
    const dup = scan.duplicates.find((d) => d.id === skill.manifest.id);
    throw new InstructionSkillError(`duplicate id "${skill.manifest.id}": ${dup.kept} and ${dup.ignored.join(", ")} — remove one before enabling`);
  }
  const doc = readEnablement(dir);
  doc[skill.manifest.id] = { digest: skill.digest, version: skill.manifest.version, enabled_at: new Date().toISOString() };
  writeEnablement(dir, doc);
  return { id: skill.manifest.id, digest: skill.digest, version: skill.manifest.version };
}

/** Disable one skill. One command, no review, no content read: revocation is cheap. */
export function disableSkill(id, { dir = scanSkills().dir } = {}) {
  const safe = String(id ?? "");
  if (!ID_PATTERN.test(safe)) throw new InstructionSkillError(`invalid skill id ${JSON.stringify(safe)}`);
  if (!dir) throw new InstructionSkillError("the skills registry has no usable directory — set QUASNOOZE_SKILLS_DIR first");
  const doc = readEnablement(dir);
  const existed = Boolean(doc[safe]);
  delete doc[safe];
  writeEnablement(dir, doc);
  return { id: safe, disabled: existed };
}

/** A disabled-by-default starter manifest, so the shape is documented in the product. */
export function exampleManifest(id = "review-my-style") {
  return {
    kind: "quasnooze-instruction-skill",
    schema_version: 1,
    id,
    name: "Review notes in my style",
    version: "1.0.0",
    description: "How I want a code review written: findings first, severity named, no praise padding.",
    when: {
      task: "review",
      triggers: ["review", "look over this", "critique"],
      excludes: ["review my calendar"],
    },
    instructions:
      "Lead with defects, ordered by severity (high, medium, low). Name the file and the line for each. " +
      "State the failure mode, not just the smell. Then one short paragraph on what is good. " +
      "Do not restate what the change does; the diff is right there.",
    constraints: {
      require: ["every finding names a file", "severity stated for each finding"],
      forbid: ["praise without a specific reason"],
    },
  };
}

/** Display string for one skill row: the state, and what enabled it. */
export function describeSkill(skill) {
  const state = {
    enabled: "enabled",
    disabled: "ready — not enabled",
    changed: "content changed since it was enabled — re-review and enable again",
    duplicate: "duplicate id — every copy is refused",
  }[skill.state] ?? skill.state;
  return `${skill.manifest.id} v${skill.manifest.version} (${skill.manifest.when.task}) — ${state}`;
}
