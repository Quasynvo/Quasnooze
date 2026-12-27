/**
 * flagship-tools.js — connects Quasnooze's three flagship experiences
 * (Private Document Intelligence, Reversible File Organization, and Teachable
 * Personal Workflows) to the real production assistant tool pipeline.
 *
 * Every tool delegates directly to the production service instance (zero demo
 * responses, zero special-case example handlers), enforces existing approval
 * gates via `dangerous: true` for consequential mutations, and formats clean
 * user-facing summaries backed by independent verification receipts.
 */
import { TOOL_MAP, DANGEROUS, registerTool } from "./tools.js";
import { config } from "./config.js";
import { computeNextRun, parseScheduleStrict } from "./workflows.js";
import { parseIndianAmount, formatInr } from "./indian-context.js";
import { resolveCalendarDateRange, stripDateRangeBoilerplate } from "./timezone.js";

const strProp = (description) => ({ type: "string", description });
const numProp = (description) => ({ type: "number", description });
const boolProp = (description) => ({ type: "boolean", description });
const strArrayProp = (description) => ({ type: "array", items: { type: "string" }, description });

export const FLAGSHIP_TOOL_GROUPS = Object.freeze({
  docs: Object.freeze(["docs_search", "docs_compare", "docs_ask"]),
  organize: Object.freeze(["organize_list_folders", "organize_plan", "organize_execute", "organize_undo"]),
  workflow: Object.freeze(["workflow_list", "workflow_create", "workflow_run"]),
});

export const FLAGSHIP_TOOL_NAMES = new Set([
  ...FLAGSHIP_TOOL_GROUPS.docs,
  ...FLAGSHIP_TOOL_GROUPS.organize,
  ...FLAGSHIP_TOOL_GROUPS.workflow,
  "workflow_inspect",
  "workflow_control",
]);

/**
 * Context-window-aware tool discovery: expose flagship tool schemas only when
 * the current request or active session referents touch that domain, keeping
 * local 8k-context models' prompt budget free for user documents & history.
 */
export function selectFlagshipToolNames(text = "", referents = null, { hasAttachments = false } = {}) {
  const t = String(text || "").toLowerCase();
  const active = new Set();
  const hasDocRef = Boolean(referents?.targets?.document);
  const hasOrgRef = Boolean(referents?.targets?.organize);
  const hasWfRef = Boolean(referents?.targets?.workflow);
  const wantsDocs = hasAttachments
    ? /\b(approved folder|document library|compare|versions|other documents|my documents)\b/.test(t)
    : /\b(doc|docs|document|documents|proposal|proposals|report|reports|invoice|invoices|gst|pdf|compare|version|versions|budget|lakh|crore|financial year|summary|summarize|cite|citation|source|sources)\b/.test(t);
  const wantsOrg = /\b(organize|organise|folder|folders|downloads|tidy|sort|move|rename|group|batch|plan|preview|undo|revert|rollback|pdfs|untouched|exclude)\b/.test(t);
  const wantsWf = /\b(workflow|workflows|routine|routines|every\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|month|weekday|weekend)|weekly|monthly|schedule|scheduled|automate|automation)\b/.test(t);
  const wantsSaveFollowUp = /\b(save\s+(?:that|it|this|the\s+report|the\s+summary)|do\s+that\s+every|cancel\s+(?:that|it))\b/.test(t);

  if (wantsDocs || hasDocRef) {
    for (const n of FLAGSHIP_TOOL_GROUPS.docs) active.add(n);
  }
  if (wantsOrg || hasOrgRef) {
    for (const n of FLAGSHIP_TOOL_GROUPS.organize) active.add(n);
  }
  if (wantsWf || hasWfRef || (wantsSaveFollowUp && (hasDocRef || hasWfRef || hasOrgRef))) {
    for (const n of FLAGSHIP_TOOL_GROUPS.workflow) active.add(n);
  }
  return active;
}

export function buildFlagshipTools({
  docLibrary,
  fileOrganizer,
  workflowStudio,
  defaultTimezone = "",
  isApprovedFolder = null,
} = {}) {
  const tools = [];

  if (docLibrary) {
    tools.push(
      {
        name: "docs_search",
        description: "Search approved local documents (freshness-checked, cited).",
        parameters: {
          type: "object",
          properties: {
            query: strProp("Search query"),
            ext: strProp("Extension, e.g. .md"),
            days: numProp("Updated within N days"),
            range: strProp("Calendar range: this week|last week|last seven days|this month|last month|previous financial year|since monday"),
            folderId: strProp("Folder ID"),
            limit: numProp("Max hits"),
          },
          required: ["query"],
        },
        async run({ query, ext = "", days = 0, range = "", folderId = "", limit = 8 }) {
          const cleanQuery = String(query || "").trim();
          const numDays = Number(days) || 0;
          const extStr = String(ext || "");
          const calRange = resolveCalendarDateRange(String(range || cleanQuery || ""), {
            timeZone: defaultTimezone || undefined,
          });
          if (!cleanQuery && !numDays && !extStr && !calRange) {
            return { ok: false, output: "Provide a document search query or filter." };
          }
          const amount = parseIndianAmount(cleanQuery);
          const formattedAmount = amount !== null ? formatInr(amount) : "";
          const financialYear = calRange && (calRange.kind === "previous_financial_year" || calRange.kind === "current_financial_year")
            ? { startIso: calRange.startDate, endIso: calRange.endDate, label: calRange.label }
            : null;
          const effectiveQuery = calRange && !range
            ? stripDateRangeBoilerplate(cleanQuery)
            : cleanQuery;
          const safeLimit = Math.max(1, Math.min(20, Number(limit) || 8));
          const result = await docLibrary.search({
            query: effectiveQuery,
            ext: extStr,
            days: calRange ? 0 : numDays,
            ...(calRange ? { startMs: calRange.startMs, endMs: calRange.endMs } : {}),
            folderId: String(folderId || ""),
            limit: safeLimit,
          });
          let hits = Array.isArray(result?.hits) ? result.hits : [];
          let matchedVia = calRange && !effectiveQuery ? "calendar_range" : "query";
          // Natural-language Indian amount fallback: e.g. "one lakh twenty thousand" -> search "1,20,000"
          if (!hits.length && amount !== null) {
            for (const candidate of [amount.toLocaleString("en-IN"), String(amount)]) {
              const alt = await docLibrary.search({
                query: candidate,
                ext: extStr,
                days: calRange ? 0 : numDays,
                ...(calRange ? { startMs: calRange.startMs, endMs: calRange.endMs } : {}),
                folderId: String(folderId || ""),
                limit: safeLimit,
              });
              if (Array.isArray(alt?.hits) && alt.hits.length) {
                hits = alt.hits;
                matchedVia = "indian_amount";
                break;
              }
            }
          }
          // Financial-year fallback: if query says "last/previous financial year", search the FY label (e.g. "FY 2025-26")
          // across approved documents even if the file's mtime falls in the current filing window.
          if (!hits.length && financialYear) {
            const alt = await docLibrary.search({
              query: financialYear.label,
              ext: extStr,
              folderId: String(folderId || ""),
              limit: safeLimit,
            });
            if (Array.isArray(alt?.hits) && alt.hits.length) {
              hits = alt.hits;
              matchedVia = "financial_year";
            }
          }
          const contextNotes = [];
          if (amount !== null) contextNotes.push(`amount ${formattedAmount}`);
          if (calRange) contextNotes.push(`${calRange.label} (${calRange.startDate} to ${calRange.endDate} ${calRange.timeZone})`);
          const noteText = contextNotes.length ? ` (Interpreted: ${contextNotes.join(", ")})` : "";
          if (!hits.length) {
            return {
              ok: true,
              output: `No matching documents found in approved folders for "${cleanQuery || "filter"}".${noteText}`,
              data: { hits: [], count: 0, parsedAmount: amount, formattedAmount, financialYear, dateRange: calRange, matchedVia },
            };
          }
          const lines = hits.map((h, i) => {
            const loc = h.start && h.end ? ` (lines ${h.start}-${h.end})` : "";
            const name = h.fileName || h.path || "document";
            const snippet = String(h.snippet || h.text || "").replace(/\s+/g, " ").trim().slice(0, 180);
            return `${i + 1}. ${name}${loc}${snippet ? ` — ${snippet}` : ""}`;
          });
          return {
            ok: true,
            output: `Found ${hits.length} matching source(s)${noteText}:\n${lines.join("\n")}`,
            sources: hits.map((h) => ({ path: h.path, fileName: h.fileName, start: h.start, end: h.end })),
            data: { hits, count: hits.length, parsedAmount: amount, formattedAmount, financialYear, dateRange: calRange, matchedVia },
          };
        },
      },
      {
        name: "docs_compare",
        description: "Compare two approved document versions (read-only diff).",
        parameters: {
          type: "object",
          properties: {
            leftPath: strProp("Earlier path"),
            rightPath: strProp("Newer path"),
          },
          required: ["leftPath", "rightPath"],
        },
        async run({ leftPath, rightPath }) {
          if (!leftPath || !rightPath) return { ok: false, output: "Provide both leftPath and rightPath to compare." };
          try {
            const diff = await docLibrary.compare({ leftPath: String(leftPath), rightPath: String(rightPath) });
            const leftName = diff?.left?.fileName || diff?.leftName || leftPath;
            const rightName = diff?.right?.fileName || diff?.rightName || rightPath;
            if (diff?.identical) {
              return {
                ok: true,
                output: `The two documents are identical (${leftName} and ${rightName}).`,
                data: diff,
              };
            }
            const added = Array.isArray(diff?.added) ? diff.added : [];
            const removed = Array.isArray(diff?.removed) ? diff.removed : [];
            const lines = [
              `Compared ${leftName} vs ${rightName}: ${removed.length} line(s) removed, ${added.length} line(s) added.`,
            ];
            for (const r of removed.slice(0, 8)) lines.push(`- ${typeof r === "string" ? r : (r.text || JSON.stringify(r))}`);
            for (const a of added.slice(0, 8)) lines.push(`+ ${typeof a === "string" ? a : (a.text || JSON.stringify(a))}`);
            return {
              ok: true,
              output: lines.join("\n"),
              data: { ...diff, leftName, rightName, addedCount: added.length, removedCount: removed.length },
            };
          } catch (err) {
            return { ok: false, output: `Could not compare documents: ${err.message}` };
          }
        },
      },
      {
        name: "docs_ask",
        description: "Answer a question over approved documents with citations.",
        parameters: {
          type: "object",
          properties: {
            question: strProp("Question"),
            ext: strProp("Extension"),
            days: numProp("Updated within N days"),
            folderId: strProp("Folder ID"),
          },
          required: ["question"],
        },
        async run({ question, ext = "", days = 0, folderId = "" }) {
          const q = String(question || "").trim();
          if (!q) return { ok: false, output: "Provide a question to ask your documents." };
          try {
            const result = await docLibrary.ask({
              question: q,
              ext: String(ext || ""),
              days: Number(days) || 0,
              folderId: String(folderId || ""),
            });
            const citations = Array.isArray(result?.citations) ? result.citations : [];
            const warnings = Array.isArray(result?.warnings) ? result.warnings.filter(Boolean) : [];
            const citeText = citations.length
              ? `\nSources: ${citations.map((c) => c.title || c.ref || c.fileName || c.path || String(c)).join(", ")}`
              : "";
            const warnText = warnings.length
              ? `\nWarnings:\n${warnings.map((w) => `- ${w}`).join("\n")}`
              : "";
            return {
              ok: true,
              output: `${result?.answer || "No grounded answer found in approved documents."}${citeText}${warnText}`,
              sources: citations.map((c) => ({ path: c.path, title: c.title || c.ref || c.fileName, start: c.start, end: c.end })),
              data: { ...result, grounded: Boolean(result?.grounded), warnings },
            };
          } catch (err) {
            return { ok: false, output: `Could not query documents: ${err.message}` };
          }
        },
      },
    );
  }

  if (fileOrganizer) {
    tools.push(
      {
        name: "organize_list_folders",
        description: "List folders approved for file organization.",
        parameters: { type: "object", properties: {} },
        async run() {
          const overview = fileOrganizer.getOverview();
          const folders = Array.isArray(overview?.folders) ? overview.folders : [];
          if (!folders.length) {
            return { ok: true, output: "No folders are approved for file organization yet.", data: { folders: [] } };
          }
          return {
            ok: true,
            output: folders.map((f, i) => `${i + 1}. ${f.label || f.path} (${f.id}) — ${f.path}`).join("\n"),
            data: { folders },
          };
        },
      },
      {
        name: "organize_plan",
        description: "Preview organizing an approved folder (moves nothing).",
        parameters: {
          type: "object",
          properties: {
            folderId: strProp("Folder ID or label"),
            strategy: strProp("category|project|year_month|document_category|extension"),
            request: strProp("Natural request"),
            excludeExts: strArrayProp("Extensions to skip"),
            conflictMode: strProp("skip|rename"),
          },
          required: ["folderId"],
        },
        async run({ folderId, strategy = "category", request = "", excludeExts = [], conflictMode = "skip" }) {
          try {
            const folders = fileOrganizer.getOverview()?.folders || [];
            const needle = String(folderId || "").trim();
            const match = folders.find((f) => f.id === needle || f.label?.toLowerCase() === needle.toLowerCase() || f.path === needle);
            if (!match) {
              return {
                ok: false,
                output: folders.length
                  ? `Folder "${needle}" is not approved. Approved folders: ${folders.map((f) => `${f.label} (${f.id})`).join(", ")}.`
                  : "No folders are approved for organization yet. Approve a folder first before previewing changes.",
              };
            }
            const plan = await fileOrganizer.createPlan({
              folderId: match.id,
              strategy: String(strategy || "category"),
              request: String(request || ""),
              excludeExts: Array.isArray(excludeExts) ? excludeExts : [],
              conflictMode: conflictMode === "rename" ? "rename" : "skip",
            });
            if (plan?.needsClarification) {
              return {
                ok: false,
                output: plan.question || "Please clarify how you want these files organized.",
                data: {
                  needsClarification: true,
                  intent: plan.intent || "clarify",
                  question: plan.question || "",
                  safetyNote: plan.safetyNote || "",
                },
              };
            }
            if (plan?.intent === "undo") {
              return {
                ok: true,
                output: plan.message || "Use organize_undo with a batch ID to safely revert the latest batch.",
                data: { intent: "undo" },
              };
            }
            if (plan?.intent === "duplicates") {
              const dupCount = Array.isArray(plan.duplicates) ? plan.duplicates.length : 0;
              return {
                ok: true,
                output: `Found ${dupCount} duplicate group(s) across ${plan.fileCount ?? 0} file(s). Nothing has been moved.`,
                data: { intent: "duplicates", duplicates: plan.duplicates || [], fileCount: plan.fileCount ?? 0 },
              };
            }
            if (plan?.intent === "filter_stale") {
              const staleCount = Array.isArray(plan.staleFiles) ? plan.staleFiles.length : 0;
              return {
                ok: true,
                output: `Found ${staleCount} file(s) inactive for ${plan.inactiveDays ?? 0}+ day(s). Nothing has been moved.`,
                data: { intent: "filter_stale", staleFiles: plan.staleFiles || [], inactiveDays: plan.inactiveDays ?? 0 },
              };
            }
            if (!plan?.planId || !plan?.planHash) {
              return {
                ok: false,
                output: "Organization preview could not be generated with a verifiable plan hash.",
              };
            }
            const ops = Array.isArray(plan?.operations) ? plan.operations : [];
            const lines = [
              `Preview plan ${plan.planId} (hash ${String(plan.planHash || "").slice(0, 10)}) for ${match.label || match.path}: ${ops.length} planned move(s). Nothing has been moved yet.`,
            ];
            for (const op of ops.slice(0, 10)) {
              lines.push(`- ${op.currentName} → ${op.proposedRelPath || op.proposedName}`);
            }
            if (ops.length > 10) lines.push(`…and ${ops.length - 10} more.`);
            return {
              ok: true,
              output: lines.join("\n"),
              data: { planId: plan.planId, planHash: plan.planHash, count: ops.length, folderId: match.id },
            };
          } catch (err) {
            return { ok: false, output: `Could not create organization preview: ${err.message}` };
          }
        },
      },
      {
        name: "organize_execute",
        dangerous: true,
        description: "Apply a previewed organization plan (SHA-256 verified, undoable).",
        parameters: {
          type: "object",
          properties: {
            planId: strProp("Plan ID"),
            planHash: strProp("Plan SHA-256 hash"),
            conflictMode: strProp("skip|rename"),
          },
          required: ["planId", "planHash"],
        },
        async run({ planId, planHash, conflictMode = "skip" }) {
          try {
            const out = await fileOrganizer.executePlan({
              planId: String(planId),
              planHash: String(planHash),
              approved: true,
              conflictMode: conflictMode === "rename" ? "rename" : "skip",
            });
            const batch = out?.batch;
            if (!batch) return { ok: false, output: "Organization returned no receipt batch." };
            const ok = batch.verified === true;
            return {
              ok,
              output: `Batch ${batch.batchId} (${batch.status}): applied ${batch.counts?.applied ?? 0}, SHA-256 verified ${batch.counts?.verified ?? 0}, skipped ${batch.counts?.skipped ?? 0}, failed ${batch.counts?.failed ?? 0}.` +
                (ok ? " Reversible via undo." : " Verification incomplete — inspect before trusting."),
              data: { batchId: batch.batchId, status: batch.status, verified: batch.verified, counts: batch.counts },
            };
          } catch (err) {
            return { ok: false, output: `Organization was not executed: ${err.message}` };
          }
        },
      },
      {
        name: "organize_undo",
        dangerous: true,
        description: "Undo a file organization batch safely (preserves edited files).",
        parameters: {
          type: "object",
          properties: {
            batchId: strProp("Batch ID"),
          },
          required: ["batchId"],
        },
        async run({ batchId }) {
          try {
            const res = await fileOrganizer.undoBatch({ batchId: String(batchId) });
            const ok = res?.verified === true && res?.recoveryRequired === 0 && res?.failed === 0;
            return {
              ok,
              output: `Undo ${batchId} (${res.status}): restored ${res.restored}, skipped ${res.skipped}, failed ${res.failed}, recovery required ${res.recoveryRequired}.`,
              data: res,
            };
          } catch (err) {
            return { ok: false, output: `Undo could not run: ${err.message}` };
          }
        },
      },
    );
  }

  if (workflowStudio) {
    tools.push(
      {
        name: "workflow_list",
        description: "List saved personal workflows.",
        parameters: { type: "object", properties: {} },
        async run() {
          const overview = workflowStudio.getOverview();
          const list = Array.isArray(overview?.workflows) ? overview.workflows : [];
          if (!list.length) {
            return { ok: true, output: "No saved workflows yet.", data: { workflows: [] } };
          }
          const lines = list.map((w, i) => {
            const sched = w.trigger?.label || w.trigger?.kind || "manual";
            return `${i + 1}. ${w.name} (${w.id}, v${w.version}) — ${w.enabled ? "enabled" : "disabled"} · ${sched}`;
          });
          return { ok: true, output: lines.join("\n"), data: { workflows: list } };
        },
      },
      {
        name: "workflow_create",
        description: "Create a workflow (consequential schedules start disabled).",
        parameters: {
          type: "object",
          properties: {
            request: strProp("Workflow description"),
            name: strProp("Workflow name"),
            enable: boolProp("Enable if non-consequential"),
            reportFolder: strProp("Approved destination folder for saved reports"),
            timezone: strProp("Explicit IANA timezone (e.g. Asia/Kolkata)"),
          },
          required: ["request"],
        },
        async run({ request, name = "", enable = false, reportFolder = "", timezone = "" }) {
          const text = String(request || "").trim();
          if (!text) return { ok: false, output: "Describe the workflow you want to create." };
          try {
            const explicitTz = String(timezone || "").trim();
            if (explicitTz) {
              try {
                Intl.DateTimeFormat(undefined, { timeZone: explicitTz });
              } catch {
                return { ok: false, output: `Invalid timezone "${explicitTz}". Provide a valid IANA timezone (e.g. Asia/Kolkata, UTC).` };
              }
            }
            const parsed = workflowStudio.parseWorkflowRequest(text, {
              defaultTimezone: explicitTz || defaultTimezone || "",
            });
            if (parsed?.needsClarification) {
              const question = parsed.question || "Please clarify the schedule, time, or steps for this workflow before I create it.";
              return {
                ok: false,
                output: question,
                data: {
                  needsClarification: true,
                  question,
                  partialTrigger: parsed.partialTrigger || null,
                },
              };
            }
            const draft = parsed?.draft;
            if (!draft || typeof draft !== "object" || !Array.isArray(draft.steps) || draft.steps.length === 0) {
              return {
                ok: false,
                output: "I could not convert that request into supported workflow steps. Nothing was created.",
                data: { needsClarification: true, unsupported: true },
              };
            }

            const overview = workflowStudio.getOverview();
            const actionCatalog = new Map((overview?.actions || []).map((a) => [a.id, a]));
            const clonedParams = Array.isArray(draft.parameters) ? structuredClone(draft.parameters) : [];
            const clonedSteps = structuredClone(draft.steps);
            const cleanReportFolder = String(reportFolder || "").trim();
            const hasSaveReportStep = clonedSteps.some((s) => s.action === "report.save");

            if (hasSaveReportStep) {
              if (!cleanReportFolder) {
                const question = "Before I create this workflow, which approved folder should the report be saved to?";
                return {
                  ok: false,
                  output: question,
                  data: {
                    needsClarification: true,
                    missingParam: "reportFolder",
                    question,
                    draftPreview: {
                      name: String(name || draft.name || text.slice(0, 60)),
                      trigger: draft.trigger,
                      stepActions: clonedSteps.map((s) => s.action),
                    },
                  },
                };
              }
              if (typeof isApprovedFolder === "function" && !isApprovedFolder(cleanReportFolder)) {
                return {
                  ok: false,
                  output: `Folder "${cleanReportFolder}" is not approved yet. Approve it first before creating a workflow that saves reports there.`,
                  data: { needsApproval: true, missingParam: "reportFolder", folder: cleanReportFolder },
                };
              }
              const folderParam = clonedParams.find((p) => p.name === "reportFolder");
              if (folderParam) {
                folderParam.defaultValue = cleanReportFolder;
              } else {
                clonedParams.push({
                  name: "reportFolder",
                  type: "folder",
                  required: true,
                  defaultValue: cleanReportFolder,
                  label: "Approved report folder",
                });
              }
              for (const step of clonedSteps) {
                if (step.action === "report.save") {
                  step.args = { ...(step.args || {}), folder: "{{reportFolder}}" };
                }
              }
            }

            const draftTrigger = draft.trigger && typeof draft.trigger === "object"
              ? { ...draft.trigger }
              : { kind: "manual", label: "Manual" };
            if (draftTrigger.kind !== "manual" && explicitTz) {
              draftTrigger.timezone = explicitTz;
            } else if (draftTrigger.kind !== "manual" && !draftTrigger.timezone && defaultTimezone) {
              draftTrigger.timezone = defaultTimezone;
            }

            // Classify consequential steps strictly from the production ACTION_CATALOG.
            const hasConsequential = clonedSteps.some((s) => Boolean(actionCatalog.get(s.action)?.consequential));
            const intendedName = String(name || draft.name || text.slice(0, 60)).trim().slice(0, 100);
            const intendedEnabled = hasConsequential ? false : Boolean(enable);

            // Prevent duplicate workflow creation on retries (semantic match).
            const existing = (overview?.workflows || []).find((w) => {
              const sameName = String(w.name || "").trim().toLowerCase() === intendedName.toLowerCase();
              const sameTrigger = w.trigger?.kind === draftTrigger.kind
                && (draftTrigger.kind !== "weekly" || w.trigger?.day === draftTrigger.day)
                && (draftTrigger.kind === "manual" || w.trigger?.minuteOfDay === draftTrigger.minuteOfDay)
                && (draftTrigger.kind === "manual" || !draftTrigger.timezone || w.trigger?.timezone === draftTrigger.timezone);
              const existingActions = (w.steps || []).map((s) => s.action).join(",");
              const intendedActions = clonedSteps.map((s) => s.action).join(",");
              const existingFolder = (w.parameters || []).find((p) => p.name === "reportFolder")?.defaultValue || "";
              return sameName && sameTrigger && existingActions === intendedActions && existingFolder === cleanReportFolder;
            });
            if (existing) {
              return {
                ok: true,
                output: `Workflow "${existing.name}" (${existing.id}, v${existing.version}) already exists with the same schedule and steps — skipped creating a duplicate.`,
                data: {
                  workflowId: existing.id,
                  version: existing.version,
                  enabled: existing.enabled,
                  trigger: existing.trigger,
                  steps: existing.steps,
                  parameters: existing.parameters,
                  hasConsequential,
                  duplicate: true,
                },
              };
            }

            const wf = workflowStudio.createWorkflow({
              name: intendedName,
              description: draft.description || text,
              trigger: draftTrigger,
              parameters: clonedParams,
              steps: clonedSteps,
              enabled: intendedEnabled,
            });

            // Independent persistence verification: reload and compare semantic content.
            const saved = workflowStudio.getOverview()?.workflows?.find((w) => w.id === wf.id);
            if (!saved) {
              return { ok: false, output: "Workflow creation could not be verified on disk." };
            }
            const mismatches = [];
            if (saved.name !== intendedName) mismatches.push("name");
            if (saved.trigger?.kind !== draftTrigger.kind) mismatches.push("trigger.kind");
            if (draftTrigger.kind === "weekly" && saved.trigger?.day !== draftTrigger.day) mismatches.push("trigger.day");
            if (draftTrigger.kind !== "manual" && saved.trigger?.minuteOfDay !== draftTrigger.minuteOfDay) mismatches.push("trigger.minuteOfDay");
            if (draftTrigger.kind !== "manual" && draftTrigger.timezone && saved.trigger?.timezone !== draftTrigger.timezone) mismatches.push("trigger.timezone");
            if (saved.enabled !== intendedEnabled) mismatches.push("enabled");
            const savedActions = (saved.steps || []).map((s) => s.action);
            const expectedActions = clonedSteps.map((s) => s.action);
            if (savedActions.length !== expectedActions.length || savedActions.some((a, i) => a !== expectedActions[i])) {
              mismatches.push("steps");
            }
            if (hasSaveReportStep) {
              const savedFolder = (saved.parameters || []).find((p) => p.name === "reportFolder")?.defaultValue || "";
              if (savedFolder !== cleanReportFolder) mismatches.push("reportFolder");
            }
            if (mismatches.length) {
              return {
                ok: false,
                output: `Saved workflow did not match the intended definition (${mismatches.join(", ")}). Please inspect before enabling.`,
                data: { workflowId: saved.id, mismatches },
              };
            }

            const schedText = saved.trigger?.label || saved.trigger?.kind || "manual";
            const statusText = saved.enabled
              ? "enabled"
              : hasConsequential
                ? "disabled (requires explicit approval before consequential scheduled actions)"
                : "disabled";
            return {
              ok: true,
              output: `Created workflow "${saved.name}" (${saved.id}, v${saved.version}) — schedule: ${schedText}${saved.trigger?.timezone && saved.trigger.kind !== "manual" ? ` [${saved.trigger.timezone}]` : ""}, steps: ${savedActions.join(" → ")}, status: ${statusText}.`,
              data: {
                workflowId: saved.id,
                version: saved.version,
                enabled: saved.enabled,
                trigger: saved.trigger,
                steps: saved.steps,
                parameters: saved.parameters,
                hasConsequential,
                duplicate: false,
              },
            };
          } catch (err) {
            return { ok: false, output: `Could not create workflow: ${err.message}` };
          }
        },
      },
      {
        name: "workflow_run",
        dangerous: true,
        description: "Run a saved workflow with checkpoints and verification.",
        parameters: {
          type: "object",
          properties: {
            workflowId: strProp("Workflow ID"),
            approved: boolProp("Owner approval"),
          },
          required: ["workflowId"],
        },
        async run({ workflowId, approved = false }) {
          try {
            const exec = await workflowStudio.executeWorkflow({
              workflowId: String(workflowId),
              approved: Boolean(approved),
            });
            const ok = exec?.status === "VERIFIED";
            return {
              ok,
              output: `Workflow run ${exec.executionId} finished with status ${exec.status}` +
                (exec.status === "AWAITING_APPROVAL" ? " — review and approve before continuing." : "."),
              data: { executionId: exec.executionId, status: exec.status, verified: exec.verified },
            };
          } catch (err) {
            return { ok: false, output: `Workflow could not run: ${err.message}` };
          }
        },
      },
      {
        name: "workflow_inspect",
        dangerous: false,
        description: "Inspect a workflow's last verified run or latest failure/block reason (read-only).",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["last_run", "why_failed"] },
            workflowId: strProp("Workflow ID"),
            name: strProp("Name substring"),
          },
          required: ["action"],
        },
        async run({ action, workflowId = "", name = "" }) {
          const ov = workflowStudio.getOverview();
          const all = Array.isArray(ov?.workflows) ? ov.workflows : [];
          let matches = [];
          if (workflowId) {
            const exact = all.find((w) => w.id === String(workflowId));
            if (exact) matches = [exact];
          } else if (String(name || "").trim()) {
            const needle = String(name).trim().toLowerCase();
            matches = all.filter((w) => String(w.name || "").toLowerCase().includes(needle));
          } else if (all.length === 1) {
            matches = [all[0]];
          } else {
            return {
              ok: false,
              needsClarification: true,
              output: all.length
                ? `Which workflow would you like to inspect?\n${all.map((w) => `- ${w.name} (${w.id})`).join("\n")}`
                : "There are no saved workflows yet.",
            };
          }
          if (!matches.length) return { ok: false, output: `No workflow matching "${workflowId || name}".` };
          if (matches.length > 1) {
            return {
              ok: false,
              needsClarification: true,
              output: `Multiple workflows match "${name}". Which one did you mean?\n${matches.map((w) => `- ${w.name} (${w.id})`).join("\n")}`,
            };
          }
          const wf = matches[0];
          const execs = (Array.isArray(ov?.executions) ? ov.executions : []).filter((e) => e.workflowId === wf.id);
          if (action === "last_run") {
            const lastOk = execs.find((e) => e.status === "VERIFIED");
            if (!lastOk) return { ok: true, output: `"${wf.name}" has no verified successful runs yet.`, data: { workflowId: wf.id, lastSuccessfulRun: null } };
            return {
              ok: true,
              output: `Last verified run of "${wf.name}": ${lastOk.executionId} at ${lastOk.finishedAt || lastOk.startedAt || "unknown time"} (${lastOk.status}).`,
              data: { workflowId: wf.id, lastSuccessfulRun: { executionId: lastOk.executionId, status: lastOk.status, finishedAt: lastOk.finishedAt || null, outputs: lastOk.outputs || [] } },
            };
          }
          if (action === "why_failed") {
            const lastFail = execs.find((e) => ["FAILED", "BLOCKED", "RECOVERY_REQUIRED", "CANCELLED"].includes(e.status));
            if (!lastFail) return { ok: true, output: `"${wf.name}" has no failed or blocked runs recorded.`, data: { workflowId: wf.id, lastFailure: null } };
            const reason = lastFail.error || lastFail.reason || lastFail.summary || `Ended with status ${lastFail.status}.`;
            return {
              ok: true,
              output: `Latest non-success run of "${wf.name}" (${lastFail.executionId}, ${lastFail.status}): ${reason}`,
              data: { workflowId: wf.id, lastFailure: { executionId: lastFail.executionId, status: lastFail.status, reason } },
            };
          }
          return { ok: false, output: `Unsupported workflow inspection action "${action}".` };
        },
      },
      {
        name: "workflow_control",
        dangerous: true,
        description: "Pause, resume, reschedule, or delete a workflow (requires explicit owner approval).",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["pause", "resume", "reschedule", "delete"],
            },
            workflowId: strProp("Workflow ID"),
            name: strProp("Name substring"),
            schedule: strProp("New schedule"),
          },
          required: ["action"],
        },
        prepare({ action, workflowId = "", name = "", schedule = "" }) {
          const ov = workflowStudio.getOverview();
          const all = Array.isArray(ov?.workflows) ? ov.workflows : [];
          let wf = null;
          if (workflowId) {
            wf = all.find((w) => w.id === String(workflowId)) || null;
          } else if (String(name || "").trim()) {
            const needle = String(name).trim().toLowerCase();
            const matches = all.filter((w) => String(w.name || "").toLowerCase().includes(needle));
            if (matches.length === 1) wf = matches[0];
            else if (matches.length > 1) throw new Error(`Multiple workflows match "${name}". Please specify the workflow ID.`);
          } else if (all.length === 1) {
            wf = all[0];
          }
          if (!wf) return { action, missing: true };
          const base = {
            action,
            workflowId: wf.id,
            workflowName: wf.name,
            enabled: Boolean(wf.enabled),
            previousSchedule: wf.trigger?.label || "manual",
            timezone: wf.trigger?.timezone || config.timezone,
          };
          if (action === "reschedule") {
            const schedText = String(schedule || "").trim();
            if (!schedText) {
              throw new Error(`When should "${wf.name}" run? Existing schedule (${base.previousSchedule}) is unchanged.`);
            }
            const parsed = parseScheduleStrict(schedText, { fallbackTimezone: base.timezone });
            if (!parsed.ok) {
              throw new Error(parsed.message);
            }
            const nextRunAt = wf.enabled && !ov?.schedulesPaused && parsed.trigger.kind !== "manual" && parsed.trigger.kind !== "startup"
              ? computeNextRun(parsed.trigger, { enabled: true })
              : null;
            return {
              ...base,
              proposedSchedule: parsed.trigger.label,
              timezone: parsed.trigger.timezone || base.timezone,
              nextRunAt,
            };
          }
          return base;
        },
        async run({ action, workflowId = "", name = "", schedule = "" }) {
          const ov = workflowStudio.getOverview();
          const all = Array.isArray(ov?.workflows) ? ov.workflows : [];
          let matches = [];
          if (workflowId) {
            const exact = all.find((w) => w.id === String(workflowId));
            if (exact) matches = [exact];
          } else if (String(name || "").trim()) {
            const needle = String(name).trim().toLowerCase();
            matches = all.filter((w) => String(w.name || "").toLowerCase().includes(needle));
          } else if (all.length === 1) {
            matches = [all[0]];
          } else {
            return {
              ok: false,
              needsClarification: true,
              output: all.length
                ? `Which workflow would you like to ${action}?\n${all.map((w) => `- ${w.name} (${w.id})`).join("\n")}`
                : "There are no saved workflows yet.",
            };
          }
          if (!matches.length) return { ok: false, output: `No workflow matching "${workflowId || name}".` };
          if (matches.length > 1) {
            return {
              ok: false,
              needsClarification: true,
              output: `Multiple workflows match "${name}". Which one did you mean?\n${matches.map((w) => `- ${w.name} (${w.id})`).join("\n")}`,
            };
          }
          const wf = matches[0];
          const verifyOverview = () => (Array.isArray(workflowStudio.getOverview()?.workflows) ? workflowStudio.getOverview().workflows : []);
          try {
            if (action === "pause") {
              const updated = workflowStudio.updateWorkflow(wf.id, { enabled: false }, "Paused via assistant");
              const verified = verifyOverview().find((w) => w.id === wf.id);
              if (!verified || verified.enabled !== false) return { ok: false, output: `Could not verify pause of "${wf.name}".` };
              return { ok: true, output: `Paused workflow "${updated.name}" (${updated.id}).`, data: { workflowId: updated.id, enabled: verified.enabled } };
            }
            if (action === "resume") {
              if (wf.reviewed === false || (wf.imported && !wf.reviewed)) {
                return {
                  ok: false,
                  needsClarification: true,
                  output: `"${wf.name}" was imported and needs explicit review in Workflow Studio before it can be resumed.`,
                };
              }
              const updated = workflowStudio.updateWorkflow(wf.id, { enabled: true }, "Resumed via assistant");
              const verified = verifyOverview().find((w) => w.id === wf.id);
              if (!verified || verified.enabled !== true) return { ok: false, output: `Could not verify resume of "${wf.name}".` };
              return { ok: true, output: `Resumed workflow "${updated.name}" (${updated.id}).`, data: { workflowId: updated.id, enabled: verified.enabled } };
            }
            if (action === "reschedule") {
              const schedText = String(schedule || "").trim();
              if (!schedText) return { ok: false, needsClarification: true, output: `When should "${wf.name}" run? Existing schedule (${wf.trigger?.label || "manual"}) is unchanged.` };
              const previousLabel = wf.trigger?.label || "manual";
              const previousEnabled = Boolean(wf.enabled);
              const previousVersion = Number(wf.version || 0);
              const fallbackTz = wf.trigger?.timezone || config.timezone;
              const parsed = parseScheduleStrict(schedText, { fallbackTimezone: fallbackTz });
              if (!parsed.ok) {
                return {
                  ok: false,
                  needsClarification: Boolean(parsed.needsClarification),
                  reason: parsed.reason,
                  output: parsed.message,
                };
              }
              workflowStudio.updateWorkflow(
                wf.id,
                { trigger: parsed.trigger },
                `Rescheduled from "${previousLabel}" to "${parsed.trigger.label}"`,
              );
              const ovAfter = workflowStudio.getOverview();
              const verified = (Array.isArray(ovAfter?.workflows) ? ovAfter.workflows : []).find((w) => w.id === wf.id);
              const expectedNextRun = Boolean(verified?.enabled && !ovAfter?.schedulesPaused && parsed.trigger.kind !== "manual" && parsed.trigger.kind !== "startup");
              if (
                !verified
                || verified.trigger?.kind !== parsed.trigger.kind
                || verified.trigger?.label !== parsed.trigger.label
                || (parsed.trigger.timezone && verified.trigger?.timezone !== parsed.trigger.timezone)
                || Boolean(verified.enabled) !== previousEnabled
                || (expectedNextRun && !verified.nextRunAt)
              ) {
                return { ok: false, output: `Could not verify the updated schedule for "${wf.name}" on disk.` };
              }
              const nextNote = verified.nextRunAt ? ` Next run: ${verified.nextRunAt}.` : (verified.enabled ? "" : " (Workflow remains paused.)");
              return {
                ok: true,
                output: `Rescheduled "${verified.name}" from ${previousLabel} to ${verified.trigger.label}${verified.trigger.timezone ? ` (${verified.trigger.timezone})` : ""}.${nextNote}`,
                data: {
                  workflowId: verified.id,
                  previousSchedule: previousLabel,
                  previousVersion,
                  trigger: verified.trigger,
                  enabled: verified.enabled,
                  nextRunAt: verified.nextRunAt,
                  version: verified.version,
                },
              };
            }
            if (action === "delete") {
              const otherWorkflowIds = all.filter((w) => w.id !== wf.id).map((w) => w.id);
              workflowStudio.deleteWorkflow(wf.id);
              const remaining = verifyOverview();
              const stillThere = remaining.some((w) => w.id === wf.id);
              if (stillThere) return { ok: false, output: `Could not verify deletion of "${wf.name}".` };
              return { ok: true, output: `Deleted workflow "${wf.name}".`, data: { workflowId: wf.id, deleted: true, otherWorkflowIds } };
            }
            return { ok: false, output: `Unsupported workflow control action "${action}". Use workflow_inspect for last_run/why_failed.` };
          } catch (err) {
            return { ok: false, output: `Could not ${action} "${wf.name}": ${err.message}` };
          }
        },
      },
    );
  }

  return tools;
}

/**
 * Register flagship tools into the shared production tool map without
 * overwriting existing built-ins. Returns names registered or already present.
 */
export function registerFlagshipTools(services = {}) {
  const tools = buildFlagshipTools(services);
  const registered = [];
  for (const tool of tools) {
    if (TOOL_MAP.has(tool.name)) {
      if (tool.dangerous) DANGEROUS.add(tool.name);
      registered.push(tool.name);
      continue;
    }
    registerTool(tool, { dangerous: Boolean(tool.dangerous) });
    registered.push(tool.name);
  }
  return registered;
}
