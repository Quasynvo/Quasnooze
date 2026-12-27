/**
 * router.js — one brain, many doors.
 *
 * Every channel hands a plain {channel, text, send} to this module and gets
 * back the same behaviour: approvals, agent turn, chunked reply. That is why
 * Quasnooze behaves identically in Telegram, Discord, Slack, Matrix, WhatsApp and web.
 */
import { formatActionPreview } from "../action-preview.js";
import { runAgent, answerApproval, answerApprovalFor, pendingApprovalsFor } from "../agent.js";
import { brain, modelCommand } from "../brain.js";
import { config } from "../config.js";
import { createDeliveryDedupe } from "../event-stream.js";
import { classifyChannelTrust, createProvenance } from "../provenance.js";

const deliveryDedupe = createDeliveryDedupe();

export function clearChannelDeliveryDedupe() {
  deliveryDedupe.clear();
}

const YES = /^(y|yes|yeah|yep|ok|okay|allow|approve|go|do it|sure)\.?!?$/i;
const NO = /^(n|no|nope|deny|stop|cancel|abort|nah)\.?!?$/i;

export function isApprovalReply(text) {
  const trimmed = String(text || "").trim();
  return YES.test(trimmed) || NO.test(trimmed);
}

export function splitForLimit(text, limit = 4000) {
  const out = [];
  let rest = String(text);
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf("\n", limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest.trim()) out.push(rest);
  return out;
}

/** Human-friendly summary of a tool call for a chat bubble. */
function approvalPrompt(description) {
  return (
    `✦ Quick check — I want to \`${description}\`.\n\n` +
    `Reply **yes** to allow, **no** to stop. (Nothing runs without your say-so.)`
  );
}

/**
 * @param {object} opts
 * @param {string} opts.channel       "telegram" | "discord" | "slack" | "matrix" | "whatsapp"
 * @param {string} opts.text          the incoming message
 * @param {(text: string) => Promise<void>} opts.send
 * @param {string} [opts.sessionId]   keeps per-chat history separate
 * @param {string} [opts.messageId]   transport delivery id — deduplicates retries
 * @param {string} [opts.senderId]    transport sender id — stamped in provenance envelope
 * @param {boolean} [opts.isOwner]    explicit owner override (defaults to untrusted for non-web channels)
 * @param {() => Promise<void>} [opts.onProgress]
 * @param {(event: {id: string, description: string}) => Promise<void>} [opts.onApproval]
 *        channels with real buttons (Telegram) render their own prompt;
 *        everyone else gets the plain "reply yes/no" text.
 */
export async function routeMessage({ channel, text, send, sessionId, target = "", messageId = null, senderId = "", isOwner = false, onProgress, onApproval }) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return { handled: false };

  const effectiveSession = sessionId || `${channel}-main`;
  // Deduplicate at-least-once channel retries before touching approvals or tools.
  const claim = deliveryDedupe.claim(channel, effectiveSession, messageId);
  if (claim.duplicate) {
    return { handled: false, duplicate: true, messageId: String(messageId) };
  }

  let startedAgent = false;
  try {
  // 1) Is this a reply to a permission prompt? Scoped to this conversation:
  //    two chats behind one bot are two "telegram" channels to a channel check.
  if (pendingApprovalsFor(effectiveSession).length) {
    if (YES.test(trimmed)) {
      answerApprovalFor({ sessionId: effectiveSession, channel }, true);
      await send("✦ Allowed. On it.");
      deliveryDedupe.complete(claim.key);
      return { handled: true, kind: "approval" };
    }
    if (NO.test(trimmed)) {
      answerApprovalFor({ sessionId: effectiveSession, channel }, false);
      await send("✦ Denied — I'll leave that alone. What would you rather I do?");
      deliveryDedupe.complete(claim.key);
      return { handled: true, kind: "approval" };
    }
  }

  const modelReply = await modelCommand(trimmed);
  if (modelReply !== null) {
    await send(modelReply);
    deliveryDedupe.complete(claim.key);
    return { handled: true, kind: "model" };
  }

  // 2) Built-in commands, available identically everywhere.
  if (/^\/(start|help)\b/i.test(trimmed)) {
    await send(
      `✦ **Quasnooze** — your local assistant.\n\n` +
        `Just talk to me like a person. I can:\n` +
        `• read/write code and run commands (you approve each one)\n` +
        `• search the web, do maths, remember facts\n` +
        `• keep tasks, explain errors, plan projects\n\n` +
        `Commands: /help · /reset (new session) · /status · /model · /persona\n` +
        `When I ask to run something, reply **yes** or **no**.`
    );
    deliveryDedupe.complete(claim.key);
    return { handled: true, kind: "help" };
  }

  if (/^\/(reset|new)\b/i.test(trimmed)) {
    await send("✦ Fresh session. Previously, on Quasnooze: nothing. Let's start clean.");
    deliveryDedupe.complete(claim.key);
    return { handled: true, kind: "reset", reset: sessionId };
  }

  if (/^\/status\b/i.test(trimmed)) {
    const pending = pendingApprovalsFor(effectiveSession);
    await send(
      `✦ **Status**\n` +
        `Brain: ${brain.active.provider} / ${brain.active.model}\n` +
        `Workspace: ${config.workspaceRoots.join(", ")}\n` +
        `Approvals waiting: ${pending.length}\n` +
        `Channel: ${channel}`
    );
    deliveryDedupe.complete(claim.key);
    return { handled: true, kind: "status" };
  }

  // 3) The actual turn.
  const provenance = createProvenance({
    origin: "channel",
    trust: channel === "web" ? "owner" : classifyChannelTrust({ isOwner, senderId }),
    sourceId: `${channel}:${senderId || effectiveSession}`,
    text: trimmed,
  });
  if (onProgress) await onProgress();
  startedAgent = true;
  const result = await runAgent({
    sessionId: effectiveSession,
    text: trimmed,
    channel,
    target: target || effectiveSession,
    provenance,
    onEvent: async (event) => {
      // A text channel has one stream, so a plan travels as a short message
      // before the answer would — labelled, and with the sentence that says it
      // is not an approval. A plan that lists an action never authorises it.
      if (event.type === "plan") {
        const lines = [`⌁ Plan — ${event.steps.length} step${event.steps.length === 1 ? "" : "s"} (not an approval):`];
        for (const step of event.steps.slice(0, 8)) lines.push(`  ${step.n}. ${String(step.label).slice(0, 90)}`);
        if (event.steps.length > 8) lines.push(`  …and ${event.steps.length - 8} more`);
        await send(lines.join("\n"));
        return;
      }
      if (event.type !== "approval") return;
      if (onApproval) await onApproval({ id: event.id, description: event.description, ...(event.preview ? { preview: event.preview } : {}) });
      else {
        const prompt = approvalPrompt(event.description + (event.preview ? "\n" + formatActionPreview(event.preview) : ""));
        for (const chunk of splitForLimit(prompt, channel === "discord" ? 1900 : 4000)) await send(chunk);
      }
    },
  });

  deliveryDedupe.complete(claim.key);
  for (const chunk of splitForLimit(result.text, channel === "discord" ? 1900 : 4000)) {
    await send(chunk);
  }
  return { handled: true, kind: "answer", result };
  } catch (err) {
    // Only release before runAgent started; once the turn ran, keeping the key
    // prevents a transport retry from double-executing tools.
    if (!startedAgent) deliveryDedupe.release(claim.key);
    else deliveryDedupe.complete(claim.key);
    throw err;
  }
}

export { answerApproval };
