// Only called from the resident companion pipe. No agent, prompt, history,
// clipboard, shell, generic URL or network client is available to this router.
const help = "Say open Paint, switch to Notepad, open Google, scroll down, type followed by text, or search the web for a topic. Saying Computer first works too.";
const sensitive = /[\p{Cc}\p{Cf}@\\/:=]|(?:\d[ ().+-]*){5}|\b(?:pass[ -]?words?|passphrase|bank|cvv|security code|date of birth|passport|mobile number|my name|my number|e[ -]?mail|credentials?|passcodes?|secrets?|tokens?|pins?|otp|api[ -]?key|private key|credit card|social security|address|phone|email|account number|aadhaar|pan card|verification code|one time|clipboard|my location)\b|[a-z0-9_-]{28}/iu;

// Verbs that make an utterance a multi-step task for the agent lane rather
// than a single deterministic action here: a second verb after "and", or an
// opener like write/create/save that this router has no native verb for.
const AGENT_SECOND_VERBS = "(?:type|write|dictate|search|find|open|launch|start|save|download|create|draft|compose)";
const AGENT_TASK_VERBS = "(?:write|create|make|draft|compose|save|download|convert|print|send)";

/**
 * The Q&A lane's escalation check: should this utterance go to the agent
 * (tools + approvals) instead of the chat-only local answers? Mirrors the
 * compound/task-verb shapes parseComputerCommand escalates, with the same
 * sensitive-phrase screen applied first. Questions never escalate.
 */
export function agentTaskUtterance(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.trim().replace(/^please\s+/i, "");
  if (!text || text.length > 2000 || text.endsWith("?") || sensitive.test(text.normalize("NFKC"))) return null;
  const compound = new RegExp(`\\s+and\\s+(?:then\\s+)?${AGENT_SECOND_VERBS}\\b`, "i").test(text);
  const taskVerb = new RegExp(`^${AGENT_TASK_VERBS}\\b`, "i").test(text);
  return compound || taskVerb ? text : null;
}

export function parseComputerCommand(raw) {
  if (typeof raw !== "string" || raw.length > 512 || sensitive.test(raw.normalize("NFKC"))) {
    return { reason: "Private or unsupported input. Nothing was sent." };
  }
  const text = raw.trim().replace(/^please\s+/i, "");
  if (/^(?:help|commands)[.!?]?$/i.test(text)) return { reason: help };
  const clean = text.replace(/[.!?]$/, "");
  const scroll = /^scroll (up|down)$/i.exec(clean);
  if (scroll) return { action: "scroll", value: scroll[1].toLowerCase() };
  // "open Google and search for X" is the search action itself: the browser
  // lands on the results page, which is what typing X into Google would do.
  const googleSearch = /^open google and search(?: for)? (.+)$/i.exec(clean);
  if (googleSearch && googleSearch[1].trim().length <= 160 && /^[\p{L}\p{M}\d ,'+#-]+$/u.test(googleSearch[1].trim())) return { action: "search", value: googleSearch[1].trim() };
  // Exact-phrase comparison, not a regex: "google" here is an app name to
  // match verbatim.
  const googleOpen = ["open google", "launch google", "start google", "open google chrome", "launch google chrome", "start google chrome"];
  if (googleOpen.includes(clean.toLowerCase())) return { action: "open_url", value: "https://www.google.com/" };
  // Two operations in one breath ("open Notepad and type hello") exceed the
  // single-shot native lane, whose typing target is captured before any app
  // launches. Escalate verbatim to the agent lane, where launch_app then
  // type_text run in sequence behind the approval gate.
  const compound = new RegExp(`^.{1,160}?\\s+and\\s+(?:then\\s+)?${AGENT_SECOND_VERBS}\\b`, "i").exec(clean);
  if (compound) return { action: "agent", value: clean };
  const app = /^(open|launch|start|switch to|focus) (.{1,60})$/i.exec(clean);
  if (app && /^[\p{L}\d][\p{L}\d _-]*$/u.test(app[2]) && !/\b(?:and|then|except|without|don't|not)\b/i.test(app[2])) {
    return { action: /^(open|launch|start)$/i.test(app[1]) ? "launch" : "focus", value: app[2].trim() };
  }
  const search = /^(?:search (?:the web|google)|look up) (?:for )?(.{1,160})$/i.exec(clean);
  if (search && /^[\p{L}\p{M}\d ,'+#-]+$/u.test(search[1])) return { action: "search", value: search[1] };
  const searchOnGoogle = /^search for (.+) on google$/i.exec(clean);
  if (searchOnGoogle && searchOnGoogle[1].length <= 160 && /^[\p{L}\p{M}\d ,'+#-]+$/u.test(searchOnGoogle[1])) return { action: "search", value: searchOnGoogle[1] };
  if (new RegExp(`^${AGENT_TASK_VERBS}\\b`, "i").test(clean)) return { action: "agent", value: clean };
  const draft = /^(?:type|dictate) (.{1,320})$/i.exec(text);
  if (draft) return { action: "draft", value: draft[1] };
  return { reason: help };
}

// Only send the parsed operation back to the same native session. Never
// retry an uncertain operation and never repeat a private error aloud.
export async function handleComputerCommand(event, bridge) {
  const parsed = parseComputerCommand(event.text);
  if (parsed.reason) return parsed.reason;
  try {
    const result = await bridge.os({
      kind: "local_command", nonce: event.nonce, action: parsed.action, value: parsed.value,
    }, { timeoutMs: 45000 });
    return typeof result === "string" ? result : result.text;
  } catch (err) {
    switch (err.code) {
      case "DENIED": return "Cancelled. Nothing was submitted.";
      case "UNKNOWN_APP": return err.message && err.message.length <= 500 ? err.message : "That app is unavailable. Choose an approved app.";
      case "AMBIGUOUS": return "Several windows match. Use a more specific window title.";
      case "NO_TARGET": return "No matching window or supported control is ready.";
      case "FIELD": return "Focus an empty, non-password text box and try again.";
      case "CHANGED": return "The target changed or approval expired. Please try again.";
      default: return "I could not verify the result. Check the app before trying again.";
    }
  }
}
