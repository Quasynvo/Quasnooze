/**
 * Derive short-lived session referents from interactive tool executions.
 *
 * Only actions that actually ran in an interactive user turn are passed here;
 * denied, cancelled, disabled, policy-refused, or unattended tool calls must
 * never establish a referent.
 */
import { redactPreviewText } from "../action-preview.js";

const TOOL_FAMILIES = Object.freeze({
  list_windows: "window",
  focus_window: "window",
  minimise_window: "window",
  close_window: "window",
  type_text: "window",
  find_on_screen: "screen",
  click_on_screen: "screen",
  launch_app: "app",
  read_file: "file",
  write_file: "file",
  move_path: "file",
  rename_path: "file",
  trash_path: "file",
  undo_last: "file",
  list_recent_changes: "file",
  list_dir: "file",
  grep: "file",
  scan_project: "file",
  open_url: "url",
  system_control: "system",
  screenshot: "system",
  shell: "shell",
  add_task: "task",
  list_tasks: "task",
  update_task: "task",
  cancel_task: "task",
  complete_task: "task",
  reopen_task: "task",
  remind: "reminder",
  list_reminders: "reminder",
  reschedule_reminder: "reminder",
  cancel_reminder: "reminder",
  schedule: "schedule",
  docs_search: "document",
  docs_compare: "document",
  docs_ask: "document",
  organize_list_folders: "organize",
  organize_plan: "organize",
  organize_execute: "organize",
  organize_undo: "organize",
  workflow_list: "workflow",
  workflow_inspect: "workflow",
  workflow_create: "workflow",
  workflow_control: "workflow",
  workflow_run: "workflow",
  search_documents: "search",
  search_web: "search",
  search_history: "search",
  remember: "memory",
  recall: "memory",
  forget: "memory",
  calculator: "math",
  time_now: "time",
  read_clipboard: "clipboard",
  write_clipboard: "clipboard",
  tracker_list_tickets: "ticket",
  tracker_read_ticket: "ticket",
  tracker_draft_ticket: "ticket",
});

/** Tools that only display a list and should not overwrite "do it again" or a concrete target. */
const LIST_ONLY_TOOLS = new Set([
  "list_windows",
  "find_on_screen",
  "list_dir",
  "list_tasks",
  "list_reminders",
  "list_recent_changes",
  "tracker_list_tickets",
  "search_documents",
  "search_web",
  "search_history",
  "recall",
  "docs_search",
  "docs_compare",
  "organize_list_folders",
  "workflow_list",
  "workflow_inspect",
]);

// A screen click is never a replayable action. Its opaque target belongs to a
// particular search/approval and may be stale; repeating it needs a new search
// and a new approval, not a remembered argument vector.
const NON_REPLAY_TOOLS = new Set(["click_on_screen"]);

export function toolFamily(name) {
  const key = String(name || "").trim();
  if (Object.hasOwn(TOOL_FAMILIES, key)) return TOOL_FAMILIES[key];
  if (key.startsWith("mcp__")) return "mcp";
  return "custom";
}

function renamedPath(originalPath, newName) {
  const cleanOriginal = String(originalPath || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const cleanNew = String(newName || "").trim();
  if (!cleanNew) return cleanOriginal;
  const slash = cleanOriginal.lastIndexOf("/");
  return slash >= 0 ? `${cleanOriginal.slice(0, slash)}/${cleanNew}` : cleanNew;
}

function safeDecodePath(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function extractTarget(name, args = {}, result = {}, { ok = Boolean(result?.ok) } = {}) {
  const out = String(result?.output ?? "");
  switch (name) {
    case "focus_window":
    case "minimise_window":
    case "close_window": {
      if (ok) {
        const resolved = /^(?:Focused|Minimised|Closed) window "(.+)"\.$/s.exec(out.trim());
        if (resolved) return { target: resolved[1], summary: `${name}: ${resolved[1]}` };
      }
      return args?.name ? { target: String(args.name), summary: `${name}: ${args.name}` } : null;
    }
    case "type_text": {
      if (ok) {
        const resolved = /^Typed \d+ characters? into "(.+)"\.$/s.exec(out.trim());
        if (resolved) return { target: resolved[1], summary: `type_text into ${resolved[1]}` };
      }
      return args?.target ? { target: String(args.target), summary: `type_text into ${args.target}` } : null;
    }
    case "click_on_screen":
      // Never retain the label, window title or opaque id as a replay target.
      return ok ? { target: "screen element", summary: "click_on_screen: screen element (fresh search and approval required)" } : null;
    case "launch_app":
      return args?.app ? { target: String(args.app), summary: `launch_app: ${args.app}` } : null;
    case "read_file":
    case "write_file":
      return args?.path ? { target: String(args.path), summary: `${name}: ${args.path}` } : null;
    case "move_path": {
      const ops = Array.isArray(args?.operations) ? args.operations : [];
      if (!ops.length) return null;
      const first = ops[0] || {};
      const target = ok ? String(first.to ?? first.from ?? "") : String(first.from ?? first.to ?? "");
      const detail = ops.length === 1
        ? `${first.from ?? "?"} -> ${first.to ?? "?"}`
        : `${first.from ?? "?"} -> ${first.to ?? "?"} (+${ops.length - 1} more)`;
      return target ? { target, summary: `move_path: ${detail}` } : null;
    }
    case "rename_path": {
      const ops = Array.isArray(args?.operations) ? args.operations : [];
      if (!ops.length) return null;
      const first = ops[0] || {};
      const dest = renamedPath(first.path, first.new_name);
      const target = ok ? dest : String(first.path ?? dest);
      const detail = ops.length === 1
        ? `${first.path ?? "?"} -> ${dest || "?"}`
        : `${first.path ?? "?"} -> ${dest || "?"} (+${ops.length - 1} more)`;
      return target ? { target, summary: `rename_path: ${detail}` } : null;
    }
    case "trash_path": {
      const ops = Array.isArray(args?.operations) ? args.operations : [];
      if (!ops.length) return null;
      const first = ops[0] || {};
      const target = String(first.path ?? "");
      const detail = ops.length === 1 ? target : `${target} (+${ops.length - 1} more)`;
      return target ? { target, summary: `trash_path: ${detail}` } : null;
    }
    case "undo_last":
      return { target: "latest file-action batch", summary: "undo_last" };
    case "scan_project":
      return { target: String(args?.path || "."), summary: `scan_project: ${args?.path || "."}` };
    case "grep":
      return {
        target: String(args?.path || "."),
        summary: `grep ${JSON.stringify(String(args?.pattern || ""))} in ${args?.path || "."}`,
      };
    case "open_url":
      return args?.url ? { target: String(args.url), summary: `open_url: ${args.url}` } : null;
    case "system_control": {
      const action = String(args?.action || "");
      if (!action) return null;
      const summary = args?.value !== undefined ? `system_control: ${action} (${args.value})` : `system_control: ${action}`;
      return { target: action, summary };
    }
    case "screenshot":
      return { target: "screen", summary: "screenshot" };
    case "shell":
      return args?.command ? { target: String(args.command), summary: `shell: ${args.command}` } : null;
    case "add_task":
    case "complete_task":
      return args?.title ? { target: String(args.title), summary: `${name}: ${args.title}` } : null;
    case "update_task": {
      const target = String(result?.data?.title || args?.title || args?.match || "");
      return target ? { target, summary: `update_task: ${target}` } : null;
    }
    case "cancel_task": {
      const target = String(result?.data?.cancelledTitle || args?.title || "");
      return target ? { target, summary: `cancelled task: ${target}` } : null;
    }
    case "reopen_task": {
      const target = String(result?.data?.title || args?.title || args?.id || "");
      return target ? { target, summary: `reopen_task: ${target}` } : null;
    }
    case "docs_search": {
      const first = result?.sources?.[0]?.path || result?.sources?.[0]?.fileName || args?.query;
      return first ? { target: String(first), summary: `docs_search: ${first}` } : null;
    }
    case "docs_compare": {
      const target = args?.rightPath || args?.leftPath || "";
      return target ? { target: String(target), summary: `docs_compare: ${args?.leftPath || ""} vs ${args?.rightPath || ""}` } : null;
    }
    case "docs_ask": {
      const first = result?.sources?.[0]?.path || result?.sources?.[0]?.title || args?.question;
      return first ? { target: String(first), summary: `docs_ask: ${first}` } : null;
    }
    case "organize_plan": {
      const planId = result?.data?.planId;
      return planId ? { target: String(planId), summary: `organize_plan: ${planId}` } : null;
    }
    case "organize_execute": {
      const batchId = result?.data?.batchId;
      return batchId ? { target: String(batchId), summary: `organize_execute: ${batchId}` } : null;
    }
    case "organize_undo": {
      const batchId = args?.batchId || result?.data?.batchId;
      return batchId ? { target: String(batchId), summary: `organize_undo: ${batchId}` } : null;
    }
    case "workflow_create": {
      const id = result?.data?.workflowId;
      return id ? { target: String(id), summary: `workflow_create: ${id}` } : null;
    }
    case "workflow_control": {
      const id = result?.data?.workflowId || args?.workflowId || args?.id;
      const action = String(args?.action || "update");
      return id ? { target: String(id), summary: `workflow_control (${action}): ${id}` } : null;
    }
    case "workflow_run": {
      const id = args?.workflowId || result?.data?.workflowId;
      return id ? { target: String(id), summary: `workflow_run: ${id}` } : null;
    }
    case "remind": {
      const label = args?.text ?? args?.message;
      return label ? { target: String(label), summary: `remind: ${label}` } : null;
    }
    case "reschedule_reminder": {
      const label = result?.data?.text || args?.query || args?.text || args?.id || "";
      return label ? { target: String(label), summary: `reschedule_reminder: ${label}` } : null;
    }
    case "cancel_reminder":
      return args?.query ? { target: String(args.query), summary: `cancel_reminder: ${args.query}` } : null;
    case "schedule": {
      if (args?.action === "list") return null;
      const target = String(args?.id || args?.prompt || args?.action || "");
      return target ? { target, summary: `schedule (${args?.action || "run"}): ${target}` } : null;
    }
    case "remember": {
      const target = args?.key ? `${args.key}=${args.value ?? ""}` : String(args?.fact || "");
      return target ? { target, summary: `remember: ${target}` } : null;
    }
    case "forget":
      return args?.query ? { target: String(args.query), summary: `forget: ${args.query}` } : null;
    case "calculator":
      return args?.expression ? { target: String(args.expression), summary: `calculator: ${args.expression}` } : null;
    case "time_now":
      return { target: String(args?.timezone || "local"), summary: "time_now" };
    case "read_clipboard":
    case "write_clipboard":
      // Never retain raw clipboard text in referents.
      return { target: "system clipboard", summary: name };
    case "tracker_read_ticket":
    case "tracker_draft_ticket": {
      const target = String(args?.id || args?.title || "");
      return target ? { target, summary: `${name}: ${target}` } : null;
    }
    default: {
      if (LIST_ONLY_TOOLS.has(name)) return null;
      for (const field of ["path", "name", "target", "id", "title", "url", "query"]) {
        if (typeof args?.[field] === "string" && args[field].trim()) {
          return { target: args[field].trim(), summary: `${name}: ${args[field].trim()}` };
        }
      }
      return null;
    }
  }
}

function parseWindowBullets(output) {
  const items = [];
  for (const line of String(output || "").split(/\r?\n/)) {
    const match = /^-\s+"(.+)"\s+—\s+(.+)$/.exec(line.trim());
    if (!match) continue;
    items.push({ label: `${match[1]} — ${match[2]}`, target: match[1], kind: "window" });
    if (items.length >= 12) break;
  }
  return items;
}

export function extractList(name, args = {}, result = {}) {
  const out = String(result?.output ?? "");
  if (name !== "find_on_screen" && !out.trim()) return null;

  // Ambiguous or non-matching window actions return a live candidate list even when ok === false.
  if (name === "list_windows" || name === "focus_window" || name === "minimise_window" || name === "close_window") {
    if (name !== "list_windows" && result?.ok) return null;
    const items = parseWindowBullets(out);
    return items.length ? { family: "window", tool: name, items } : null;
  }

  if (!result?.ok) return null;

  switch (name) {
    case "find_on_screen": {
      const candidates = Array.isArray(result?.candidates) ? result.candidates.slice(0, 12) : [];
      const items = [];
      for (const candidate of candidates) {
        const elementId = String(candidate?.element_id || "");
        const text = String(candidate?.text || "").trim();
        const title = String(candidate?.window?.title || "").trim();
        const process = String(candidate?.window?.process || "").trim();
        if (!/^el_[a-f0-9]{24}$/.test(elementId) || !text) continue;
        const window = [title, process].filter(Boolean).join(" — ");
        items.push({
          label: window ? `${text} — ${window}` : text,
          target: elementId,
          kind: "screen-element",
          text,
        });
      }
      return items.length ? { family: "screen", tool: name, items } : null;
    }
    case "list_dir": {
      if (out.trim() === "(empty directory)") return null;
      const base = String(args?.path || ".").trim().replace(/\\/g, "/").replace(/\/+$/, "");
      const items = [];
      for (const line of out.split(/\r?\n/)) {
        const match = /^(📁|·)\s+(.+)$/u.exec(line.trim());
        if (!match) continue;
        const entry = match[2].trim();
        const kind = match[1] === "📁" ? "directory" : "file";
        const target = !base || base === "." ? entry : `${base}/${entry}`;
        items.push({ label: `${match[1]} ${entry}`, target, kind });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "file", tool: name, items } : null;
    }
    case "grep": {
      const items = [];
      const seen = new Set();
      for (const line of out.split(/\r?\n/)) {
        const match = /^([^:\s][^:]*):(\d+):/.exec(line.trim());
        if (!match) continue;
        const file = match[1].trim();
        if (seen.has(file)) continue;
        seen.add(file);
        items.push({ label: `${file}:${match[2]}`, target: file, kind: "file" });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "file", tool: name, items } : null;
    }
    case "list_tasks": {
      if (out.trim() === "No tasks.") return null;
      const items = [];
      for (const line of out.split(/\r?\n/)) {
        const match = /^(◻️|✅)\s+(.+)$/u.exec(line.trim());
        if (!match) continue;
        items.push({ label: `${match[1]} ${match[2].trim()}`, target: match[2].trim(), kind: "task" });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "task", tool: name, items } : null;
    }
    case "list_reminders": {
      if (out.trim() === "No pending reminders.") return null;
      const items = [];
      for (const line of out.split(/\r?\n/)) {
        const match = /^-\s+(.+?)\s+·\s+(.+)\s+\([^()]+\)$/.exec(line.trim());
        if (!match) continue;
        items.push({ label: `${match[1]} · ${match[2]}`, target: match[2].trim(), kind: "reminder" });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "reminder", tool: name, items } : null;
    }
    case "schedule": {
      if (args?.action !== "list" || /no scheduled jobs/i.test(out)) return null;
      const items = [];
      for (const line of out.split(/\r?\n/)) {
        const match = /^-\s+([A-Za-z0-9_-]+)\s+·\s+(.+)$/.exec(line.trim());
        if (!match) continue;
        items.push({ label: `${match[1]} · ${match[2]}`, target: match[1], kind: "schedule" });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "schedule", tool: name, items } : null;
    }
    case "tracker_list_tickets": {
      const items = [];
      for (const line of out.split(/\r?\n/)) {
        const match = /^-\s+([A-Za-z0-9._-]+)\s+—\s+(.+)$/.exec(line.trim());
        if (!match) continue;
        items.push({ label: `${match[1]} — ${match[2]}`, target: match[1], kind: "ticket" });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "ticket", tool: name, items } : null;
    }
    case "search_documents": {
      const body = /<untrusted-source>\n([\s\S]*?)\n<\/untrusted-source>/.exec(out);
      if (!body) return null;
      const items = [];
      const seen = new Set();
      for (const block of body[1].split(/\n\n+/)) {
        const firstLine = block.split(/\r?\n/)[0] || "";
        const match = /^([^\s#]+)#([^\s]+)\s+\(cite as \[\d+\]\)$/.exec(firstLine.trim());
        if (!match) continue;
        const decoded = safeDecodePath(match[1]);
        if (seen.has(decoded)) continue;
        seen.add(decoded);
        items.push({ label: `${decoded}#${match[2]}`, target: decoded, kind: "file" });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "file", tool: name, items } : null;
    }
    case "search_web": {
      const items = [];
      for (const block of out.split(/\n\n+/)) {
        const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length < 2) continue;
        const header = /^(?:\[\d+\]|\d+\.)\s+(.+)$/.exec(lines[0]);
        if (!header || !/^https?:\/\//i.test(lines[1])) continue;
        items.push({ label: `${header[1]} (${lines[1]})`, target: lines[1], kind: "url" });
        if (items.length >= 12) break;
      }
      return items.length ? { family: "url", tool: name, items } : null;
    }
    default:
      return null;
  }
}

function buildReplayArgs(name, args = {}, secrets = []) {
  // Never keep raw clipboard text, screen targets or oversized content payloads
  // in replayable args. A screen click must be searched and approved again.
  if (name === "write_clipboard" || name === "click_on_screen") return { args: null, argsWithheld: true };
  if (name === "write_file" && typeof args?.content === "string" && args.content.length > 400) {
    return { args: null, argsWithheld: true };
  }
  if (name === "type_text" && typeof args?.text === "string" && args.text.length > 200) {
    return { args: null, argsWithheld: true };
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return { args: {}, argsWithheld: false };
  const serialized = JSON.stringify(args);
  if (typeof serialized !== "string" || serialized.length > 1600) {
    return { args: null, argsWithheld: true };
  }
  if (redactPreviewText(serialized, secrets) !== serialized) {
    return { args: null, argsWithheld: true };
  }
  return { args: JSON.parse(serialized), argsWithheld: false };
}

function summarizeErrorMessage(name, result, verification) {
  if (name === "read_clipboard" || name === "write_clipboard") {
    return "Clipboard operation failed.";
  }
  if (name === "find_on_screen") return "Screen search failed; no screen text was retained.";
  if (name === "click_on_screen") return "Screen click failed; no target text was retained. Inspect the window before retrying.";
  if (verification?.status === "contradicted" && verification?.summary) {
    return String(verification.summary);
  }
  if (result?.receipt?.failed > 0 && Array.isArray(result.receipt.failedItems) && result.receipt.failedItems.length) {
    const first = result.receipt.failedItems[0];
    return `Failed ${result.receipt.failed} of ${result.receipt.requested}: ${first.error || "operation failed"}`;
  }
  const firstLine = String(result?.output ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine || `${name} failed.`;
}

/**
 * Summarize a finished turn's executed calls into a `recordReferents` update.
 * Returns `null` when nothing on the turn should modify session referents.
 */
export function summarizeTurnReferents({
  executed = [],
  anyDenied = false,
  unattended = false,
  secrets = [],
} = {}) {
  if (unattended) return null;
  if (!Array.isArray(executed) || executed.length === 0) {
    return anyDenied ? { denied: true } : null;
  }

  const targets = {};
  let lastAction = undefined;
  let lastList = undefined;
  let sawError = null;

  for (const step of executed) {
    const { name, args = {}, result = {}, effectiveOk = Boolean(result?.ok), verification = null } = step;
    const family = toolFamily(name);
    const list = extractList(name, args, result);
    if (list) lastList = list;

    const extracted = extractTarget(name, args, result, { ok: effectiveOk });
    const partialBatchFailure = Number(result?.receipt?.failed) > 0;

    if (effectiveOk && extracted?.target) {
      targets[family] = {
        tool: name,
        target: extracted.target,
        ...(extracted.summary ? { summary: extracted.summary } : {}),
      };
    }

    if (effectiveOk && !LIST_ONLY_TOOLS.has(name) && !NON_REPLAY_TOOLS.has(name) && !(name === "schedule" && args?.action === "list")) {
      const replay = buildReplayArgs(name, args, secrets);
      lastAction = {
        family,
        tool: name,
        ...(extracted?.target ? { target: extracted.target } : {}),
        ...(extracted?.summary ? { summary: extracted.summary } : {}),
        args: replay.args,
        ...(replay.argsWithheld ? { argsWithheld: true } : {}),
      };
    }

    if (!effectiveOk || partialBatchFailure) {
      sawError = {
        family,
        tool: name,
        ...(extracted?.target ? { target: extracted.target } : {}),
        message: summarizeErrorMessage(name, result, verification),
      };
    }
  }

  return {
    userInitiated: true,
    ...(Object.keys(targets).length ? { targets } : {}),
    ...(lastAction !== undefined ? { lastAction } : anyDenied ? { clearLastAction: true } : {}),
    ...(lastList !== undefined ? { lastList } : {}),
    lastError: sawError, // null clears a stale error once a subsequent interactive tool turn succeeds cleanly
  };
}
