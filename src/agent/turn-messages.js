/** Shared pure prompt/history construction for ordinary and speculative turns. */
import {
  buildSystemPrompt,
  buildConversationPrompt,
  buildTalkPrompt,
  buildPersonaMessage,
  buildWorkflowPlanMessage,
  buildReferentMessage,
  withSkillIndex,
  renderUntrustedContent,
} from "../prompt.js";
import { renderForPrompt } from "../attachments.js";
import { assistantText } from "../assistant-text.js";
import { loadReferents } from "../store.js";
import { activeWorkspaceRoots, isWorkspaceScoped } from "../tools.js";

export function buildPromptHistory(session, { talkOnly = false } = {}) {
  const recent = (session?.messages || []).filter((m) =>
    (m.role === "user" || m.role === "assistant") &&
    !(m.role === "assistant" && (["brain-unreachable", "model-output-invalid"].includes(m.error) || /^(?:∿ Model unavailable|\u{1F99E} My brain is unreachable)/u.test(m.content)))
  ).slice(talkOnly ? -6 : -24);
  const lastAttached = recent.map((m) => Boolean(m.attachments?.length)).lastIndexOf(true);
  return recent.map((m, i) => {
    if (!m.attachments?.length) return { role: m.role, content: m.role === "assistant" ? assistantText(m.content).text : m.content };
    const names = m.attachments.map((a) => `${a.name} (${a.kind})`).join(", ");
    const note = `[attached: ${names}]`;
    return { role: m.role, content: i === lastAttached && m.excerpt ? `${m.content}\n\n${note}\n${m.excerpt}` : `${m.content}\n\n${note}` };
  });
}

export function buildTurnMessages({
  sessionId,
  text,
  attachments = [],
  channel = "web",
  talk,
  social = false,
  talkOnly = false,
  history = [],
  clarificationContext = null,
  provenance = null,
  pinnedSkillMessage = null,
  workflowRun = null,
  unattended = false,
  skillIndex = "",
  workspaceRoots = activeWorkspaceRoots(),
  codingWorktree = isWorkspaceScoped(),
}) {
  const attachmentBlock = renderForPrompt(attachments);
  const renderedUserText = provenance?.trust === "untrusted"
    ? renderUntrustedContent(text, provenance)
    : text;
  const userTurn = {
    role: "user",
    content: attachmentBlock.text ? `${attachmentBlock.text}\n\n---\n\n${renderedUserText}` : renderedUserText,
  };
  if (attachmentBlock.images.length) userTurn.images = attachmentBlock.images;
  if (clarificationContext) userTurn.content = `${userTurn.content}\n\n${clarificationContext}`;

  const persona = buildPersonaMessage(sessionId);
  const priorReferents = unattended || social ? null : loadReferents(sessionId);
  const referentMessage = buildReferentMessage(priorReferents);
  const systemContent = social
    ? buildConversationPrompt({ channel })
    : talk.kind === "talk"
      ? buildTalkPrompt({ channel, userText: text })
      : withSkillIndex(
          buildSystemPrompt({ channel, workspaceRoots, codingWorktree }),
          skillIndex,
        );
  const messages = [
    { role: "system", content: systemContent },
    ...(pinnedSkillMessage ? [pinnedSkillMessage] : []),
    ...history,
    ...(persona ? [persona] : []),
    ...(workflowRun ? [buildWorkflowPlanMessage(workflowRun)] : []),
    ...(referentMessage ? [referentMessage] : []),
    userTurn,
  ];
  return { messages, attachmentBlock };
}
