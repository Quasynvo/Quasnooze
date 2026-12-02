/**
 * src/skills/task-match.js — which coding task, if any, is this turn?
 *
 * The matcher is deliberately boring and deterministic: a closed vocabulary of
 * tasks, word-boundary regexes with stems, and an explicit asymmetry. A false
 * *positive* puts review notes into a turn that did not ask for them (noise,
 * and a chance to be prompt-injected by an unrelated message); a false
 * *negative* costs one ordinary turn. Noise is worse than a miss, so the
 * matcher abstains unless a phrase actually names the work.
 *
 * There is a second, harder rule: a turn that merely has a coding *verb* in it
 * ("send me the code", "read this file") is not a coding task. Only task-level
 * signals count, and they must not be negated ("don't review", "no tests").
 * `classifyTask` returns `{ task: null }` in that case, and null means no
 * instruction skill is loaded for the turn.
 *
 * No model, no network, no filesystem: this is a pure function of the text.
 */

/** The closed task vocabulary. `when.task` in a manifest must name one of these. */
export const TASKS = Object.freeze({
  review: "reviewing a change for defects and risk",
  debug: "diagnosing a failure from evidence",
  "write-tests": "writing or extending tests",
  refactor: "restructuring code without changing behaviour",
  "explain-code": "explaining how existing code works",
  migrate: "moving code or data to a new shape or platform",
  "write-docs": "writing or correcting documentation",
  "ship-pr": "preparing a change to be committed, pushed or opened as a PR",
  "security-review": "reviewing for security defects",
});

export const TASK_IDS = Object.freeze(Object.keys(TASKS));

/**
 * Signal phrases per task. Each entry is a regex source; stems are written out
 * (`review(?:s|ed|ing)?`) rather than truncated, so "reviews" and "reviewing"
 * match but "preview" does not.
 */
const SIGNALS = Object.freeze({
  review: [
    "review(?:s|ed|ing)?",
    "code[- ]review",
    "critique",
    "audit(?:s|ed|ing)? (?:this|my|the) (?:code|change|diff|pr|patch)",
    "look over (?:this|my|the) (?:code|change|diff|pr|patch)",
  ],
  debug: [
    "debug(?:s|ged|ging)?",
    "diagnos(?:e|es|ed|ing)",
    "troubleshoot(?:s|ed|ing)?",
    "why (?:is|does|did|do) (?:this|it|my|the)",
    "stack ?trace",
    "root cause",
    "failing test",
    "test fails?",
    "it (?:is )?broken",
    "crash(?:es|ed|ing)?",
    "traceback",
  ],
  "write-tests": [
    "write (?:some )?tests?",
    "add (?:some |unit |integration )?tests?",
    "unit tests?",
    "test coverage",
    "increase coverage",
    "property[- ]based test",
    "test suite",
    "write (?:a |the )?specs?",
  ],
  refactor: [
    "refactor(?:s|ed|ing)?",
    "clean ?up (?:this|the|my) (?:code|function|module)",
    "restructure",
    "extract (?:a |the )?(?:function|method|module|component)",
    "rename (?:this|the) (?:variable|function|method|class)",
    "reduce duplication",
    "simplify (?:this|the) (?:code|function|module)",
  ],
  "explain-code": [
    "explain (?:this|the) (?:code|function|module|class|file)",
    "how does (?:this|the|my) (?:code|function|module|app) work",
    "what does (?:this|the) (?:code|function|module) do",
    "walk me through (?:this|the) (?:code|function|file)",
    "read (?:this|the) code",
  ],
  migrate: [
    "migrat(?:e|es|ed|ing)",
    "port (?:this|it|the (?:code|module|app)) to",
    "upgrade (?:this|it|the (?:code|module|app))",
    "upgrade (?:to|from) (?:node|react|python|typescript|esm)",
    "convert (?:this|the) .{0,40} to (?:esm|commonjs|typescript)",
    "move (?:this|the) .{0,30} to a new",
  ],
  "write-docs": [
    "write (?:some |the )?docs",
    "document(?:s|ed|ing)? (?:this|the|that)",
    "update (?:the )?(?:readme|docs?|changelog)",
    "add (?:a )?(?:docstring|jsdoc|comment block)",
    "api docs",
  ],
  "ship-pr": [
    "open (?:a )?pr",
    "pull request",
    "commit (?:this|these|the|my)",
    "push (?:this|it|the changes|my branch)",
    "prepare (?:a )?commit",
    "changelog entry",
    "write the commit message",
  ],
  "security-review": [
    "security review",
    "security audit",
    "vulnerab(?:le|ility|ilities)",
    "injection",
    "threat model",
    "is (?:this|it) secure",
    "look for (?:security|exploitable) issues",
  ],
});

const compiled = new Map(
  Object.entries(SIGNALS).map(([task, sources]) => [
    task,
    sources.map((source) => new RegExp(`\\b(?:${source})\\b`, "i")),
  ]),
);

/** Negations that flip a signal into "not asked for". Bounded look-behind window. */
const NEGATION_RE = /\b(?:don'?t|dont|do not|never|stop|skip|forget|without|no need to|no need|not)\b/i;

/** Where a negation stops governing: a clause boundary. */
const CLAUSE_BREAK = /[,;:.!?\u2014\u2013\n]/;

/** "code" + a verb is not a task. This is the trap the matcher exists to avoid. */
const CODE_NOUN_RE = /\b(?:the|this|some) (?:code|script|file|snippet)\b/i;

const wordCount = (text) => String(text ?? "").trim().split(/\s+/).filter(Boolean).length;

function negated(text, index) {
  // Look behind the match, but only inside its own clause. A negation governs
  // what it is attached to: "don't review this, explain it instead" negates the
  // review and requests the explanation, while "never mind the review, explain
  // this function" must not have its second half cancelled by a "never" that
  // belongs to the first. Punctuation — comma, semicolon, dash, newline — is the
  // cheapest honest boundary; "but"/"then" were tried and rejected because they
  // appear inside the clauses they would split ("no need to review, but do
  // explain it" contains "but" in the part that matters).
  const before = text.slice(Math.max(0, index - 80), index);
  let cut = -1;
  for (let i = before.length - 1; i >= 0; i--) {
    if (CLAUSE_BREAK.test(before[i])) {
      cut = i;
      break;
    }
  }
  const clause = cut >= 0 ? before.slice(cut + 1) : before;
  return NEGATION_RE.test(clause);
}

/**
 * Classify one utterance.
 *
 * @param {string} text the user's message, without attachments
 * @returns {{task: string|null, reason: string, matches: Array<{task: string, signal: string}>}}
 */
export function classifyTask(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { task: null, reason: "empty", matches: [] };
  // A slash command is the owner addressing the machine, not describing work.
  if (raw.startsWith("/")) return { task: null, reason: "command", matches: [] };
  // Very long messages are usually pasted logs. A log is evidence for a task,
  // not a request for one; classifying it would attach notes to a paste.
  if (raw.length > 2000 || wordCount(raw) > 300) return { task: null, reason: "too-long", matches: [] };

  const matches = [];
  for (const [task, patterns] of compiled) {
    for (const pattern of patterns) {
      const hit = pattern.exec(raw);
      if (!hit) continue;
      if (negated(raw, hit.index)) continue;
      matches.push({ task, signal: hit[0].toLowerCase() });
      break;
    }
  }
  if (!matches.length) {
    // A bare request to look at code without naming the task stays unclassified.
    return { task: null, reason: CODE_NOUN_RE.test(raw) ? "code-without-task" : "no-signal", matches: [] };
  }
  // Two tasks at once ("review and then write tests") is real, but loading two
  // documents doubles the prompt for one turn. Order matters: the first phrase
  // in the message names the work being asked for now.
  const ordered = matches
    .map((m) => ({ ...m, at: raw.toLowerCase().indexOf(m.signal) }))
    .sort((a, b) => a.at - b.at);
  const task = ordered[0].task;
  return {
    task,
    reason: ordered.length > 1 ? `first of: ${ordered.map((m) => m.task).join(", ")}` : `signal "${ordered[0].signal}"`,
    matches: ordered.map(({ task: t, signal }) => ({ task: t, signal })),
  };
}

/** True when `task` is in the closed vocabulary. */
export function isKnownTask(task) {
  return typeof task === "string" && Object.hasOwn(TASKS, task);
}

/** A human line for the CLI and the empty state: "review — reviewing a change…". */
export function describeTasks() {
  return TASK_IDS.map((id) => `  ${id.padEnd(16)} ${TASKS[id]}`).join("\n");
}
