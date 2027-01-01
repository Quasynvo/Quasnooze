/**
 * src/skills/skillmd.js — import an agentskills.io SKILL.md as an instruction skill.
 *
 * A SKILL.md is written instructions, so it maps onto the instruction schema
 * (instruction-manifest.js), not onto compiled skills, which are recorded tool
 * calls. The file is untrusted: it is read once, parsed by a deliberately small
 * YAML subset, validated by the same closed schema as a hand-written manifest,
 * and written disabled. Only `enable`, the owner's act, makes it loadable.
 */
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  INSTRUCTION_KIND,
  INSTRUCTION_SCHEMA_VERSION,
  LIMITS,
  InstructionSkillError,
  validateInstructionManifest,
  manifestDigest,
} from "./instruction-manifest.js";
import { readSmallFile, readEnablement, scanSkills, isRealDirectoryChain, SKILL_FILE_RE } from "./loader.js";

/** Frontmatter fields the standard defines. `allowed-tools` is refused below. */
const FIELDS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const fail = (message) => {
  throw new InstructionSkillError(`SKILL.md: ${message}`);
};

/** One scalar: plain, 'single' or "double" quoted. No YAML anchors, tags or flow collections. */
function scalar(raw) {
  const value = raw.trim();
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
      /* reported below */
    }
    fail(`unsupported double-quoted value ${value}`);
  }
  if (value.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(value)) fail(`unterminated single-quoted value ${value}`);
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[&*!\[{%@`]/.test(value)) fail(`unsupported YAML syntax ${JSON.stringify(value)}`);
  return value.replace(/\s+#.*$/, "");
}

/** The indented lines that belong to the key on line `start`. */
function indentedBlock(lines, start) {
  const block = [];
  for (let i = start + 1; i < lines.length && (/^\s/.test(lines[i]) || !lines[i]); i++) block.push(lines[i]);
  return block;
}

function parseFrontmatter(lines) {
  const out = Object.create(null);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (!match) fail(`cannot parse frontmatter line ${JSON.stringify(line)}`);
    const [, key, rest = ""] = match;
    if (!FIELDS.has(key)) fail(`field "${key}" is not part of the standard and is refused`);
    if (key in out) fail(`field "${key}" appears twice`);
    const block = indentedBlock(lines, i);
    i += block.length;
    const text = block.map((l) => l.trim());
    if (key === "metadata") {
      if (rest.trim()) fail("metadata must be an indented map");
      // Validated for shape, then dropped: nothing in the manifest carries it.
      out[key] = text.filter(Boolean).map((entry) => {
        const pair = /^([\w.-]+):(?:\s+(.*))?$/.exec(entry);
        if (!pair) fail(`cannot parse metadata line ${JSON.stringify(entry)}`);
        return [pair[1], scalar(pair[2] ?? "")];
      });
    } else if (/^[|>][+-]?$/.test(rest.trim())) {
      out[key] = text.join(rest.trim().startsWith("|") ? "\n" : " ").trim();
    } else {
      // A plain value may continue on indented lines.
      out[key] = scalar([rest, ...text].join(" "));
    }
  }
  return out;
}

/** Links in the body may not leave the skill folder. */
function checkReferences(body) {
  const links = [...body.matchAll(/\]\(\s*<?([^)\s>]+)|^\s*\[[^\]]+\]:\s*<?([^\s>]+)/gm)].map((m) => m[1] ?? m[2]);
  const local = [];
  for (const link of links) {
    if (/^(?:https?:|mailto:|#)/i.test(link)) continue;
    let path = link;
    try {
      path = decodeURIComponent(link);
    } catch {
      fail(`malformed link ${JSON.stringify(link)}`);
    }
    if (/^(?:[\\/~]|[a-z][a-z0-9+.-]*:)/i.test(path) || path.split(/[\\/]/).includes("..")) {
      fail(`resource path ${JSON.stringify(link)} leaves the skill folder`);
    }
    local.push(link);
  }
  return local;
}

/**
 * Convert SKILL.md text into a validated manifest. Pure: reads and writes nothing.
 * `task` and `triggers` come from the owner, because the standard has neither.
 */
export function parseSkillMd(source, { task, triggers = [] } = {}) {
  const text = String(source ?? "").replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/.exec(text);
  if (!match) fail("must start with frontmatter between two '---' lines");
  const front = parseFrontmatter(match[1].split("\n"));
  if ("allowed-tools" in front) {
    fail('field "allowed-tools" is refused: a skill file cannot pre-approve tools. Remove the line to import the notes');
  }
  const { name, description } = front;
  if (!name || name.length > 64 || !NAME_RE.test(name)) {
    fail(`name must be 1-64 lowercase letters, digits and single hyphens, found ${JSON.stringify(name)}`);
  }
  if (!description || description.length > 1024) fail("description must be 1-1024 characters");

  const body = match[2] ?? "";
  const warnings = [];
  if (checkReferences(body).length) warnings.push("linked resource files are not imported; only the instructions are");
  let summary = description;
  if (summary.length > LIMITS.maxDescription) {
    summary = `${summary.slice(0, LIMITS.maxDescription - 1)}…`;
    warnings.push(`description shortened to ${LIMITS.maxDescription} characters`);
  }
  const dropped = ["license", "compatibility", "metadata"].filter((key) => key in front);
  if (dropped.length) warnings.push(`not carried over: ${dropped.join(", ")}`);

  // Instructions are never truncated: half a rule can mean the opposite.
  const manifest = validateInstructionManifest({
    kind: INSTRUCTION_KIND,
    schema_version: INSTRUCTION_SCHEMA_VERSION,
    id: name,
    name,
    version: "1.0.0",
    description: summary,
    when: { task, triggers },
    instructions: body,
  });
  return { manifest, warnings };
}

/** Import a local SKILL.md (or the folder holding one) into `dir`, disabled. */
export function importSkillMd(source, { task, triggers, dir } = {}) {
  if (!dir) fail("the skills registry has no usable directory — set QUASNOOZE_SKILLS_DIR first");
  let file = source;
  try {
    if (lstatSync(source).isDirectory()) file = join(source, "SKILL.md");
  } catch {
    /* the read below reports it */
  }
  const read = readSmallFile(file, LIMITS.maxFileBytes);
  if (read.error) fail(read.error);
  const { manifest, warnings } = parseSkillMd(read.bytes.toString("utf8"), { task, triggers });

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isRealDirectoryChain(dir)) fail(`${dir} is not a real directory, or a symlink sits in its path`);
  // An old approval for this id could match the new content and enable it at once.
  if (readEnablement(dir)[manifest.id]) {
    fail(`"${manifest.id}" already has an approval on record — run \`quasnooze skills disable ${manifest.id}\` first`);
  }
  const taken = scanSkills({ value: dir }).skills.find((s) => s.manifest.id === manifest.id);
  if (taken) fail(`a skill with id "${manifest.id}" already exists (${taken.file}); it was not overwritten`);

  const fileName = `${manifest.id}.v${manifest.version}.json`;
  if (!SKILL_FILE_RE.test(fileName)) fail(`cannot build a safe file name from ${JSON.stringify(manifest.id)}`);
  const out = join(dir, fileName);
  try {
    writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  } catch (err) {
    fail(`cannot write ${out}: ${err.code ?? err.message}`);
  }
  return { id: manifest.id, file: out, digest: manifestDigest(manifest), warnings };
}
