/**
 * verify.js — a tool's return value is a claim, not proof.
 *
 * Every assistant in this category reports what it *tried* to do. OpenAdapt is
 * the only one that made the obvious next step and read the result back from the
 * system of record, and it does that inside a compiled program. Here it is
 * per-action, in a conversation, on the tools that touch something real:
 *
 *   verified      — an independent read of the world agrees with the claim
 *   contradicted  — the world disagrees; the reply is not allowed to say "done"
 *   unverified    — there is no read-back worth trusting for this action
 *
 * The third state is the important one and the one most products skip. A
 * boolean `ok` forces "success" and "we did not check" to look identical, which
 * is exactly how an assistant ends up lying without a bug in it.
 *
 * Verification never changes what the tool did. It reads afterwards, and a
 * verifier that throws is `unverified`, never `verified` — a check that fails
 * open is not a check.
 */
import { readFile } from "node:fs/promises";
import { loadMemory, loadTasks, loadWorkflowsState, pendingReminders } from "./store.js";
import { parseWhen } from "./timeparse.js";
import { calculate, resolveInWorkspace, matchWindows, readSystemClipboard } from "./tools.js";
import { sha256Hex } from "./os-vocabulary.js";
import {
  VERIFIED,
  CONTRADICTED,
  UNVERIFIED,
  EXECUTION_STATUS,
  resolveExecutionStatus,
  describeVerification,
  parseReportedNumber,
  numbersEquivalent,
} from "./verify-core.js";

export {
  VERIFIED,
  CONTRADICTED,
  UNVERIFIED,
  EXECUTION_STATUS,
  resolveExecutionStatus,
  describeVerification,
};

const ok = (detail, evidence = null) => ({ status: VERIFIED, detail, evidence });
const bad = (detail, evidence = null) => ({ status: CONTRADICTED, detail, evidence });
const unknown = (detail, evidence = null) => ({ status: UNVERIFIED, detail, evidence });

const clip = (text, n = 120) => {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/**
 * Independent read-backs, one per tool that changes something. A tool with no
 * entry here is honestly `unverified` rather than optimistically green: a shell
 * command's exit code is the tool's own report, not the world's.
 */

/* ── OS read-back helpers (#209) ──────────────────────────────────────────
 * The window list and the clipboard are the systems of record for OS actions.
 * ctx.desktop / ctx.readClipboard are the test seam; production falls back to
 * the real companion bridge / clipboard readers. A read-back that throws is
 * caught by verifyAction and reported `unverified` — never verified. */
async function listWindowsForVerify(ctx) {
  if (ctx?.desktop?.listWindows) return ctx.desktop.listWindows();
  const { desktop } = await import("./desktop.js");
  return desktop.listWindows();
}

function windowFromResult(args, result, windows) {
  const handle = result?.targetHandle;
  if (handle) {
    const hit = (windows || []).find((w) => String(w.handle) === String(handle));
    if (hit) return hit;
  }
  const match = matchWindows(args?.name || "", windows || []);
  return match.status === "unique" ? match.matches[0] : null;
}

async function verifyWindowState(args, ctx, result, judge) {
  const windows = await listWindowsForVerify(ctx);
  const hit = windowFromResult(args, result, windows);
  if (!hit) {
    return bad("the target window is not in the window-list read-back", { targetHandle: result?.targetHandle ?? null });
  }
  return judge(hit);
}
const VERIFIERS = {
  async write_file({ path, content }) {
    if (typeof content !== "string") {
      return unknown("no expected text content was supplied to verify against", { path });
    }
    let actual;
    try {
      actual = await readFile(resolveInWorkspace(path), "utf8");
    } catch (err) {
      if (/outside the allowed workspace/i.test(String(err.message))) {
        return bad(`the path is outside the workspace, so nothing was written there`, { path });
      }
      return bad(`the file is not readable after the write (${err.code || err.message})`, { path });
    }
    const expectedBytes = Buffer.byteLength(content, "utf8");
    const actualBytes = Buffer.byteLength(actual, "utf8");
    if (actual === content) {
      return ok(`read back ${expectedBytes} bytes; byte-identical`, { path, bytes: expectedBytes });
    }
    return bad(
      `the file on disk differs from what was written (${actualBytes} bytes on disk vs ${expectedBytes} written)`,
      { path, expectedBytes, actualBytes },
    );
  },

  async calculator({ expression }, _ctx, result) {
    let expected;
    try {
      expected = calculate(expression);
    } catch {
      return unknown("the expression could not be recomputed independently");
    }
    const reportedText = String(result.output ?? "");
    const reported = parseReportedNumber(reportedText);
    if (reported === null) {
      return bad(
        `recomputation gives ${expected}, but the tool did not report a valid single number (“${clip(reportedText, 80)}”)`,
        { expression: clip(expression, 120), expected, reported: null },
      );
    }
    const expectedVal = typeof expected === "number" && Object.is(expected, -0) ? 0 : expected;
    if (numbersEquivalent(expectedVal, reported)) {
      return ok(`recomputed ${clip(expression, 60)} = ${expectedVal}`, {
        expression: clip(expression, 120),
        expected: expectedVal,
        reported,
      });
    }
    return bad(`recomputation gives ${expectedVal}, the tool reported ${reported}`, {
      expression: clip(expression, 120),
      expected: expectedVal,
      reported,
    });
  },

  async add_task({ title }, ctx, result) {
    const needle = String(title ?? "").slice(0, 200).toLowerCase();
    const recordId = typeof result?.recordId === "string" && result.recordId ? result.recordId : null;
    const isCorrection = ctx?.numericCorrection?.tool === "add_task";
    const tasks = loadTasks();
    if (recordId) {
      const hit = tasks.find((task) => task.id === recordId);
      if (!hit) {
        return bad(`no task with id “${clip(recordId, 60)}” is in the task list`, { id: recordId });
      }
      if (String(hit.title).toLowerCase() !== needle) {
        return bad(`task “${clip(recordId, 60)}” exists, but its title differs from “${clip(needle, 60)}”`, {
          id: recordId,
          expectedTitle: clip(needle, 80),
          actualTitle: clip(hit.title, 80),
        });
      }
      if (!isCorrection && (hit.done === true || hit.cancelled === true)) {
        return bad(`task “${clip(recordId, 60)}” is already marked ${hit.cancelled ? "cancelled" : "done"} rather than newly open`, {
          id: hit.id,
          done: Boolean(hit.done),
          cancelled: Boolean(hit.cancelled),
        });
      }
      return ok(`the task list contains “${clip(hit.title, 80)}” (id ${hit.id})`, {
        id: hit.id,
        done: Boolean(hit.done),
        cancelled: Boolean(hit.cancelled),
        at: hit.at ?? null,
        matchedBy: "id",
      });
    }
    const openHit = tasks.find((task) => !task.done && !task.cancelled && String(task.title).toLowerCase() === needle);
    if (openHit) {
      return ok(`the task list now contains open task “${clip(openHit.title, 80)}”`, {
        id: openHit.id,
        done: false,
        at: openHit.at ?? null,
        matchedBy: "title",
      });
    }
    const doneHit = tasks.find((task) => task.done && String(task.title).toLowerCase() === needle);
    if (doneHit) {
      return bad(`only an already-completed task matches “${clip(needle, 60)}”; no new open task was verified`, {
        id: doneHit.id,
        done: true,
        matchedBy: "title",
      });
    }
    return bad(`no task matching “${clip(needle, 60)}” is in the task list`);
  },

  async remind({ text, when }, ctx, result) {
    const needle = String(text ?? "").slice(0, 300);
    const recordId = typeof result?.recordId === "string" && result.recordId ? result.recordId : null;
    const expectedTime = when ? parseWhen(String(when)) : null;
    const TIME_TOLERANCE_MS = 90_000;
    const pending = pendingReminders();

    const checkDetails = (hit, matchedBy) => {
      if (hit.text !== needle) {
        return bad(`reminder “${clip(hit.id, 60)}” exists, but its text differs from “${clip(needle, 60)}”`, {
          id: hit.id,
          matchedBy,
        });
      }
      const storedMs = Date.parse(hit.at);
      if (!Number.isFinite(storedMs)) {
        return bad(`reminder “${clip(hit.id, 60)}” has an invalid scheduled timestamp`, { id: hit.id, at: hit.at });
      }
      if (expectedTime?.at) {
        const expectedMs = expectedTime.at.getTime();
        if (Math.abs(storedMs - expectedMs) > TIME_TOLERANCE_MS) {
          return bad(
            `reminder “${clip(needle, 60)}” was stored for ${hit.at}, which does not match requested “${clip(when, 40)}”`,
            { id: hit.id, expectedAt: expectedTime.at.toISOString(), actualAt: hit.at, matchedBy },
          );
        }
      }
      if (ctx?.target && hit.address && hit.address !== ctx.target) {
        return bad(
          `reminder “${clip(needle, 60)}” targets “${clip(hit.address, 60)}” instead of “${clip(ctx.target, 60)}”`,
          { id: hit.id, expectedAddress: ctx.target, actualAddress: hit.address, matchedBy },
        );
      }
      if (ctx?.channel && hit.channel && hit.channel !== ctx.channel) {
        return bad(
          `reminder “${clip(needle, 60)}” channel is “${clip(hit.channel, 40)}” instead of “${clip(ctx.channel, 40)}”`,
          { id: hit.id, expectedChannel: ctx.channel, actualChannel: hit.channel, matchedBy },
        );
      }
      return ok(`a pending reminder for “${clip(needle, 60)}” now exists`, {
        id: hit.id,
        at: hit.at,
        channel: hit.channel ?? null,
        address: hit.address ?? null,
        matchedBy,
      });
    };

    if (recordId) {
      const hit = pending.find((reminder) => reminder.id === recordId);
      if (!hit) {
        return bad(`no pending reminder with id “${clip(recordId, 60)}” was found after the call`, { id: recordId });
      }
      return checkDetails(hit, "id");
    }

    const candidates = pending.filter((reminder) => reminder.text === needle);
    if (!candidates.length) {
      return bad(`no pending reminder for “${clip(needle, 60)}” was found after the call`);
    }
    let lastVerdict = null;
    for (const candidate of candidates) {
      const verdict = checkDetails(candidate, "text");
      if (verdict.status === VERIFIED) return verdict;
      lastVerdict = verdict;
    }
    return lastVerdict;
  },

  async remember({ fact }, _ctx, result) {
    const needle = String(fact ?? "").trim().slice(0, 500).toLowerCase();
    const recordId = typeof result?.recordId === "string" && result.recordId ? result.recordId : null;
    const facts = loadMemory().facts;
    if (recordId) {
      const hit = facts.find((entry) => entry.id === recordId);
      if (!hit) {
        return bad(`no active memory fact with id “${clip(recordId, 60)}” exists after the call`, { id: recordId });
      }
      if (String(hit.text).trim().toLowerCase() !== needle) {
        return bad(`memory fact “${clip(recordId, 60)}” does not match “${clip(needle, 60)}”`, { id: recordId });
      }
      return ok(`memory now contains “${clip(hit.text, 60)}” (id ${hit.id})`, {
        id: hit.id,
        tag: hit.tag ?? null,
        scope: hit.scope ?? null,
        matchedBy: "id",
      });
    }
    const hit = facts.find((entry) => String(entry.text).trim().toLowerCase() === needle);
    return hit
      ? ok(`memory now contains “${clip(needle, 60)}”`, {
          id: hit.id,
          tag: hit.tag ?? null,
          scope: hit.scope ?? null,
          matchedBy: "text",
        })
      : bad(`memory does not contain “${clip(needle, 60)}” after the call`);
  },

  async reopen_task(args, _ctx, result) {
    const id = typeof result?.recordId === "string" && result.recordId ? result.recordId : String(args?.id || "").trim();
    if (!id) return unknown("no task id was provided to verify reopening");
    const hit = loadTasks().find((t) => t.id === id);
    if (!hit) return bad(`no task with id “${clip(id, 60)}” exists after reopening`, { id });
    if (hit.done === true || hit.cancelled === true) {
      return bad(`task “${clip(hit.title, 60)}” is still marked ${hit.cancelled ? "cancelled" : "done"}`, {
        id: hit.id,
        done: Boolean(hit.done),
        cancelled: Boolean(hit.cancelled),
      });
    }
    return ok(`task “${clip(hit.title, 60)}” is open on disk`, { id: hit.id, done: false, cancelled: false });
  },

  async cancel_task(args, _ctx, result) {
    const id = typeof result?.recordId === "string" && result.recordId ? result.recordId : String(args?.id || "").trim();
    if (!id) return unknown("no task id was provided to verify cancellation");
    const hit = loadTasks().find((t) => t.id === id);
    if (!hit) return bad(`task “${clip(id, 60)}” disappeared instead of staying in cancelled history`, { id });
    if (hit.cancelled !== true || hit.done === true) {
      return bad(`task “${clip(hit.title, 60)}” is not marked cancelled (cancelled=${Boolean(hit.cancelled)}, done=${Boolean(hit.done)})`, {
        id: hit.id,
        done: Boolean(hit.done),
        cancelled: Boolean(hit.cancelled),
      });
    }
    return ok(`task “${clip(hit.title, 60)}” is cancelled with history preserved`, { id: hit.id, cancelled: true, done: false });
  },

  async update_task(args, _ctx, result) {
    const id = typeof result?.recordId === "string" && result.recordId ? result.recordId : String(result?.data?.id || "").trim();
    if (!id) return unknown("no task id was provided to verify the update");
    const hit = loadTasks().find((t) => t.id === id);
    if (!hit) return bad(`no task with id “${clip(id, 60)}” exists after update`, { id });
    const expectedTitle = result?.data?.title ?? args?.title;
    if (expectedTitle !== undefined && hit.title !== expectedTitle) {
      return bad(`task title on disk (“${clip(hit.title, 60)}”) differs from expected “${clip(expectedTitle, 60)}”`, { id });
    }
    const expectedDue = result?.data?.dueAt;
    if (expectedDue !== undefined && hit.dueAt !== expectedDue) {
      return bad(`task dueAt on disk (${hit.dueAt}) differs from expected (${expectedDue})`, { id });
    }
    return ok(`task “${clip(hit.title, 60)}” updated on disk`, { id: hit.id, title: hit.title, dueAt: hit.dueAt ?? null });
  },

  async reschedule_reminder(args, _ctx, result) {
    const id = typeof result?.recordId === "string" && result.recordId ? result.recordId : String(result?.data?.id || args?.id || "").trim();
    if (!id) return unknown("no reminder id was provided to verify rescheduling");
    const hit = pendingReminders().find((r) => r.id === id);
    if (!hit) return bad(`no pending reminder with id “${clip(id, 60)}” exists after rescheduling`, { id });
    const expectedAt = result?.data?.at;
    if (expectedAt) {
      const a = Date.parse(expectedAt);
      const b = Date.parse(hit.at);
      if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > 90_000) {
        return bad(`reminder time on disk (${hit.at}) does not match expected (${expectedAt})`, { id, actualAt: hit.at, expectedAt });
      }
    }
    return ok(`reminder “${clip(hit.text, 60)}” rescheduled to ${hit.at}`, { id: hit.id, at: hit.at });
  },

  async workflow_create(_args, _ctx, result) {
    const id = String(result?.data?.workflowId || result?.data?.id || "").trim();
    if (!id) return unknown("no workflow id was returned to verify creation");
    const wfs = Array.isArray(loadWorkflowsState()?.workflows) ? loadWorkflowsState().workflows : [];
    const hit = wfs.find((w) => w.id === id);
    if (!hit) return bad(`workflow “${clip(id, 60)}” was not found on disk after creation`, { id });
    const expectedKind = result?.data?.trigger?.kind;
    if (expectedKind && hit.trigger?.kind !== expectedKind) {
      return bad(`workflow trigger kind on disk (${hit.trigger?.kind}) differs from expected (${expectedKind})`, { id });
    }
    return ok(`workflow “${clip(hit.name, 60)}” saved on disk`, { id: hit.id, name: hit.name, trigger: hit.trigger?.label ?? null });
  },

  async workflow_control(args, _ctx, result) {
    const action = String(args?.action || "").trim();
    const data = result?.data && typeof result.data === "object" ? result.data : {};
    const id = String(data.workflowId || args?.workflowId || "").trim();
    if (!id) return unknown("no workflow id was returned to verify workflow_control");
    const state = loadWorkflowsState();
    const wfs = Array.isArray(state?.workflows) ? state.workflows : [];
    const hit = wfs.find((w) => w.id === id);

    if (action === "delete") {
      if (hit) {
        return bad(`workflow “${clip(hit.name, 60)}” is still present on disk after delete`, { id });
      }
      const others = Array.isArray(data.otherWorkflowIds) ? data.otherWorkflowIds : [];
      const missingOthers = others.filter((oid) => !wfs.some((w) => w.id === oid));
      if (missingOthers.length) {
        return bad(`unrelated workflow(s) disappeared during delete: ${missingOthers.join(", ")}`, { id, missingOthers });
      }
      return ok(`workflow deleted and ${others.length} unrelated workflow(s) preserved`, { id, deleted: true, preserved: others.length });
    }

    if (!hit) {
      return bad(`workflow “${clip(id, 60)}” was not found on disk after ${action}`, { id, action });
    }

    if (action === "pause") {
      if (hit.enabled !== false) return bad(`workflow “${clip(hit.name, 60)}” is still enabled after pause`, { id, enabled: hit.enabled });
      return ok(`workflow “${clip(hit.name, 60)}” is paused on disk`, { id: hit.id, enabled: false, version: hit.version });
    }
    if (action === "resume") {
      if (hit.enabled !== true) return bad(`workflow “${clip(hit.name, 60)}” is still paused after resume`, { id, enabled: hit.enabled });
      return ok(`workflow “${clip(hit.name, 60)}” is active on disk`, { id: hit.id, enabled: true, version: hit.version });
    }
    if (action === "reschedule") {
      const exp = data.trigger;
      if (!exp || typeof exp !== "object") return unknown("no expected trigger was supplied to verify rescheduling", { id });
      if (hit.trigger?.kind !== exp.kind) {
        return bad(`trigger kind on disk (${hit.trigger?.kind}) differs from expected (${exp.kind})`, { id });
      }
      if (exp.day !== undefined && hit.trigger?.day !== exp.day) {
        return bad(`trigger weekday on disk (${hit.trigger?.day}) differs from expected (${exp.day})`, { id });
      }
      if (exp.minuteOfDay !== undefined && hit.trigger?.minuteOfDay !== exp.minuteOfDay) {
        return bad(`trigger minute on disk (${hit.trigger?.minuteOfDay}) differs from expected (${exp.minuteOfDay})`, { id });
      }
      if (exp.timezone && hit.trigger?.timezone !== exp.timezone) {
        return bad(`trigger timezone on disk (${hit.trigger?.timezone}) differs from expected (${exp.timezone})`, { id });
      }
      if (data.enabled !== undefined && Boolean(hit.enabled) !== Boolean(data.enabled)) {
        return bad(`workflow enabled state on disk (${Boolean(hit.enabled)}) differs from expected (${Boolean(data.enabled)})`, { id });
      }
      if (data.previousVersion !== undefined && !(hit.version > data.previousVersion)) {
        return bad(`workflow version did not advance (${hit.version} vs previous ${data.previousVersion})`, { id, version: hit.version });
      }
      if (hit.enabled && !state?.schedulesPaused && hit.trigger?.kind !== "manual" && hit.trigger?.kind !== "startup" && !data.nextRunAt) {
        return bad(`no next scheduled occurrence was computed for active recurring workflow “${clip(hit.name, 60)}”`, { id });
      }
      return ok(`workflow “${clip(hit.name, 60)}” verified at ${hit.trigger?.label || hit.trigger?.kind}${hit.trigger?.timezone ? ` (${hit.trigger.timezone})` : ""}`, {
        id: hit.id,
        trigger: hit.trigger,
        enabled: hit.enabled,
        version: hit.version,
        nextRunAt: data.nextRunAt ?? null,
      });
    }
    return unknown(`no read-back rule defined for workflow_control action “${clip(action, 40)}”`, { id, action });
  },

  /* ── OS actions (#209) ── */
  async focus_window(args, ctx, result) {
    return verifyWindowState(args, ctx, result, (hit) =>
      hit.focused === true
        ? ok(`window list confirms "${clip(hit.title, 80)}" is frontmost`, { handle: hit.handle })
        : hit.focused === false
          ? bad(`window list shows "${clip(hit.title, 80)}" is not frontmost`, { handle: hit.handle })
          : unknown("the window list does not report focus state for this host", { handle: hit.handle }));
  },

  async minimise_window(args, ctx, result) {
    return verifyWindowState(args, ctx, result, (hit) =>
      hit.minimized === true
        ? ok(`window list confirms "${clip(hit.title, 80)}" is minimised`, { handle: hit.handle })
        : hit.minimized === false
          ? bad(`window list shows "${clip(hit.title, 80)}" is not minimised`, { handle: hit.handle })
          : unknown("the window list does not report minimised state for this host", { handle: hit.handle }));
  },

  async restore_window(args, ctx, result) {
    return verifyWindowState(args, ctx, result, (hit) =>
      hit.minimized === false
        ? ok(`window list confirms "${clip(hit.title, 80)}" is restored`, { handle: hit.handle })
        : hit.minimized === true
          ? bad(`window list shows "${clip(hit.title, 80)}" is still minimised`, { handle: hit.handle })
          : unknown("the window list does not report minimised state for this host", { handle: hit.handle }));
  },

  async close_window(args, ctx, result) {
    const windows = await listWindowsForVerify(ctx);
    const hit = windowFromResult(args, result, windows);
    if (result?.closed === false) {
      return hit
        ? ok(`window list confirms "${clip(hit.title, 80)}" is still open, as reported`, { handle: hit.handle })
        : bad("the tool reported the window still open, but it is gone from the window list", { targetHandle: result?.targetHandle ?? null });
    }
    return hit
      ? bad(`the window "${clip(hit.title, 80)}" is still in the window list after a reported close`, { handle: hit.handle })
      : ok("window list confirms the window is gone", { targetHandle: result?.targetHandle ?? null });
  },

  async launch_app(args, ctx, result) {
    // A launching app may need a moment to create its window; look a few
    // times before contradicting. Tests inject retryDelayMs: 0.
    const delayMs = Number.isFinite(ctx?.retryDelayMs) ? Math.max(0, ctx.retryDelayMs) : 250;
    const wanted = new Set();
    const name = String(result?.launchedName || args?.name || "").trim().toLowerCase();
    const base = String(result?.launchedPath || "").split(/[\\/]/).filter(Boolean).pop()?.toLowerCase().replace(/\.exe$/, "") || "";
    if (name) wanted.add(name);
    if (base) wanted.add(base);
    for (let attempt = 0; attempt < 4; attempt++) {
      const windows = await listWindowsForVerify(ctx);
      const hit = (windows || []).find((w) => {
        const proc = String(w.process || "").toLowerCase().replace(/\.exe$/, "");
        if (wanted.has(proc)) return true;
        const title = String(w.title || "").toLowerCase();
        return [...wanted].some((token) => token.length > 2 && title.includes(token));
      });
      if (hit) return ok(`window list shows "${clip(hit.title, 80)}" (${hit.process}) after launch`, { handle: hit.handle });
      if (attempt < 3 && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    return bad("no window for the launched app appeared in the window list", { launchedName: result?.launchedName ?? args?.name ?? null });
  },

  async write_clipboard(args, ctx, result) {
    let readBack;
    if (typeof ctx?.readClipboard === "function") {
      readBack = await ctx.readClipboard();
    } else {
      const res = await readSystemClipboard();
      if (!res.ok) return unknown(`the clipboard could not be read back (${res.error})`);
      readBack = res.text;
    }
    if (typeof readBack !== "string") return unknown("the clipboard read-back returned no text");
    const bytes = Buffer.byteLength(readBack, "utf8");
    const hash = sha256Hex(readBack);
    const expectedBytes = Number.isFinite(result?.bytes) ? result.bytes : Buffer.byteLength(String(args?.text ?? ""), "utf8");
    const expectedHash = typeof result?.sha256 === "string" && result.sha256 ? result.sha256 : sha256Hex(String(args?.text ?? ""));
    // Evidence is counts + hash only: clipboard content never enters the trace.
    return bytes === expectedBytes && hash === expectedHash
      ? ok(`clipboard read-back matches (${bytes} bytes, sha256 ${hash.slice(0, 12)}…)`, { bytes, sha256: hash })
      : bad(`clipboard read-back differs (${bytes} bytes, sha256 ${hash.slice(0, 12)}…; expected ${expectedBytes} bytes)`, { bytes, sha256: hash, expectedBytes });
  },

  async type_text(_args, _ctx, result) {
    // Delivery is confirmed by the native host, but the receiving app's text
    // cannot be read back generically — so this stays honestly unverified,
    // with the delivery counts as evidence rather than as proof.
    return unknown("typed input was delivered by the native host, but the receiving app's text cannot be read back generically", {
      sent: Number.isFinite(result?.sent) ? result.sent : null,
      keystrokes: Number.isFinite(result?.keystrokes) ? result.keystrokes : null,
    });
  },
};

export const VERIFIABLE = new Set(Object.keys(VERIFIERS));

/** Register (or replace) a read-back, for custom tools and for tests. */
export function registerVerifier(name, fn) {
  if (typeof fn !== "function") throw new TypeError("a verifier must be a function");
  VERIFIERS[name] = fn;
  VERIFIABLE.add(name);
  return fn;
}

/**
 * @param {string} name tool name
 * @param {object} args the arguments the tool was called with
 * @param {object} ctx the tool's context (unused today; kept for verifiers that need it)
 * @param {{ok: boolean, output?: string}} result what the tool reported
 * @returns {Promise<{status: string, detail: string, evidence: object|null, ms: number}|null>}
 *   null when the tool failed: there is nothing to verify, and `ok:false` is
 *   already the honest record.
 */
export async function verifyAction(name, args, ctx, result) {
  if (!result || result.ok !== true) return null;
  const verifier = VERIFIERS[name];
  if (!verifier) {
    return { ...unknown(`no independent read-back is defined for ${name}`), ms: 0 };
  }
  const started = Date.now();
  try {
    const verdict = await verifier(args || {}, ctx, result);
    return {
      status: verdict.status,
      detail: verdict.detail,
      evidence: verdict.evidence ?? null,
      ms: Date.now() - started,
    };
  } catch (err) {
    // A verifier that throws proves nothing. Saying so is the whole point.
    return { ...unknown(`the read-back for ${name} failed: ${err.message}`), ms: Date.now() - started };
  }
}

/**
 * One line a human can read in a trace or a reply.
 * (Re-exported from ./verify-core.js above.)
 */
