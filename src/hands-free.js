// Only called from the resident companion pipe. No agent, prompt, history,
// clipboard, shell, generic URL or network client is available to this router.
const help = "Say Computer, then open Paint, switch to Notepad, scroll down, type followed by text, or search the web for a topic.";
const sensitive = /[\p{Cc}\p{Cf}@\\/:=]|(?:\d[ ().+-]*){5}|\b(?:pass[ -]?words?|passphrase|bank|cvv|security code|date of birth|passport|mobile number|my name|my number|e[ -]?mail|credentials?|passcodes?|secrets?|tokens?|pins?|otp|api[ -]?key|private key|credit card|social security|address|phone|email|account number|aadhaar|pan card|verification code|one time|clipboard|my location)\b|[a-z0-9_-]{28}/iu;

export function parseComputerCommand(raw) {
  if (typeof raw !== "string" || raw.length > 512 || sensitive.test(raw.normalize("NFKC"))) {
    return { reason: "Private or unsupported input. Nothing was sent." };
  }
  const text = raw.trim().replace(/^please\s+/i, "");
  if (/^(?:help|commands)[.!?]?$/i.test(text)) return { reason: help };
  const clean = text.replace(/[.!?]$/, "");
  const scroll = /^scroll (up|down)$/i.exec(clean);
  if (scroll) return { action: "scroll", value: scroll[1].toLowerCase() };
  const app = /^(open|launch|switch to|focus) (.{1,60})$/i.exec(clean);
  if (app && /^[\p{L}\d][\p{L}\d _-]*$/u.test(app[2]) && !/\b(?:and|then|except|without|don't|not)\b/i.test(app[2])) {
    return { action: /^(open|launch)$/i.test(app[1]) ? "launch" : "focus", value: app[2].trim() };
  }
  const search = /^(?:search (?:the web|google)|look up) (?:for )?(.{1,160})$/i.exec(clean);
  if (search && /^[\p{L}\p{M}\d ,'+#-]+$/u.test(search[1])) return { action: "search", value: search[1] };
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
      case "UNKNOWN_APP": return "That app is unavailable. Choose an approved app.";
      case "AMBIGUOUS": return "Several windows match. Use a more specific window title.";
      case "NO_TARGET": return "No matching window or supported control is ready.";
      case "FIELD": return "Focus an empty, non-password text box and try again.";
      case "CHANGED": return "The target changed or approval expired. Please try again.";
      default: return "I could not verify the result. Check the app before trying again.";
    }
  }
}
