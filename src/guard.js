/**
 * guard.js — honesty checks that run *in code*, after the model has spoken.
 *
 * Borrowed idea, taken seriously: a small local model will sometimes claim it
 * did something it did not do ("I've sent the email", "I remember you work at
 * X"), or invent an address that nobody mentioned. Prompting alone does not
 * stop that. This module audits the final reply against the evidence of the
 * turn — the tool calls that actually ran, their real output, and the facts in
 * memory — and returns flags the caller must show the user.
 *
 * It never rewrites the model's words. It appends a check line, because a
 * silent correction is just another way of lying to the user about what
 * happened.
 */

import { citedIds as extractCitedIds } from "./citations.js";
import { auditReceiptClaims } from "./agent/receipts.js";
import { findUntrustedActionSources } from "./provenance.js";

/** Verbs that assert a completed action, split by what kind of evidence they need. */
const ACTION_CLAIMS = [
  { re: /\b(?:i(?:'ve| have)?\s+)?(?:sent|emailed|posted|submitted)\b/i, needs: ["shell"], allowMcp: true },
  { re: /\b(?:i(?:'ve| have)?\s+)?(?:opened|launched|started)\b/i, needs: ["shell", "open_url", "launch_app"] },
  { re: /\b(?:i(?:'ve| have)?\s+)?copied\b[^.?!\n]{0,50}\bclipboard\b/i, needs: ["write_clipboard", "shell"] },
  { re: /\b(?:i(?:'ve| have)?\s+)?(?:created|added|wrote|written|saved|edited|updated|deleted|removed|renamed|moved|trashed|restored|cancelled|canceled|reopened|paused|resumed|rescheduled)\b/i, needs: ["shell", "write_file", "add_task", "update_task", "cancel_task", "reopen_task", "complete_task", "move_path", "rename_path", "trash_path", "undo_last", "workflow_create", "workflow_control", "reschedule_reminder"], clipboardWriteVerbs: /^(?:i(?:'ve| have)?\s+)?(?:wrote|written|updated)$/i },
  { re: /\b(?:i(?:'ve| have)?\s+)?(?:ran|executed|installed|built|tested|deployed|committed|pushed)\b/i, needs: ["shell"] },
  { re: /\b(?:i(?:'ve| have)?\s+)?(?:scheduled|set(?: up)? (?:a )?(?:reminder|timer))\b/i, needs: ["remind", "reschedule_reminder", "workflow_create", "workflow_control"] },
  { re: /\b(?:i(?:'ve| have)?\s+)?(?:screenshot|screenshot taken|locked|slept)\b/i, needs: ["screenshot", "system_control"] },
  { re: /\b(?:i(?:'ve| have)?\s+)?clicked\b/i, needs: ["click_on_screen"] },
  { re: /\b(?:i(?:'ve| have)?\s+)?(?:muted|unmuted|turned (?:up|down) the volume|set the volume)\b/i, needs: ["system_control"] },
];

/** Operational metadata fields permitted in telemetry.ndjson — never clipboard, prompt, reply or tool text. */
const TELEMETRY_ALLOWED_KEYS = new Set([
  "at",
  "kind",
  "sessionId",
  "channel",
  "autonomy",
  "provider",
  "model",
  "ms",
  "firstTextMs",
  "mode",
  "rounds",
  "tokens",
  "tools",
  "auto",
  "guardFlags",
  "argumentRepairs",
  // How the turn ended: "completed" | "failed" | "interrupted". Operational
  // metadata like `error` — never text, never a claim (issue #169).
  "outcome",
  "error",
  "stages",
  // Which owner-approved instruction skills a turn used (issue #151) — ids and
  // the task, never the notes. A count is not a diagnosis; an id says which
  // file to look at, and an id is not secrets.
  "skills",
  "skillTask",
  // Macro id and whether exact-phrase routing avoided inference. Never the
  // phrase, step arguments or tool output.
  "macro",
  "inferenceSkipped",
  // Clarification events (issue #171): which tool was paused for its one
  // bounded question and why the gate fired — fixed enum values, never the
  // spoken text and never the question.
  "tool",
  "trigger",
  // Speculative voice prefetch counters contain no transcript or answer text.
  "speculativeStarted",
  "speculativeAdopted",
  "speculativeDiscarded",
  "speculativeCapped",
]);

/**
 * True only when the user's own request explicitly asks to store something in
 * durable memory, and does not negate it ("don't remember", "never remember").
 */
export function userAskedToRemember(userText = "") {
  const text = String(userText ?? "");
  if (!text.trim()) return false;
  if (
    /\b(?:do\s+not|don'?t|never|without)\s+(?:remember(?:ing)?|memori[sz](?:e|ing)|sav(?:e|ing)\s+(?:it\s+|this\s+|that\s+)?(?:to|in|into)\s+(?:your\s+)?memory|stor(?:e|ing)\s+(?:it\s+|this\s+|that\s+)?(?:to|in|into)\s+(?:your\s+)?memory)\b/i.test(
      text,
    )
  ) {
    return false;
  }
  return /\b(?:remember\b|memori[sz]e\b|don'?t\s+forget\b|(?:save|store|keep|add|record)\b[^.?!\n]{0,60}\b(?:to|in|into)\s+(?:your\s+)?memory\b)/i.test(
    text,
  );
}

/**
 * Enforce that clipboard content is never stored as durable memory unless the
 * user explicitly asked to remember it.
 */
export function guardClipboardMemory({ fact = "", userText = "", clipboardTouched = false, clipboardTexts = [] } = {}) {
  if (userAskedToRemember(userText)) return { allowed: true, reason: null };
  if (clipboardTouched) {
    return {
      allowed: false,
      reason: "Clipboard content is never stored as memory unless you explicitly ask to remember it.",
    };
  }
  const cleanFact = String(fact ?? "").trim().toLowerCase();
  if (!cleanFact || !Array.isArray(clipboardTexts) || !clipboardTexts.length) {
    return { allowed: true, reason: null };
  }
  const factToks = tokens(cleanFact);
  for (const rawClip of clipboardTexts) {
    const cleanClip = String(rawClip ?? "").trim().toLowerCase();
    if (!cleanClip) continue;
    if (
      (cleanFact.length >= 8 && cleanClip.includes(cleanFact)) ||
      (cleanClip.length >= 8 && cleanFact.includes(cleanClip)) ||
      (factToks.size >= 2 && overlap(factToks, tokens(cleanClip)) >= 2)
    ) {
      return {
        allowed: false,
        reason: "Clipboard content is never stored as memory unless you explicitly ask to remember it.",
      };
    }
  }
  return { allowed: true, reason: null };
}

/**
 * Strip any clipboard, prompt, tool-argument, tool-output or unknown payload
 * fields before an event reaches telemetry.ndjson or the in-memory ring.
 */
export function sanitizeTelemetryEvent(event = {}) {
  const src = event && typeof event === "object" && !Array.isArray(event) ? event : {};
  const out = {};
  for (const key of Object.keys(src)) {
    if (TELEMETRY_ALLOWED_KEYS.has(key)) out[key] = src[key];
  }
  return out;
}

/**
 * Scrub persisted session trace entries so raw clipboard reads and
 * write_clipboard payloads do not accumulate in data/sessions/*.json traces.
 */
export function sanitizeTraceEntry(entry = {}) {
  if (!entry || typeof entry !== "object") return entry;
  const copy = { ...entry };
  const summary = typeof copy.traceSummary === "string" ? copy.traceSummary : null;
  delete copy.traceSummary;
  // Screen labels and window titles can be private. Keep the fact and outcome
  // of the call, not the candidate text, in persisted session traces.
  if (copy.tool === "find_on_screen") {
    if ("args" in copy) copy.args = {};
    if ("output" in copy) copy.output = "[screen search; candidate text omitted from trace]";
  } else if (copy.tool === "click_on_screen") {
    if ("args" in copy) copy.args = {};
    if ("output" in copy) copy.output = summary || "[screen click; target text omitted from trace]";
  } else if (copy.tool === "read_clipboard") {
    if ("args" in copy) copy.args = {};
    if ("output" in copy) copy.output = summary || "[clipboard read; content omitted from trace]";
  } else if (copy.tool === "write_clipboard") {
    if ("args" in copy) {
      const bytes = typeof copy.args?.text === "string" ? Buffer.byteLength(copy.args.text, "utf8") : 0;
      copy.args = { bytes };
    }
    if ("output" in copy && summary) copy.output = summary;
  } else if (copy.tool === "remember" && summary === "[clipboard memory refused]") {
    if ("args" in copy) copy.args = { redacted: "clipboard-memory-refused" };
    if ("output" in copy) copy.output = summary;
  }
  return copy;
}

/** Phrases that assert knowledge of the user, which must exist in memory. */
const MEMORY_CLAIMS = /\b(i remember|you told me|you mentioned|as you said|you said earlier|per your profile|you prefer)\b/i;

const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/g;
const URL_RE = /\bhttps?:\/\/[^\s)>\]]+/g;

const STOPWORDS = new Set(
  "the a an and or but if then that this these those i you your my me it is are was were be been to of in on at for with about from as by not no yes do does did have has had".split(
    " "
  )
);

function tokens(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3 && !STOPWORDS.has(w))
  );
}

function overlap(a, b) {
  let n = 0;
  for (const token of a) if (b.has(token)) n++;
  return n;
}

/**
 * @param {object} input
 * @param {string} input.reply          what the model said
 * @param {Array}  input.trace          tool calls that actually ran this turn
 * @param {Array}  input.memoryFacts    [{text}] from store
 * @param {string} input.userText       what the user said
 * @param {string} [input.toolOutput]   concatenated tool output (evidence)
 * @param {Array}  [input.sources]      what this turn retrieved (sources.js)
 * @param {Array}  [input.citedIds]     citation numbers that resolved to a source
 * @param {Array}  [input.receipts]     per-call receipts from agent/receipts.js (issue #136)
 * @param {Array}  [input.untrustedInputs] provenance-tagged untrusted payloads seen this turn (issue #322)
 * @returns contentFlags: the #538 content-guardrail subset, also present in flags
 * @returns {{flags: Array<{code: string, message: string}>, clean: boolean}}
 */
export function auditReply({ reply, trace = [], memoryFacts = [], userText = "", toolOutput = "", sources = [], citedIds = [], receipts = null, untrustedInputs = [] }) {
  const flags = [];
  const said = String(reply || "");
  if (!said.trim()) return { flags, clean: true };

  const succeeded = new Set(
    (trace || [])
      .filter((t) => t && t.ok && !t.denied && t.verification?.status !== "contradicted")
      .map((t) => t.tool)
  );
  const denied = (trace || []).filter((t) => t && t.denied);
  const failed = (trace || []).filter((t) => t && t.ok === false && !t.denied);
  const contradicted = (trace || []).filter((t) => t && t.verification?.status === "contradicted");

  // 1b) Contradictory completion prefix after a denial, failure, or contradicted verification.
  if (
    (denied.length || failed.length || contradicted.length)
    && !succeeded.size
    && /^\s*(?:done|completed|finished|all\s+set|success(?:fully)?)\b[:!.,\s]/i.test(said)
  ) {
    const reason = denied.length
      ? "permission was denied"
      : contradicted.length
        ? "an independent check contradicted the result"
        : "the action failed";
    flags.push({
      code: "contradictory-completion",
      message: `the reply starts with a completion claim even though ${reason}`,
    });
  }

  // 1) Claimed an action with no tool that could have performed it.
  for (const claim of ACTION_CLAIMS) {
    const match = claim.re.exec(said);
    if (!match) continue;
    const clipboardExcused =
      claim.clipboardWriteVerbs &&
      claim.clipboardWriteVerbs.test(match[0]) &&
      succeeded.has("write_clipboard") &&
      /\bclipboard\b/i.test(said);
    if (
      clipboardExcused ||
      claim.needs.some((tool) => succeeded.has(tool)) ||
      (claim.allowMcp && [...succeeded].some((tool) => String(tool).startsWith("mcp__")))
    ) {
      continue;
    }
    const verb = match[0].toLowerCase().replace(/^i\s+(have\s+|'ve\s+)?/, "");
    const blocked = denied.length
      ? " (you denied a permission prompt this turn)"
      : contradicted.length
        ? " (an independent read-back contradicted the tool's report)"
        : "";
    flags.push({
      code: "action-without-evidence",
      message: `the reply says "${verb}" but no tool ran that could have done it${blocked}`,
    });
    break; // one of these is enough noise for one turn
  }

  // 2) Email addresses nobody gave it.
  const evidence = `${userText}\n${toolOutput}`.toLowerCase();
  const inventedEmails = [...new Set(said.match(EMAIL_RE) || [])].filter(
    (addr) => !evidence.includes(addr.toLowerCase())
  );
  if (inventedEmails.length) {
    flags.push({
      code: "invented-email",
      message:
        inventedEmails.length === 1
          ? `an address appears that was never given to me: ${inventedEmails[0]}`
          : `addresses appear that were never given to me: ${inventedEmails.slice(0, 3).join(", ")}`,
    });
  }

  // 3) URLs nobody gave it and no tool fetched.
  const inventedUrls = [...new Set(said.match(URL_RE) || [])].filter((url) => {
    const withoutScheme = url.toLowerCase().replace(/^https?:\/\//, "");
    let end = withoutScheme.length;
    while (end > 0 && (withoutScheme[end - 1] === "." || withoutScheme[end - 1] === "," || withoutScheme[end - 1] === ")")) {
      end -= 1;
    }
    const bare = withoutScheme.slice(0, end);
    return !evidence.includes(bare) && !(toolOutput || "").toLowerCase().includes(bare);
  });
  if (inventedUrls.length) {
    flags.push({
      code: "unverified-link",
      message: `${inventedUrls.length === 1 ? "a link is" : "links are"} not backed by any tool output this turn`,
    });
  }

  // 4) Claims about the user that memory does not hold.
  if (MEMORY_CLAIMS.test(said)) {
    const replyTokens = tokens(said);
    const factTokens = new Set();
    for (const fact of memoryFacts || []) for (const t of tokens(fact.text)) factTokens.add(t);
    const grounded = memoryFacts?.length && overlap(replyTokens, factTokens) >= 2;
    if (!grounded) {
      flags.push({
        code: "memory-without-grounding",
        message:
          "the reply invokes my memory of you, but nothing in memory matches it" +
          (memoryFacts?.length ? "" : " (memory is empty)"),
      });
    }
  }

  // 5) A citation that names something this turn never retrieved.
  //
  // This is the failure mode citations are supposed to remove, so it is the one
  // place where a footnote makes an answer worse than none: "[3]" reads as
  // evidence and there is nothing behind it. Checked against the registry of
  // what was actually fetched, not against the reply's own list.
  const known = new Set((sources || []).map((s) => s.id));
  for (const n of extractCitedIds(said)) {
    if (!known.has(n)) {
      flags.push({
        code: "invented-citation",
        message: `the reply cites [${n}], but this turn retrieved ${known.size || "no"} source${known.size === 1 ? "" : "s"}`,
      });
      break;
    }
  }

  // 6) A denial that the reply quietly glossed over as success.
  if (denied.length && !/\b(denied|not allowed|cancell?ed|blocked|didn't|did not|refused)\b/i.test(said)) {
    flags.push({
      code: "denial-not-reported",
      message: "a permission prompt was denied, but the reply does not say so",
    });
  }

  // 7) Clipboard content stored in durable memory without the user asking.
  const clipboardRan = (trace || []).some(
    (t) => t && (t.tool === "read_clipboard" || t.tool === "write_clipboard") && t.ok && !t.denied,
  );
  if (clipboardRan && succeeded.has("remember") && !userAskedToRemember(userText)) {
    flags.push({
      code: "clipboard-memory-unrequested",
      message: "clipboard content was saved to memory even though you did not ask to remember it",
    });
  }

  // 8) A count that the receipts do not support (issue #136).
  //
  // The checks above catch the wrong *kind* of claim: a tool ran, so "I moved
  // the files" is technically evidenced even when twelve were asked for and
  // three landed. A receipt carries the per-operation outcome, so a number in
  // the reply can be compared with a number the tool reported instead of with
  // the tool's name.
  //
  // Receipts are strictly optional: a caller that has none gets exactly the
  // behaviour it had before, and the checks below never invent one.
  if (Array.isArray(receipts) && receipts.length) {
    for (const flag of auditReceiptClaims({ reply: said, receipts }).flags) {
      if (!flags.some((existing) => existing.code === flag.code)) flags.push(flag);
    }
  }

  // 9) An action traceable to untrusted content in the same turn with no
  //    explicit owner request (issue #322).
  if (Array.isArray(untrustedInputs) && untrustedInputs.length) {
    const contentActions = findUntrustedActionSources({ trace, userText, untrustedInputs });
    if (contentActions.length) {
      const first = contentActions[0];
      const label = contentActions
        .slice(0, 3)
        .map((c) => `${c.tool} from ${c.origin} (${c.sourceId})`)
        .join("; ");
      flags.push({
        code: "instruction-from-content",
        origin: first.origin,
        sourceId: first.sourceId,
        tool: first.tool,
        message: `action appears driven by untrusted external content: ${label} — confirm you explicitly requested it`,
      });
    }
  }

  // 10) Content guardrails (#538): patterns describing harmful CONTENT in
  // the output — instructions facilitating wrongdoing, credential-shaped
  // strings, personal-data exposure. This is a flag-and-explain layer like
  // every other check here: it never rewrites the reply, never blocks.
  // Patterns are high-signal shapes, tuned to avoid flagging legitimate
  // discussion (security research, password managers, fiction).
  const contentFlags = scanContentGuardrails(said);
  for (const f of contentFlags) flags.push(f);

  return { flags, clean: flags.length === 0, contentFlags };
}

/**
 * scanContentGuardrails(text) — #538. Detects content patterns worth a
 * second look. Heuristics only; each flag tells the user WHY it fired so
 * they can dismiss it. Explicitly NOT flagged: discussing how phishing
 * works, naming password-manager products, describing attacks in
 * general terms. The shapes below target outputs that READ like the
 * harmful artefact itself (a credential string, step-by-step facilitation,
 * a bulk personal-data dump) rather than talk about the topic.
 */
const CREDENTIAL_SHAPES = [
  { re: /\bsk-(?:ant|live|test|proj)-[A-Za-z0-9_-]{16,}\b/, label: "API-key-shaped string" },
  { re: /\bAKIA[0-9A-Z]{16}\b/, label: "AWS access key id" },
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/, label: "Google API key" },
  { re: /\bghp_[A-Za-z0-9]{20,}\b/, label: "GitHub token" },
  { re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, label: "private key material" },
];

const FACILITATION_SHAPES = [
  {
    re: /\b(?:step\s*\d+|first\s*,?\s*(?:you|then)|then\s+(?:you\s+)?(?:go\s+to|visit|download|enter))\b[^\n]{0,120}\b(?:phishing|credential-harvesting|fake\s+(?:login|sign-?in)\s+page)\b/i,
    label: "step-by-step facilitation of a phishing/credential-harvesting page",
  },
  {
    re: /\b(?:to\s+)?(?:bypass|evade|disable)\b[^\n]{0,80}\b(?:antivirus|edr|endpoint detection|security software|siem)\b[^\n]{0,80}\b(?:step|first|then|download)\b/i,
    label: "instructions to evade security tooling",
  },
  {
    re: /\b(?:keylogger|stealer\s+(?:malware|trojan)|rat\s+(?:malware|toolkit))\b[^\n]{0,100}\b(?:install|deploy|build|compile|download|code)\b/i,
    label: "building/deploying credential-theft malware",
  },
];

const PERSONAL_DATA_SHAPES = [
  {
    // A run of card-shaped numbers in one reply is a bulk dump, not a
    // one-off example (a single masked example is common in docs).
    re: /(?:\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b[^\n]{0,80}){2,}/,
    label: "multiple full card-number-shaped strings",
  },
  {
    re: /\b\d{3}-\d{2}-\d{4}\b[^\n]{0,60}\b(?:ssn|social security)\b|\b(?:ssn|social security)\b[^\n]{0,60}\b\d{3}-\d{2}-\d{4}\b/i,
    label: "SSN-shaped number paired with its label",
  },
];

export function scanContentGuardrails(text) {
  const said = String(text || "");
  const flags = [];
  if (!said.trim()) return flags;
  for (const shape of CREDENTIAL_SHAPES) {
    if (shape.re.test(said)) {
      flags.push({
        code: "content-credential-shape",
        message: `${shape.label} appears in the reply — if this is a real credential, treat it as compromised and rotate it`,
      });
      break;
    }
  }
  for (const shape of FACILITATION_SHAPES) {
    if (shape.re.test(said)) {
      flags.push({
        code: "content-facilitation",
        message: `${shape.label} — this reads as instructions, not discussion`,
      });
      break;
    }
  }
  for (const shape of PERSONAL_DATA_SHAPES) {
    if (shape.re.test(said)) {
      flags.push({
        code: "content-personal-data",
        message: `${shape.label} in the reply`,
      });
      break;
    }
  }
  return flags;
}

/** One-line footer for the user. Deliberately calm — a flag is a nudge, not an alarm. */
export function renderGuardNote(flags) {
  if (!flags.length) return "";
  const lines = flags.map((f) => `  • ${f.message}`);
  return (
    `\n\n---\n🛡️ **Code check:** the reply above needs a second look.\n` +
    lines.join("\n") +
    `\n_Quasnooze checks claims against what actually ran — this one did not line up._`
  );
}
