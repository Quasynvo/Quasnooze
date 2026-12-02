/**
 * src/skills/fixtures.js — the routing decision, turned into something you can run.
 *
 * A skill manifest says *when* it applies (a task, phrases, exclusions). That
 * is the one part of the feature an owner cannot check by reading the file,
 * because the matcher has opinions: "code" plus a verb is not a task, a long
 * paste is evidence rather than a request, a bare slash command belongs to the
 * machine. `quasnooze skills fixtures` runs those opinions as assertions, with
 * no model, no tools and no network, so a change to the matcher or to an
 * owner's triggers fails here instead of quietly attaching notes to the wrong
 * turn.
 *
 * There are two kinds of fixture, and the distinction matters:
 *
 *   - **Task fixtures** assert what `classifyTask` decides for a sentence. They
 *     hold for every build and every registry.
 *   - **Registry fixtures** assert that *an enabled skill* is or is not selected
 *     for a sentence. They run only when a registry is configured, against
 *     whatever the owner enabled — the positive case uses the skill's own task,
 *     so a freshly written manifest is exercised without the owner writing a
 *     test.
 *
 * A fixture never asserts that a reply is *good*. A model would have to answer
 * that question, and then the test would depend on the thing it is meant to
 * check.
 */
import { classifyTask } from "./task-match.js";
import { selectSkills } from "./select.js";

/**
 * Sentences whose task is known, and sentences that must classify as nothing.
 *
 * `expect: null` is the interesting half: each negative case names a failure the
 * matcher is meant to resist (a greeting, a plain request for code, a negation,
 * a pasted log, a slash command). Both halves are written as whole sentences
 * because a matcher that only passes for keywords is not being tested.
 */
export const TASK_FIXTURES = Object.freeze([
  { label: "review this diff", text: "review this diff for defects", expect: "review" },
  { label: "debug from evidence", text: "why is this failing test crashing on boot?", expect: "debug" },
  { label: "write tests", text: "write tests for the parser", expect: "write-tests" },
  { label: "refactor", text: "refactor this function so it is readable", expect: "refactor" },
  { label: "explain code", text: "walk me through this code", expect: "explain-code" },
  { label: "migrate", text: "migrate this module to ESM", expect: "migrate" },
  { label: "write docs", text: "update the readme with the new flag", expect: "write-docs" },
  { label: "ship a PR", text: "open a PR for this branch", expect: "ship-pr" },
  { label: "security review", text: "do a security review of the upload path", expect: "security-review" },
  // ── negatives: every one of these must select nothing ──
  { label: "greeting", text: "good morning, how are you?", expect: null },
  { label: "code without a task", text: "send me the code for that", expect: null },
  // The negation flips the *first* task ("review") while a second, un-negated
  // request in the same sentence still names real work. The fixture asserts the
  // matcher takes the second rather than attaching review notes to a turn that
  // said not to review.
  { label: "negated task, second request", text: "don't review this — walk me through this code", expect: "explain-code" },
  { label: "negated only", text: "no need to review or test this", expect: null },
  { label: "pasted log", text: `${"ERROR at line 12: connection reset\n".repeat(60)} what is this`, expect: null },
  { label: "slash command", text: "/skill review", expect: null },
  { label: "empty", text: "   ", expect: null },
]);

/**
 * Run the task fixtures, then — when a registry is present — the registry
 * fixtures.
 *
 * @param {{skills?: Array<object>, taskFixtures?: Array<object>}} [options]
 *   `skills` are the *enabled* skills from the loader, in the shape
 *   `selectSkills` takes. Passing none runs the task half only, which is what a
 *   machine with no registry can still verify.
 * @returns {{total: number, passed: number, failed: number, rows: Array<object>}}
 */
export function runFixtures({ skills = [], taskFixtures = TASK_FIXTURES } = {}) {
  const rows = [];
  for (const fixture of taskFixtures) {
    const { task, reason } = classifyTask(fixture.text);
    rows.push({
      kind: "task",
      label: fixture.label,
      ok: task === fixture.expect,
      expected: fixture.expect,
      actual: task,
      detail: task === fixture.expect ? reason : `expected ${fixture.expect ?? "nothing"}, got ${task ?? `nothing (${reason})`}`,
    });
  }

  if (Array.isArray(skills) && skills.length) {
    // One positive per enabled skill, not per task: two skills for the same
    // task is legal, and the interesting question is whether *this* file is the
    // one that gets selected. Claiming one row per task would let a second,
    // shadowed skill pass without ever being selected.
    for (const skill of skills) {
      const task = skill?.manifest?.when?.task;
      if (!task) continue;
      const sentence = positivesFor(task);
      const selection = selectSkills(sentence, skills);
      const ok = selection.skills.some((row) => row.manifest.id === skill.manifest.id);
      rows.push({
        kind: "registry",
        label: `${task} → ${skill.manifest.id} (selected)`,
        ok,
        expected: skill.manifest.id,
        actual: selection.skills.map((row) => row.manifest.id),
        detail: ok ? `by ${selection.reason}` : `not selected: ${selection.reason}`,
      });
    }
    // And the mirror: a greeting must select none of them, whatever is enabled.
    const chat = selectSkills("good morning, how are you?", skills);
    rows.push({
      kind: "registry",
      label: "a greeting selects nothing",
      ok: chat.skills.length === 0,
      expected: [],
      actual: chat.skills.map((row) => row.manifest.id),
      detail: chat.skills.length ? `selected ${chat.skills.map((row) => row.manifest.id).join(", ")}` : chat.reason,
    });
  }

  const failed = rows.filter((row) => !row.ok).length;
  return { total: rows.length, passed: rows.length - failed, failed, rows };
}

/** A plain sentence for each task, used as the registry fixture's input. */
function positivesFor(task) {
  const fixture = TASK_FIXTURES.find((row) => row.expect === task);
  return fixture ? fixture.text : "";
}
