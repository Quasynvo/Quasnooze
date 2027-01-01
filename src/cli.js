#!/usr/bin/env node
/**
 * cli.js — use Quasnooze without a browser.
 *
 *   node src/cli.js ask "explain this stack trace"
 *   node src/cli.js chat
 *   node src/cli.js tools [--json] [--strict]
 *   node src/cli.js skills list|show|compile|approve|revoke|delete|replay
 *
 * Same agent, same memory, same approval flow — just a terminal.
 * `tools` inspects static capability and trust metadata without loading plugins.
 */
import { createInterface } from "node:readline/promises";
import { readFileSync } from "node:fs";
import { stdin, stdout } from "node:process";

const C = {
  coral: (s) => `\x1b[38;5;87m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  teal: (s) => `\x1b[38;5;79m${s}\x1b[0m`,
  gold: (s) => `\x1b[38;5;214m${s}\x1b[0m`,
};

const TOOLS_USAGE =
  "quasnooze tools [--json] [--strict]\n" +
  "Read-only capability and trust inventory across built-in tools,\n" +
  "QUASNOOZE_TOOLS, QUASNOOZE_MACROS, QUASNOOZE_TOOLS_DIR and QUASNOOZE_MCP. Never imports plugins,\n" +
  "runs commands, executes macro phrases or spawns MCP servers.\n" +
  "See docs/TOOL-INVENTORY.md.";

const SKILLS_USAGE = `quasnooze skills list [--json]
quasnooze skills show <name>
quasnooze skills compile <name> --from <turn.json> [--description <text>]
quasnooze skills approve <name> | revoke <name> | delete <name>
quasnooze skills replay <name> [--yes] [--unattended]
Skills are compiled conversation turns: ordered tool calls with their exact
arguments (docs/SKILLS.md). Replay makes zero model calls, re-checks every
permission and verifies every applied step. Nothing runs before the owner
approves the skill's content. --yes approves dangerous steps for that one
replay and counts as fresh consent for typed input, because the owner typed it.
If the world drifted (the file moved, the task closed), replay offers a bounded
repair or stops — it never guesses a target. --unattended stops on drift
without asking: there is nobody to repair with.`;

/**
 * The instruction-skill half of `quasnooze skills` (issue #151).
 *
 * The other half — compile, show, approve, revoke, delete, replay — manages
 * *compiled* skills, which are executable memory. These subcommands manage
 * *instruction* skills, which are notes. They share a noun and nothing else, so
 * the executable verbs keep their names and the instruction verbs are additive
 * and non-destructive: `ls`, `show`, `import`, `enable`, `disable`, `scan`,
 * `test`, `example`, `tasks`.
 *
 * Nothing here executes a skill. `scan` reads, `enable` records a digest,
 * `disable` deletes a record, `test` prints what a turn would load. `import`
 * converts a local SKILL.md and never enables it. Nothing fetches: there is no
 * marketplace, and a path that could reach one is a path this feature lacks.
 */
const INSTRUCTION_USAGE = `quasnooze skills ls [--json]        instruction skills in the trusted directory, and their state
quasnooze skills show <id>           one manifest, its digest, and what enabled it
quasnooze skills import <SKILL.md|folder> --task <task> [--trigger <phrase>]...
                                     copy a local agentskills.io skill in, NOT enabled
quasnooze skills enable <id>         approve this CONTENT (bound to its sha256)
quasnooze skills disable <id>        revoke; the file stays on disk
quasnooze skills scan                every refusal, with the file and the reason
quasnooze skills test "<message>"    what a turn with this message would load (no model, no tools)
quasnooze skills fixtures            run the bundled routing fixtures (no model, no tools)
quasnooze skills tasks               the task vocabulary a manifest may name
quasnooze skills example [id]        print a starter manifest (writes nothing)

Instruction skills are notes in JSON you own: they cannot grant a tool, run
code, install anything or change the system prompt. Set QUASNOOZE_SKILLS_DIR to
an absolute path outside the workspace, then enable each skill by content
digest after reading it. See docs/SKILLS.md.`;

async function runInstructionSkillsCli(sub, name, args) {
  const C = {
    dim: (s) => `\x1b[2m${s}\x1b[0m`,
    bold: (s) => `\x1b[1m${s}\x1b[0m`,
    teal: (s) => `\x1b[38;5;79m${s}\x1b[0m`,
    gold: (s) => `\x1b[38;5;214m${s}\x1b[0m`,
    red: (s) => `\x1b[38;5;203m${s}\x1b[0m`,
  };
  const { scanSkills, enableSkill, disableSkill, enabledSkills } = await import("./skills/loader.js");
  const { validateInstructionManifest, manifestDigest } = await import("./skills/instruction-manifest.js");
  const { exampleManifest } = await import("./skills/loader.js");
  const { describeRegistry } = await import("./agent/instruction-skills.js");
  const { describeTasks, classifyTask } = await import("./skills/task-match.js");
  const { selectSkills, renderSelection } = await import("./skills/select.js");
  const { config } = await import("./config.js");
  // `quasnooze skills scan --json` puts the flag in `name`; treat both slots as
  // one argument list so a flag is a flag wherever it sits.
  const argv = [name, ...args].filter((x) => typeof x === "string" && x !== "");
  const report = describeRegistry();

  const requireDir = () => {
    if (report.dir) return true;
    console.error(C.red(`skills: registry unusable (${report.reason})`));
    if (report.detail) console.error(C.dim(`  ${report.detail}`));
    console.error(C.dim("  set QUASNOOZE_SKILLS_DIR to an absolute path outside QUASNOOZE_WORKSPACE"));
    process.exitCode = 1;
    return false;
  };

  if (sub === "ls" || sub === "list") {
    if (argv.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (!report.dir) {
      console.log(C.gold(`no registry: ${report.reason}`));
      console.log(C.dim(`  ${report.detail ?? ""}`));
      return;
    }
    console.log(`${C.dim("registry")} ${report.dir}  ${C.dim(`mode=${config.skillsMode || "auto"} ${report.enabled} enabled`)}`);
    if (!report.skills.length) {
      console.log(C.dim("nothing loadable — `quasnooze skills example > <dir>/review.v1.0.0.json` starts one"));
    }
    for (const skill of report.skills) {
      const badge = skill.state === "enabled" ? C.teal("enabled") : skill.state === "changed" ? C.gold("changed — re-review") : skill.state === "duplicate" ? C.red("duplicate id") : C.dim("not enabled");
      console.log(`  ${C.bold(skill.id.padEnd(22))} v${skill.version.padEnd(8)} ${skill.task.padEnd(15)} ${badge}  ${C.dim(skill.name)}`);
    }
    if (report.rejected.length) console.log(C.gold(`  ${report.rejected.length} file(s) refused — \`quasnooze skills scan\` for the reasons`));
    return;
  }
  if (sub === "show") {
    if (!requireDir()) return;
    const skill = scanSkills().skills.find((s) => s.manifest.id === name);
    if (!skill) {
      console.error(C.red(`skills: no skill with id ${JSON.stringify(String(name ?? ""))}`));
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ file: skill.file, state: skill.state, digest: skill.digest, approved_at: skill.approved_at, manifest: skill.manifest }, null, 2));
    return;
  }
  if (sub === "enable") {
    if (!requireDir()) return;
    const result = enableSkill(name, { dir: report.dir });
    console.log(`${C.teal("enabled")} ${result.id} v${result.version} — content digest ${result.digest.slice(0, 12)}…`);
    console.log(C.dim("  editing the file invalidates this; re-read it and enable again"));
    return;
  }
  if (sub === "disable") {
    if (!requireDir()) return;
    const result = disableSkill(name, { dir: report.dir });
    console.log(result.disabled ? `disabled ${result.id} (the file stays)` : `${result.id} was not enabled`);
    return;
  }
  if (sub === "scan") {
    if (!requireDir()) return;
    const summary = {
      dir: report.dir,
      mode: config.skillsMode,
      skills: report.skills.map((s) => `${s.id} v${s.version} (${s.task}) — ${s.state}`),
      rejected: report.rejected,
      duplicates: report.duplicates,
    };
    if (argv.includes("--json")) console.log(JSON.stringify(summary, null, 2));
    else {
      for (const line of summary.skills) console.log(`  ${line}`);
      for (const row of report.rejected) console.log(`  ${C.red("refused")} ${row.file}: ${C.dim(row.reason)}`);
      for (const dup of report.duplicates) console.log(`  ${C.red("duplicate")} ${dup.id}: kept ${dup.kept}, ignored ${dup.ignored.join(", ")}`);
      if (!summary.skills.length && !report.rejected.length) console.log(C.dim("nothing in the registry"));
    }
    if (report.rejected.length || report.duplicates.length) process.exitCode = 1;
    return;
  }
  if (sub === "test") {
    // Offline dry run: the same selector, the same renderer, no model call and
    // no tool. This is what a real turn would see, verbatim.
    const message = [name, ...args].filter((x) => x && !x.startsWith("--")).join(" ");
    if (!message) {
      console.error('usage: quasnooze skills test "review this diff"');
      process.exitCode = 1;
      return;
    }
    if (!report.dir) {
      console.log(C.gold(`no registry (${report.reason}) — a turn would load no notes`));
      return;
    }
    const task = classifyTask(message);
    const selection = selectSkills(message, enabledSkills(scanSkills()));
    console.log(`${C.dim("task")}  ${selection.task ?? `none (${task.reason})`}`);
    console.log(`${C.dim("match")} ${selection.reason}`);
    console.log(`${C.dim("loads")} ${selection.skills.map((s) => s.manifest.id).join(", ") || "nothing"}`);
    for (const drop of selection.dropped) console.log(`  ${C.gold("skipped")} ${drop.id}: ${drop.why}`);
    if (argv.includes("--json")) {
      console.log(JSON.stringify(selection.skills.map((s) => ({ id: s.manifest.id, by: s.matchBy, manifest: s.manifest })), null, 2));
    } else if (selection.skills.length) {
      console.log(`\n${C.dim("--- exactly what the model would receive ---")}\n`);
      console.log(renderSelection(selection));
    }
    return;
  }
  if (sub === "import") {
    if (!requireDir()) return;
    const { importSkillMd } = await import("./skills/skillmd.js");
    let source = null;
    let task = null;
    const triggers = [];
    try {
      for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--task") task = argv[++i];
        else if (argv[i] === "--trigger") triggers.push(argv[++i]);
        else if (argv[i].startsWith("--") || source) throw new Error(`unexpected argument ${JSON.stringify(argv[i])}`);
        else source = argv[i];
      }
      if (!source || !task) throw new Error("usage: quasnooze skills import <SKILL.md|folder> --task <task> [--trigger <phrase>]");
      const result = importSkillMd(source, { task, triggers, dir: report.dir });
      for (const warning of result.warnings) console.log(C.gold(`  note: ${warning}`));
      console.log(`imported ${result.id} → ${result.file} ${C.dim("(not enabled)")}`);
      console.log(C.dim(`read it with \`quasnooze skills show ${result.id}\`, then \`quasnooze skills enable ${result.id}\``));
    } catch (err) {
      console.error(C.red(`skills: ${err.message}`));
      process.exitCode = 1;
    }
    return;
  }
  if (sub === "fixtures") {
    // The routing decision this feature makes is the one thing an owner cannot
    // see by reading a manifest: does *this* sentence select *that* skill? Nine
    // positive cases (one per task) and negative cases that must select
    // nothing, all through the same matcher a real turn uses. No model, no
    // tools, no network — a fixture that needed a model would not be a test.
    const { runFixtures } = await import("./skills/fixtures.js");
    const result = runFixtures({ skills: report.dir ? report.skills : [] });
    if (argv.includes("--json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const row of result.rows) {
        const mark = row.ok ? C.teal("ok  ") : C.red("FAIL");
        console.log(`  ${mark} ${row.label}${row.detail ? C.dim(` — ${row.detail}`) : ""}`);
      }
      console.log(`\n${result.failed ? C.red(`${result.failed} of ${result.total} failed`) : `${result.total} fixture(s) pass`}`);
      if (!report.dir) console.log(C.dim(`  registry ${report.reason} — routing was checked against the matcher only`));
    }
    if (result.failed) process.exitCode = 1;
    return;
  }
  if (sub === "tasks") {
    console.log(describeTasks());
    return;
  }
  if (sub === "example") {
    const id = name && !name.startsWith("--") ? name : "review-my-style";
    const doc = exampleManifest(id);
    validateInstructionManifest(doc); // the example is valid or this build is wrong
    if (argv.includes("--json") || !process.stdout.isTTY) {
      console.log(JSON.stringify(doc, null, 2));
    } else {
      console.log(JSON.stringify(doc, null, 2));
      console.error(C.dim(`\nwrite it to <QUASNOOZE_SKILLS_DIR>/${doc.id}.v${doc.version}.json, read it, then:\n  quasnooze skills enable ${doc.id}\ndigest ${manifestDigest(doc).slice(0, 12)}…`));
    }
    return;
  }
  console.error(`unknown skills subcommand "${sub}"\n\n${INSTRUCTION_USAGE}`);
  process.exitCode = 1;
}

/**
 * The skills CLI. Executes tools through the real registry on replay — the
 * one owner-facing surface where a compiled skill becomes a program again.
 * Local plugins and MCP servers are not loaded here: a skill replays the
 * built-in registry only, and only what current policy still allows.
 */
async function runSkillsCli(args) {
  const [sub, name, ...rest] = args;
  const has = (flag) => rest.includes(flag);
  const valueAfter = (flag) => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : null;
  };
  if (!sub || sub === "--help" || sub === "-h" || has("--help") || has("-h")) {
    console.log(SKILLS_USAGE);
    console.log(`\n${INSTRUCTION_USAGE}`);
    return;
  }
  // `create` and `install` are deliberately absent: there is no marketplace to
  // fetch from. `import` reads a local file the owner names and writes a
  // manifest that stays off until the owner reads it and enables it by digest.
  const INSTRUCTION_SUBCOMMANDS = new Set(["ls", "list", "show", "enable", "disable", "scan", "test", "import", "fixtures", "tasks", "example"]);
  // `show` exists in both worlds: an instruction id is lowercase-and-dashes and
  // so is a compiled skill name, so `show` means the compiled skill when a file
  // of that name exists and the instruction skill otherwise. The registry the
  // owner configured wins only when the compiled name is absent — no ambiguity
  // is resolved by guessing.
  if (INSTRUCTION_SUBCOMMANDS.has(sub)) {
    if (sub === "show") {
      const { skillPathExists } = await import("./skills/registry.js");
      if (skillPathExists(name)) { /* falls through to the compiled view below */ }
      else { await runInstructionSkillsCli(sub, name, rest); return; }
    } else {
      await runInstructionSkillsCli(sub, name, rest);
      return;
    }
  }
  const { loadSkill, saveSkill, listSkills, approveSkill, revokeSkill, deleteSkill } = await import("./skills/registry.js");
  const renderError = (err) => {
    console.error(`skills: ${err.message}`);
    process.exitCode = 1;
  };

  try {
    if (sub === "list") {
      const rows = listSkills();
      if (has("--json")) console.log(JSON.stringify(rows, null, 2));
      else if (!rows.length) console.log("no skills yet — compile one from a recorded turn (see --help)");
      else for (const row of rows) {
        const state = row.error ? C.gold(`error: ${row.error}`) : row.approved ? C.teal("approved") : row.stale ? C.gold("approval stale — content changed") : "not approved";
        console.log(`${C.bold(row.name.padEnd(24))} ${row.steps ?? "?"} steps  ${state}${row.description ? `  ${C.dim(row.description.slice(0, 60))}` : ""}`);
      }
      return;
    }
    if (sub === "show") {
      const loaded = loadSkill(name);
      console.log(JSON.stringify({ approval: loaded.approval, digest: loaded.digest, manifest: loaded.manifest }, null, 2));
      return;
    }
    if (sub === "compile") {
      const from = valueAfter("--from");
      if (!name || !from) {
        console.error("usage: quasnooze skills compile <name> --from <turn.json>");
        process.exitCode = 1;
        return;
      }
      const turn = JSON.parse(readFileSync(from, "utf8"));
      const { compileSkill } = await import("./skills/compiler.js");
      const skill = compileSkill({
        name,
        description: valueAfter("--description") ?? "",
        utterance: turn?.utterance ?? "",
        calls: turn?.calls ?? [],
      });
      const { digest } = saveSkill(skill);
      console.log(`${C.teal("compiled")} ${skill.name} — ${skill.steps.length} steps, digest ${digest.slice(0, 12)}…`);
      console.log(C.dim(`not approved yet: review with \`quasnooze skills show ${skill.name}\`, then \`quasnooze skills approve ${skill.name}\``));
      return;
    }
    if (sub === "approve") {
      const { digest } = approveSkill(name);
      console.log(`${C.teal("approved")} ${name} — content digest ${digest.slice(0, 12)}… (editing the skill invalidates this)`);
      return;
    }
    if (sub === "revoke") {
      const result = revokeSkill(name);
      console.log(result.revoked ? `approval revoked for ${name} (the file stays)` : `${name} had no approval`);
      return;
    }
    if (sub === "delete") {
      const result = deleteSkill(name);
      console.log(result.deleted ? `deleted ${name}` : `no such skill: ${name}`);
      return;
    }
    if (sub === "replay") {
      const loaded = loadSkill(name);
      const { replaySkill } = await import("./skills/replay.js");
      const { TOOL_MAP } = await import("./tools.js");
      const yes = has("--yes");
      const unattended = has("--unattended");
      // The drift gate is deliberately not --yes: choosing a substitute target
      // is an owner decision about the world, not a permission waiver. With no
      // terminal (or --unattended) drift stops the run.
      const askRepair = async (d) => {
        if (unattended || !process.stdin.isTTY) return { action: "stop" };
        console.log(C.gold(`  drift at step ${d.step} (${d.tool}): ${d.kind} — expected ${JSON.stringify(String(d.expected).slice(0, 80))}, found ${JSON.stringify(String(d.actual).slice(0, 80))}`));
        let prompt;
        if (d.repair === "satisfied") {
          prompt = "    the step's outcome already holds — s = accept it, anything else = stop: ";
        } else if (d.candidates?.length) {
          for (const [i, c] of d.candidates.entries()) console.log(`    ${i + 1}. ${c}`);
          prompt = "    pick a number, or anything else = stop: ";
        } else if (d.repair === "supply-argument") {
          prompt = `    supply ${d.argument}, or empty = stop: `;
        } else {
          return { action: "stop" };
        }
        const { createInterface } = await import("node:readline/promises");
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          const answer = (await rl.question(prompt)).trim();
          if (d.repair === "satisfied" && answer.toLowerCase() === "s") return { action: "satisfied" };
          if (d.candidates?.length && /^\d+$/.test(answer)) {
            const picked = d.candidates[Number(answer) - 1];
            if (picked !== undefined) return { action: "use", value: picked };
          }
          if (d.repair === "supply-argument" && answer) return { action: "use", value: answer };
          return { action: "stop" };
        } finally {
          rl.close();
        }
      };
      const report = await replaySkill(loaded, {
        execute: async (tool, toolArgs) => {
          const impl = TOOL_MAP.get(tool);
          if (!impl) return { ok: false, output: `no such tool: ${tool}` };
          return impl.run(toolArgs, {});
        },
        approve: () => yes,
        freshConsent: yes, // the owner typed this command: that is fresh consent
        unattended,
        repair: askRepair,
      });
      for (const step of report.steps) {
        const verdict = step.verification ? ` — ${step.verification.status}: ${step.verification.detail}` : step.notRun ? " — not run" : "";
        console.log(`  ${step.applied ? C.teal("✓") : step.ok ? C.gold("~") : "✗"} ${step.tool} ${C.dim(step.argsJson.slice(0, 100))}${C.dim(verdict.slice(0, 120))}`);
      }
      for (const d of report.drift ?? []) {
        const outcome = d.repaired
          ? `repaired: ${String(d.repaired.before).slice(0, 60)} → ${String(d.repaired.after).slice(0, 60)}`
          : (d.outcome ?? "not run");
        console.log(`  ${C.gold("drift")} step ${d.step} (${d.tool}): ${d.kind} — ${outcome}`);
      }
      const verifySummary = report.status === "completed"
        ? `, ${report.verified} verified${report.unverified ? `, ${report.unverified} unverified` : ""}`
        : "";
      const line = `${report.status}${report.reason ? ` — ${report.reason}` : ""} (${report.completed}/${report.total} steps${verifySummary}, ${report.ms} ms)`;
      console.log(report.status === "completed" && !report.unverified ? C.teal(line) : C.gold(line));
      if (report.status !== "completed") process.exitCode = 1;
      return;
    }
    console.error(`unknown skills subcommand "${sub}" — see --help`);
    process.exitCode = 1;
  } catch (err) {
    renderError(err);
  }
}

async function runToolsInventoryCli(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(TOOLS_USAGE);
    return;
  }
  let json = false;
  let strict = false;
  for (const arg of args) {
    if (arg === "--json") json = true;
    else if (arg === "--strict") strict = true;
    else {
      console.error(
        "Invalid tools inventory option; use --help. No plugins, commands or MCP servers were executed.",
      );
      process.exitCode = 1;
      return;
    }
  }
  try {
    const { buildToolInventory, renderToolInventory } = await import("./tool-inventory.js");
    const report = buildToolInventory();
    console.log(json ? JSON.stringify(report, null, 2) : renderToolInventory(report));
    if (strict && report.status !== "ok") process.exitCode = 1;
  } catch {
    console.error(
      "Tool inventory failed. Check local configuration and permissions; no plugins or commands were executed. See --help and docs/TOOL-INVENTORY.md.",
    );
    process.exitCode = 1;
  }
}

async function runProvidersCli(args) {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("quasnooze providers [--json]\nList every brain provider preset (local and cloud), which key it needs, and whether it is configured. Never prints a key. Select one with LLM_PROVIDER=<id>. See docs/PROVIDERS.md.");
    return;
  }
  const json = args.includes("--json");
  if (args.some((a) => a !== "--json")) { console.error("Invalid providers option; use --help."); process.exitCode = 1; return; }
  const { providerCatalogue, renderProviderCatalogue } = await import("./providers.js");
  const { config } = await import("./config.js");
  const rows = providerCatalogue(process.env, config.llm.preset);
  console.log(json ? JSON.stringify(rows, null, 2) : renderProviderCatalogue(rows));
}

const TRACKER_USAGE = `quasnooze tracker status [--json]
quasnooze tracker discover [<repo>] [--json]
quasnooze tracker setup <dir> [--repo <repo>] [--name <label>] [--json]
quasnooze tracker disable [<repo>]
Ticket tracking is off unless QUASNOOZE_TRACKER=on. Setup records one owner-approved
directory per repository in <state>/data/tracker-config.json; it never edits the
repository, its git remotes or its policy files. See docs/TRACKER.md.`;

/**
 * `quasnooze tracker …` — the owner-facing half of issue #133.
 *
 * Every command is offline and local. `setup` writes a configuration entry, not
 * a ticket, and running it from a terminal *is* the owner consent the registry
 * requires: the human typed the directory. The agent's tool path has no such
 * shortcut, which is the whole point of the separate code path.
 */
async function runTrackerCli(args) {
  if (!args.length || args.includes("--help") || args.includes("-h")) {
    console.log(TRACKER_USAGE);
    return;
  }
  const [action, ...rest] = args;
  const json = rest.includes("--json");
  const positional = rest.filter((a) => !a.startsWith("--") && !["--repo", "--name"].includes(a) &&
    rest[rest.indexOf(a) - 1] !== "--repo" && rest[rest.indexOf(a) - 1] !== "--name");
  const flag = (name) => {
    const at = rest.indexOf(name);
    return at >= 0 && rest[at + 1] && !rest[at + 1].startsWith("--") ? rest[at + 1] : null;
  };
  const setup = await import("./tracker/setup.js");
  const registry = setup.createTrackerRegistry();

  if (action === "status") {
    const enabled = registry.isEnabled();
    const rows = registry.listConfigured();
    if (json) { console.log(JSON.stringify({ enabled, config: registry.path, repositories: rows }, null, 2)); return; }
    console.log(`Ticket tracking: ${enabled ? "on" : "off (" + "set QUASNOOZE_TRACKER=on to enable)"}`);
    console.log(`Configuration: ${registry.path}`);
    if (!rows.length) { console.log("No repository has a tracker configured. Run: quasnooze tracker setup <dir>"); return; }
    for (const row of rows) console.log(`  ${row.repository}\n    → ${row.rootDir}${row.name ? `  (${row.name})` : ""}`);
    return;
  }

  if (action === "discover") {
    const repo = positional[0] || ".";
    const found = setup.discoverRepository(repo);
    if (json) { console.log(JSON.stringify(found, null, 2)); return; }
    console.log(`Repository: ${found.repository}`);
    if (!found.candidates.length) { console.log(`No candidate directory found (${found.reason}).`); return; }
    for (const c of found.candidates) console.log(`  ${c.label}  — ${c.tickets} Markdown file(s)  ${c.path}`);
    console.log("\nNothing was created or changed. Re-run setup with the directory you want.");
    return;
  }

  if (action === "setup") {
    const dir = positional[0];
    if (!dir) { console.error("usage: quasnooze tracker setup <dir> [--repo <repo>] [--name <label>]"); process.exitCode = 1; return; }
    if (!registry.isEnabled()) {
      console.error("Ticket tracking is off. Nothing was written. Set QUASNOOZE_TRACKER=on and run this again.");
      process.exitCode = 1; return;
    }
    const repoDir = flag("--repo") || ".";
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try {
      answer = await rl.question(`Record "${dir}" as the ticket tracker for ${setup.canonicalRepoPath(repoDir)}? [y/N] `);
    } finally {
      rl.close();
    }
    if (!/^y(es)?$/i.test(answer.trim())) {
      console.log("Nothing was written.");
      return;
    }
    const result = registry.configure({ repoDir, rootDir: dir, name: flag("--name") });
    if (json) { console.log(JSON.stringify(result, null, 2)); return; }
    console.log(`Tracker ${result.reconfigured ? "updated" : "configured"} for ${result.repository}\n  → ${result.entry.rootDir}`);
    return;
  }

  if (action === "disable") {
    const result = registry.disable({ repoDir: positional[0] || "." });
    console.log(result.changed ? `Tracker disabled for ${result.repository}. No tickets were touched.`
      : `No tracker was configured for ${result.repository}.`);
    return;
  }

  throw new Error("Invalid tracker command. Use: quasnooze tracker --help");
}

const SCOUT_USAGE = `quasnooze scout add --when "every 30m" --address web:main --source https://example.com/feed --allow-remote
quasnooze scout list
quasnooze scout delete <id>
Owner-only configuration. Remote GETs and the selected delivery channel create network egress; sources are untrusted. See docs/SCOUT.md.`;
async function runScoutCli(args) {
  if (!args.length || args.includes('--help') || args.includes('-h')) { console.log(SCOUT_USAGE); return; }
  const { ensureData } = await import('./store.js');
  const { addSchedule, listSchedules, deleteSchedule } = await import('./schedules.js');
  ensureData();
  const [action, ...rest] = args;
  if (action === 'list' && !rest.length) {
    const rows = listSchedules().filter(s => s.kind === 'scout');
    console.log(JSON.stringify(rows, null, 2)); return;
  }
  if (action === 'delete' && rest.length === 1) {
    if (!listSchedules().some(s => s.kind === 'scout' && s.id === rest[0])) throw new Error('Scout not found.');
    deleteSchedule(rest[0]); console.log('Scout deleted.'); return;
  }
  if (action !== 'add') throw new Error('Invalid scout command. Use scout --help.');
  const opts = { sources: [], remote: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--allow-remote' && !opts.remote) { opts.remote = true; continue; }
    if (!['--source', '--when', '--address'].includes(arg) || !rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('Invalid scout option. Use scout --help.');
    const value = rest[++i];
    if (arg === '--source') opts.sources.push(value);
    else if (opts[arg.slice(2)] !== undefined) throw new Error('Duplicate scout option.');
    else opts[arg.slice(2)] = value;
  }
  if (!opts.remote) throw new Error('No scout created: explicitly pass --allow-remote to permit HTTPS source requests.');
  const result = addSchedule({ task: 'Owner-configured source briefing', when: opts.when, address: opts.address, scout: { enabled: true, remoteFetch: true, sources: opts.sources } });
  if (!result.ok) throw new Error(result.output);
  console.log(JSON.stringify(result.schedule, null, 2));
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === "config-scan") {
    if (!rest.length || rest.includes("--help")) {
      console.log("quasnooze config-scan <workspace-file> [workspace-file ...]\nRead-only local heuristic scan. See docs/CONFIG-SCAN.md.");
      if (!rest.length) process.exitCode = 1;
      return;
    }
    const { scanConfigFiles } = await import("./security/config-scan.js");
    const report = await scanConfigFiles(rest);
    console.log(JSON.stringify(report, null, 2));
    if (!report.complete || report.findings.length) process.exitCode = 1;
    return;
  }
  if (mode === "scout") { await runScoutCli(rest); return; }
  if (mode === "tracker") { await runTrackerCli(rest); return; }
  if (mode === "providers") { await runProvidersCli(rest); return; }
  if (mode === "skills") { await runSkillsCli(rest); return; }
  if (mode === "tools" || mode === "tool-inventory") {
    await runToolsInventoryCli(rest);
    return;
  }

  const [{ formatActionPreview }, { loadLocalTools }, { runAgent, answerApproval, answerApprovalByChannel, pendingApprovals }] =
    await Promise.all([
      import("./action-preview.js"),
      import("./tools.js"),
      import("./agent.js"),
    ]);

  function render(event) {
    if (event.type === "status") process.stdout.write(C.dim(`  ${event.message}…\r`));
    else if (event.type === "macro") {
      const skipped = event.inferenceSkipped ? " (model inference skipped)" : "";
      const reason = event.reason ? " — " + event.reason : "";
      const summary = "  ⌁ macro " + event.name + ": " + event.status + skipped + reason;
      process.stdout.write(C.dim(summary) + "\n");
    } else if (event.type === "plan") {
      // Shown above the work, as a plan, in one line per step: a terminal has
      // no bubble to put it in, so the label has to do that job.
      process.stdout.write(`${C.dim(`  ⌁ plan (${event.steps.length} steps, not an approval)` )}\n`);
      for (const step of event.steps) process.stdout.write(C.dim(`    ${step.n}. ${step.label.slice(0, 110)}\n`));
    } else if (event.type === "coding_preview") {
      process.stdout.write(`  coding worktree review: ${JSON.stringify(event.offer, null, 2)}\n`);
    } else if (event.type === "config_scan") {
      process.stdout.write(`  config preflight: ${JSON.stringify(event.report)}\n`);
    } else if (event.type === "tool_repair") process.stdout.write(C.dim(`  ↻ repairing arguments for ${event.name} (one attempt)\n`));
    else if (event.type === "tool") process.stdout.write(`${C.gold("  🔧")} ${C.dim(`${event.name}: ${event.label}`)}\n`);
    else if (event.type === "tool_done") {
      const icon = event.ok ? C.teal("  ✓") : "\x1b[31m  ✕\x1b[0m";
      process.stdout.write(`${icon} ${C.dim(String(event.preview).split("\n")[0].slice(0, 100))}\n`);
    } else if (event.type === "approval") {
      process.stdout.write(`\n  ${C.gold("✦ permission:")} ${event.description}${event.preview ? "\n" + formatActionPreview(event.preview) : ""}\n  ${C.dim("allow? [y/N] ")}`);
      // The agent is waiting for this answer, so the outer chat loop cannot
      // read it. Resolve this specific approval directly while the turn waits.
      void rl.question("").then((answer) => answerApproval(event.id, /^(y|yes)$/i.test(answer.trim())), () => answerApproval(event.id, false));
    }
  }

  async function turn(text, sessionId) {
    // A y/n answer resolves a pending prompt instead of starting a new turn.
    if (pendingApprovals("cli").length && /^(y|yes|n|no)$/i.test(text.trim())) {
      answerApprovalByChannel("cli", /^y/i.test(text.trim()));
      return;
    }
    process.stdout.write("\n");
    const result = await runAgent({
      sessionId,
      text,
      channel: "cli",
      onEvent: render,
    });
    process.stdout.write(`\n${C.coral("✦")} ${result.text}\n\n`);
  }

  // local modules loaded before terminal turns (never in `tools` inventory mode above)
  await loadLocalTools();
  const [{ config }, { startMacros }, { macroTool, TOOL_MAP, registerTool }] = await Promise.all([
    import("./config.js"),
    import("./macros.js"),
    import("./tools.js"),
  ]);
  if (config.macrosPath) {
    const macros = await startMacros({
      registerTool,
      tool: macroTool,
      path: config.macrosPath,
      workspaceRoots: config.workspaceRoots,
      tools: TOOL_MAP,
    });
    if (macros.registered.length) process.stdout.write(`${C.dim(`macros: ${macros.registered.join(", ")}`)}\n`);
    if (macros.skipped.length) process.stdout.write(`${C.gold(`macros: ${macros.skipped.length} entry/entries skipped`)}\n`);
  }
  const rl = createInterface({ input: stdin, output: stdout });

  if (mode === "ask") {
    const question = rest.join(" ").trim();
    if (!question) {
      console.error('usage: node src/cli.js ask "your question"');
      process.exit(1);
    }
    await turn(question, `cli-${new Date().toISOString().slice(0, 10)}`);
    rl.close();
    return;
  }

  const sessionId = `cli-${new Date().toISOString().slice(0, 10)}`;
  console.log(`
${C.coral("✦ Quasnooze")} ${C.dim("— terminal mode. /help for commands, /exit to leave.")}
`);
  while (true) {
    const text = (await rl.question(C.coral("you › "))).trim();
    if (!text) continue;
    if (["/exit", "/quit", "exit", "quit"].includes(text)) break;
    if (text === "/help") {
      console.log(`
  /exit   leave
  /help   this
  /persona list/save/use/show/delete local style presets
  /status show what is waiting for approval
  /tools  read-only capability and trust inventory
  anything else is sent to Quasnooze.
`);
      continue;
    }
    if (text === "/status") {
      console.log(`  pending approvals: ${pendingApprovals("cli").length}`);
      continue;
    }
    if (text === "/tools") {
      const { buildToolInventory, renderToolInventory } = await import("./tool-inventory.js");
      console.log(`\n${renderToolInventory(buildToolInventory())}\n`);
      continue;
    }
    await turn(text, sessionId);
  }
  rl.close();
}

main().catch((err) => {
  console.error(`\x1b[31m${err.message}\x1b[0m`);
  process.exit(1);
});
