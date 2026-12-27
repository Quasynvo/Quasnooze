/* public/beta.js — Phase 8 Beta Readiness, Guided Demo, Local Feedback & Metrics UI.
 * Strict DOM builders (createElement + textContent, zero innerHTML) and zero external URLs.
 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "hidden") node.hidden = Boolean(v);
      else if (k === "disabled") node.disabled = Boolean(v);
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, String(v));
    }
    for (const c of (Array.isArray(children) ? children : [children])) {
      if (c == null) continue;
      node.append(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return node;
  }

  function showNotice(id, text) {
    const box = $(id);
    if (!box) return;
    box.textContent = text;
    box.hidden = !text;
  }

  async function api(path, options = {}) {
    const key = sessionStorage.getItem("pinch.desktop.key") || localStorage.getItem("pinch.key") || "";
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers["content-type"]) headers["content-type"] = "application/json";
    if (key) headers["x-quasnooze-key"] = key;
    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    return data;
  }

  function downloadJson(filename, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ── 1. Readiness ── */
  async function loadReadiness() {
    try {
      const data = await api("/api/beta/readiness");
      $("readinessSummary").textContent = data.summary || "";
      const grid = $("readinessItems");
      grid.replaceChildren();
      for (const item of data.items || []) {
        const kids = [
          el("div", { class: "row" }, [
            el("strong", { text: item.label }),
            el("span", { class: "spacer" }),
            el("span", { class: `badge ${item.ok ? "ok" : "warn"}`, text: item.ok ? "Ready" : "Attention" }),
          ]),
          el("p", { text: item.detail }),
        ];
        if (!item.ok && item.fix) kids.push(el("p", { text: `Next step: ${item.fix}` }));
        grid.append(el("div", { class: "tile" }, kids));
      }
      const noModel = $("noModelList");
      noModel.replaceChildren(...(data.worksWithoutModel || []).map((t) => el("li", { text: t })));

      const perms = $("permissionsList");
      const entries = Object.entries(data.permissions || {}).map(([k, v]) => `${k}: ${v ? "enabled" : "off"}`);
      entries.push(`local-only voice: ${data.privacy?.localOnly !== false ? "on" : "off"}`);
      entries.push("telemetry: always off");
      perms.replaceChildren(...entries.map((t) => el("li", { text: t })));

      $("readinessTech").textContent = JSON.stringify(data.technical || {}, null, 2);
    } catch (err) {
      $("readinessSummary").textContent = `Could not check readiness: ${err.message}`;
    }
  }

  /* ── 2. Guided Demonstration ── */
  function renderDemo(data) {
    const stepsWrap = $("demoSteps");
    stepsWrap.replaceChildren();
    const completed = data.state?.completedSteps || {};
    for (const s of data.steps || []) {
      const done = Boolean(completed[s.id]);
      const badge = el("span", { class: `badge ${done ? "ok" : ""}`, text: done ? "Verified" : "Pending" });
      const btn = el("button", {
        type: "button",
        text: done ? "Run again" : "Run step",
        onclick: async () => {
          try {
            showNotice("demoNotice", `Running [DEMO] step: ${s.title}…`);
            const res = await api("/api/beta/demo", { method: "POST", body: JSON.stringify({ action: "step", stepId: s.id }) });
            $("demoReceiptWrap").hidden = false;
            $("demoReceiptWrap").open = true;
            $("demoReceipt").textContent = JSON.stringify(res.receipt, null, 2);
            showNotice("demoNotice", res.ok ? `Verified [DEMO] step: ${s.title}` : `Step finished with warning: ${s.title}`);
            await loadDemo();
            await loadMetrics();
          } catch (err) {
            showNotice("demoNotice", `Demo step failed: ${err.message}`);
          }
        },
      });
      stepsWrap.append(el("div", { class: "step-row" }, [
        el("div", {}, [el("strong", { text: `[DEMO] ${s.title}` })]),
        el("div", { class: "row" }, [badge, btn]),
      ]));
    }
  }

  async function loadDemo() {
    try {
      const data = await api("/api/beta/demo");
      renderDemo(data);
    } catch (err) {
      showNotice("demoNotice", `Could not load demo status: ${err.message}`);
    }
  }

  /* ── 3. Local-first Feedback ── */
  async function loadFeedback() {
    try {
      const data = await api("/api/beta/feedback");
      const sel = $("fbCategory");
      if (!sel.options.length) {
        for (const cat of data.categories || []) {
          sel.append(el("option", { value: cat.id, text: cat.label }));
        }
      }
      $("excludedList").textContent = (data.excludedByDefault || []).join(" · ");
      const wrap = $("feedbackEntries");
      wrap.replaceChildren();
      for (const entry of (data.entries || []).slice().reverse()) {
        wrap.append(el("div", { class: "step-row" }, [
          el("div", {}, [
            el("strong", { text: `${entry.category} · ${entry.createdAt.slice(0, 16).replace("T", " ")}` }),
            el("p", { text: entry.steps }),
          ]),
          el("button", {
            type: "button",
            text: "Delete",
            onclick: async () => {
              await api(`/api/beta/feedback?id=${encodeURIComponent(entry.id)}`, { method: "DELETE" });
              await loadFeedback();
            },
          }),
        ]));
      }
    } catch (err) {
      showNotice("feedbackNotice", `Could not load feedback: ${err.message}`);
    }
  }

  async function fetchExportPackage() {
    return api("/api/beta/feedback/export", {
      method: "POST",
      body: JSON.stringify({ includeDiagnostics: $("fbIncludeDiag").checked }),
    });
  }

  /* ── 4. Privacy-preserving Local Metrics ── */
  let currentMetrics = null;
  async function loadMetrics() {
    try {
      const m = await api("/api/beta/metrics");
      currentMetrics = m;
      $("toggleMetricsBtn").textContent = m.enabled ? "Disable local metrics" : "Enable local metrics";
      const kpis = [
        ["Status", m.enabled ? "Enabled (local)" : "Disabled"],
        ["Tasks completed", String(m.tasksCompleted)],
        ["Completion rate", m.taskCompletionRate === null ? "Not measured" : `${m.taskCompletionRate}%`],
        ["Verified ops", String(m.operationsVerified)],
        ["Failed ops", String(m.operationsFailed)],
        ["Cancelled ops", String(m.operationsCancelled)],
        ["Recovery successes", String(m.recoverySuccesses)],
        ["Repeat usage days", String(m.repeatUsageDays)],
        ["Median response", m.responseLatency?.medianMs === null ? "Not measured" : `${m.responseLatency.medianMs} ms`],
        ["First task time", m.firstSuccessfulTaskMs === null ? "Not measured" : `${Math.round(m.firstSuccessfulTaskMs / 1000)} s`],
      ];
      $("metricsGrid").replaceChildren(...kpis.map(([k, v]) => el("div", { class: "kpi" }, [
        el("div", { class: "k", text: k }),
        el("div", { class: "v", text: v }),
      ])));
      $("metricsRaw").textContent = JSON.stringify(m, null, 2);
    } catch (err) {
      showNotice("metricsNotice", `Could not load metrics: ${err.message}`);
    }
  }

  /* ── Wiring ── */
  $("refreshReadinessBtn").addEventListener("click", loadReadiness);

  $("startDemoBtn").addEventListener("click", async () => {
    try {
      await api("/api/beta/demo", { method: "POST", body: JSON.stringify({ action: "restart" }) });
      showNotice("demoNotice", "Disposable [DEMO] sandbox initialized with 4 sample files.");
      await loadDemo();
    } catch (err) {
      showNotice("demoNotice", `Could not start demo: ${err.message}`);
    }
  });

  $("removeDemoBtn").addEventListener("click", async () => {
    try {
      await api("/api/beta/demo", { method: "DELETE" });
      $("demoReceiptWrap").hidden = true;
      showNotice("demoNotice", "All disposable [DEMO] files and tracked items removed.");
      await loadDemo();
    } catch (err) {
      showNotice("demoNotice", `Could not remove demo: ${err.message}`);
    }
  });

  /* ── 2B. Connected Flagship Demo (Phase 9H) ── */
  let pendingFlagshipPlanId = null;
  $("flagshipProposeBtn").addEventListener("click", async () => {
    try {
      const state = await api("/api/beta/flagship-demo", { method: "POST", body: JSON.stringify({ action: "propose" }) });
      pendingFlagshipPlanId = state.executionId || state.planId || null;
      $("flagshipApproveBtn").disabled = !pendingFlagshipPlanId;
      $("flagshipUndoBtn").disabled = true;
      $("flagshipDetails").hidden = false;
      $("flagshipDetails").open = true;
      $("flagshipOutput").textContent = JSON.stringify({
        stage: state.stage,
        workflowId: state.workflowId,
        permissions: state.permissions,
        aiSummaryStatus: state.aiSummaryStatus,
        productionServicesUsed: state.productionServicesUsed,
        compareEvidence: state.compareEvidence,
        planEvidence: state.planEvidence,
        stepResults: state.stepResults,
      }, null, 2);
      showNotice("flagshipNotice", `Real workflow paused at approval gate (${state.planEvidence || "preview ready"}). No files moved yet — click "Approve & organize" to resume.`);
    } catch (err) {
      showNotice("flagshipNotice", `Flagship propose failed: ${err.message}`);
    }
  });

  $("flagshipApproveBtn").addEventListener("click", async () => {
    if (!pendingFlagshipPlanId) return;
    try {
      const state = await api("/api/beta/flagship-demo", {
        method: "POST",
        body: JSON.stringify({ action: "execute", planId: pendingFlagshipPlanId, approved: true }),
      });
      pendingFlagshipPlanId = null;
      $("flagshipApproveBtn").disabled = true;
      $("flagshipUndoBtn").disabled = !state.undoBatchId;
      $("flagshipDetails").hidden = false;
      $("flagshipDetails").open = true;
      $("flagshipOutput").textContent = JSON.stringify(state.report, null, 2);
      showNotice("flagshipNotice", state.report?.allVerified
        ? `Workflow ${state.report.workflowId} verified (${state.report.status}) via production Document Library, File Organizer & Transaction Journal. Report SHA-256 verified.`
        : "Execution finished with warnings — inspect report below.");
    } catch (err) {
      showNotice("flagshipNotice", `Flagship execute failed: ${err.message}`);
    }
  });

  $("flagshipUndoBtn").addEventListener("click", async () => {
    try {
      const res = await api("/api/beta/flagship-demo", { method: "POST", body: JSON.stringify({ action: "undo" }) });
      $("flagshipUndoBtn").disabled = true;
      $("flagshipDetails").hidden = false;
      $("flagshipDetails").open = true;
      $("flagshipOutput").textContent = JSON.stringify(res.undone, null, 2);
      showNotice("flagshipNotice", "All eligible file moves undone via production File Organizer journal.");
    } catch (err) {
      showNotice("flagshipNotice", `Flagship undo failed: ${err.message}`);
    }
  });

  $("flagshipCleanupBtn").addEventListener("click", async () => {
    try {
      await api("/api/beta/flagship-demo", { method: "DELETE" });
      pendingFlagshipPlanId = null;
      $("flagshipApproveBtn").disabled = true;
      $("flagshipUndoBtn").disabled = true;
      $("flagshipDetails").hidden = true;
      showNotice("flagshipNotice", "Flagship [DEMO] sandbox, folder registrations, and workflow removed.");
    } catch (err) {
      showNotice("flagshipNotice", `Flagship cleanup failed: ${err.message}`);
    }
  });

  const stepsEl = $("fbSteps");
  const stepsCountEl = $("fbStepsCount");

  function updateStepsCount() {
    const max = stepsEl.maxLength;
    const len = stepsEl.value.length;
    stepsCountEl.textContent = `${len} / ${max} characters`;
  }

  stepsEl.addEventListener("input", updateStepsCount);
  updateStepsCount();

  $("feedbackForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/beta/feedback", {
        method: "POST",
        body: JSON.stringify({
          category: $("fbCategory").value,
          steps: $("fbSteps").value,
          expected: $("fbExpected").value,
          includeDiagnostics: $("fbIncludeDiag").checked,
        }),
      });
      stepsEl.value = "";
      updateStepsCount();
      $("fbExpected").value = "";
      showNotice("feedbackNotice", "Saved locally in data/beta-feedback.json. Nothing was uploaded.");
      await loadFeedback();
    } catch (err) {
      showNotice("feedbackNotice", err.message);
    }
  });

  $("previewExportBtn").addEventListener("click", async () => {
    try {
      const pkg = await fetchExportPackage();
      $("exportPreviewWrap").hidden = false;
      $("exportPreviewWrap").open = true;
      $("exportPreview").textContent = JSON.stringify(pkg, null, 2);
      showNotice("feedbackNotice", "Preview ready below. Review every field before sharing.");
    } catch (err) {
      showNotice("feedbackNotice", err.message);
    }
  });

  $("downloadExportBtn").addEventListener("click", async () => {
    try {
      const pkg = await fetchExportPackage();
      downloadJson("quasnooze-beta-feedback-export.json", pkg);
      showNotice("feedbackNotice", "Downloaded redacted JSON export locally.");
    } catch (err) {
      showNotice("feedbackNotice", err.message);
    }
  });

  $("toggleMetricsBtn").addEventListener("click", async () => {
    const next = !(currentMetrics && currentMetrics.enabled);
    await api("/api/beta/metrics", { method: "POST", body: JSON.stringify({ enabled: next }) });
    showNotice("metricsNotice", next ? "Opt-in local metrics enabled." : "Local metrics disabled.");
    await loadMetrics();
  });

  $("exportMetricsBtn").addEventListener("click", () => {
    if (currentMetrics) downloadJson("quasnooze-beta-metrics.json", currentMetrics);
  });

  $("clearMetricsBtn").addEventListener("click", async () => {
    await api("/api/beta/metrics", { method: "DELETE" });
    showNotice("metricsNotice", "Local metrics cleared.");
    await loadMetrics();
  });

  loadReadiness();
  loadDemo();
  loadFeedback();
  loadMetrics();
})();
