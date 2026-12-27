/* public/workflows.js — Phase 5C: Teachable, Verified Personal Workflows UI.
 * Pure DOM builders (textContent only, zero innerHTML) for strict XSS safety.
 */
(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    overview: null,
    editingId: '',
    draftSteps: [],
    draftParams: [],
    activeRunWf: null,
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'disabled') node.disabled = Boolean(v);
      else if (k === 'checked') node.checked = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, String(v));
    }
    for (const child of (Array.isArray(children) ? children : [children])) {
      if (child == null) continue;
      node.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  function notice(text, kind = '') {
    const box = $('globalNotice');
    if (!text) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.className = `notice${kind ? ' ' + kind : ''}`;
    box.textContent = text;
  }

  async function api(path, options = {}) {
    const key = sessionStorage.getItem('quasnooze.key') || '';
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['content-type']) headers['content-type'] = 'application/json';
    if (key) headers['x-quasnooze-key'] = key;
    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function switchTab(name) {
    for (const t of ['list', 'builder', 'templates', 'history', 'approvals', 'recovery']) {
      const cap = t[0].toUpperCase() + t.slice(1);
      $(`tab${cap}`).classList.toggle('active', t === name);
      $(`tab${cap}`).setAttribute('aria-selected', String(t === name));
      $(`pane${cap}`).hidden = t !== name;
    }
  }

  function badgeClassFor(status) {
    if (status === 'VERIFIED' || status === 'READY') return 'ok';
    if (status === 'AWAITING_APPROVAL' || status === 'PAUSED' || status === 'PARTIALLY_COMPLETED' || status === 'COMPLETED_UNVERIFIED') return 'warn';
    if (status === 'FAILED' || status === 'RECOVERY_REQUIRED') return 'bad';
    return 'cyan';
  }

  function populateActionSelects() {
    const actions = state.overview?.actions || [];
    for (const id of ['addStepSelect', 'teachActionSelect']) {
      const sel = $(id);
      if (sel.options.length) continue;
      for (const a of actions) {
        sel.append(el('option', { value: a.id, text: `${a.label} (${a.permission})` }));
      }
    }
  }

  function renderKpis() {
    const ov = state.overview || { workflows: [], executions: [] };
    const wfs = ov.workflows || [];
    const execs = ov.executions || [];
    $('kpiTotal').textContent = String(wfs.length);
    $('kpiScheduled').textContent = String(wfs.filter((w) => w.enabled && w.trigger?.kind !== 'manual').length);
    $('kpiApprovals').textContent = String(execs.filter((e) => e.status === 'AWAITING_APPROVAL').length);
    $('kpiRecovery').textContent = String(execs.filter((e) => ['FAILED', 'RECOVERY_REQUIRED', 'PARTIALLY_COMPLETED'].includes(e.status)).length);
    $('kpiRuns').textContent = String(execs.length);
    $('togglePauseAllBtn').textContent = ov.schedulesPaused ? 'Resume all schedules' : 'Pause all schedules';
  }

  function renderWorkflows() {
    const grid = $('workflowsGrid');
    grid.replaceChildren();
    const q = $('wfSearch').value.trim().toLowerCase();
    const filter = $('wfFilter').value;
    let wfs = state.overview?.workflows || [];
    if (q) {
      wfs = wfs.filter((w) => `${w.name} ${w.description} ${(w.steps || []).map((s) => s.action).join(' ')}`.toLowerCase().includes(q));
    }
    if (filter === 'scheduled') wfs = wfs.filter((w) => w.enabled && w.trigger?.kind !== 'manual');
    else if (filter === 'disabled') wfs = wfs.filter((w) => !w.enabled);
    else if (filter === 'failed') wfs = wfs.filter((w) => ['FAILED', 'RECOVERY_REQUIRED', 'PARTIALLY_COMPLETED'].includes(w.status));
    else if (filter === 'imported') wfs = wfs.filter((w) => w.imported && !w.reviewed);

    if (!wfs.length) {
      grid.append(el('p', { class: 'muted', text: 'No matching workflows. Create one from a template or in Create & teach.' }));
      return;
    }

    for (const wf of wfs) {
      const moreMenu = el('details', { class: 'wf-more' }, [
        el('summary', { 'aria-label': `More actions for ${wf.name}`, text: 'More ▾' }),
        el('div', { class: 'wf-more-menu', role: 'group', 'aria-label': `Secondary actions for ${wf.name}` }, [
          el('button', { type: 'button', class: 'small', text: 'Duplicate', onclick: async () => {
            const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}/duplicate`, { method: 'POST' });
            state.overview = res.overview;
            renderAll();
          } }),
          el('button', { type: 'button', class: 'small', text: 'Export', onclick: async () => {
            const data = await api(`/api/workflows/${encodeURIComponent(wf.id)}/export`);
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = el('a', { href: url, download: `${wf.id}.workflow.json` });
            a.click();
            URL.revokeObjectURL(url);
          } }),
          wf.history?.length > 1 ? el('button', { type: 'button', class: 'small', text: 'Restore v' + (wf.version - 1), onclick: async () => {
            const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}/restore`, {
              method: 'POST',
              body: JSON.stringify({ version: wf.version - 1 }),
            });
            state.overview = res.overview;
            notice(`Restored "${wf.name}" to version ${wf.version - 1}.`, 'ok');
            renderAll();
          } }) : null,
          el('button', { type: 'button', class: 'small danger', 'aria-label': `Delete workflow ${wf.name}`, text: 'Delete', onclick: async () => {
            const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}`, { method: 'DELETE' });
            state.overview = res.overview;
            renderAll();
          } }),
        ]),
      ]);

      const actionsRow = el('div', { class: 'row' }, [
        el('button', { type: 'button', class: 'primary small', text: 'Run', onclick: () => openRunDialog(wf) }),
        el('button', { type: 'button', class: 'small', text: 'Edit', onclick: () => loadIntoBuilder(wf) }),
        el('button', { type: 'button', class: 'small', text: wf.enabled ? 'Pause' : 'Resume', onclick: async () => {
          try {
            const res = await api(`/api/workflows/${encodeURIComponent(wf.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ enabled: !wf.enabled, reviewed: true }),
            });
            state.overview = res.overview;
            renderAll();
          } catch (err) { notice(err.message, 'bad'); }
        } }),
        wf.lastExecution ? el('button', { type: 'button', class: 'small', text: 'Latest result', onclick: () => switchTab('history') }) : null,
        moreMenu,
      ]);

      const scheduleLabel = wf.trigger?.label || 'Manual';
      const tzNote = wf.trigger?.timezone ? ` (${wf.trigger.timezone})` : '';
      const nextNote = wf.nextRunAt ? wf.nextRunAt.slice(0, 16).replace('T', ' ') : (wf.enabled ? 'Manual only' : 'Paused');
      grid.append(el('div', { class: 'card' }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('strong', { text: wf.name }),
          el('div', { class: 'row' }, [
            el('span', { class: `badge ${badgeClassFor(wf.status)}`, text: wf.status }),
            el('span', { class: 'badge', text: `v${wf.version}` }),
          ]),
        ]),
        el('p', { class: 'muted', text: wf.description || 'No description.' }),
        el('div', { class: 'mono', text: `Schedule: ${scheduleLabel}${tzNote} · Steps: ${wf.steps?.length || 0} · ${wf.enabled ? 'Active' : 'Paused'}` }),
        el('div', { class: 'mono', text: `Permissions: ${(wf.permissions || []).join(', ') || 'none'}` }),
        el('div', { class: 'mono', text: `Next run: ${nextNote} · Last: ${wf.lastExecution ? `${wf.lastExecution.status}${wf.lastExecution.verified ? ' (verified)' : ''}` : 'never'}` }),
        wf.imported && !wf.reviewed ? el('div', { class: 'notice', text: 'Imported workflow: review steps & permissions before enabling.' }) : null,
        actionsRow,
      ]));
    }
  }

  function renderTemplates() {
    const grid = $('templatesGrid');
    grid.replaceChildren();
    for (const tpl of (state.overview?.templates || [])) {
      grid.append(el('div', { class: 'card' }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('strong', { text: tpl.name }),
          el('span', { class: 'badge cyan', text: `${tpl.steps.length} steps` }),
        ]),
        el('p', { class: 'muted', text: tpl.description }),
        el('div', { class: 'mono', text: `Trigger: ${tpl.trigger?.label || 'Manual'} · Params: ${(tpl.parameters || []).map((p) => p.name).join(', ') || 'none'}` }),
        el('div', { class: 'row' }, [
          el('button', { type: 'button', class: 'primary small', text: 'Use template', onclick: async () => {
            try {
              const res = await api('/api/workflows', {
                method: 'POST',
                body: JSON.stringify({
                  name: tpl.name,
                  description: tpl.description,
                  trigger: tpl.trigger,
                  parameters: tpl.parameters,
                  steps: tpl.steps,
                  enabled: false,
                }),
              });
              state.overview = res.overview;
              notice(`Created workflow "${res.workflow.name}" from template.`, 'ok');
              switchTab('list');
              renderAll();
            } catch (err) { notice(err.message, 'bad'); }
          } }),
          el('button', { type: 'button', class: 'small', text: 'Customize in builder', onclick: () => {
            loadIntoBuilder({ id: '', name: tpl.name, description: tpl.description, trigger: tpl.trigger, parameters: tpl.parameters, steps: tpl.steps });
          } }),
        ]),
      ]));
    }
  }

  function renderBuilderSteps() {
    const wrap = $('builderSteps');
    wrap.replaceChildren();
    $('stepCount').textContent = String(state.draftSteps.length);
    if (!state.draftSteps.length) {
      wrap.append(el('p', { class: 'muted', text: 'No steps yet — add steps above or draft from natural language.' }));
      return;
    }
    state.draftSteps.forEach((step, idx) => {
      wrap.append(el('div', { class: 'step-item' }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('div', { class: 'row' }, [
            el('span', { class: 'badge cyan', text: `${idx + 1}. ${step.action}` }),
            el('strong', { text: step.label || step.action }),
          ]),
          el('div', { class: 'row', style: 'gap:4px' }, [
            el('button', { type: 'button', class: 'small', text: '↑', disabled: idx === 0, onclick: () => {
              [state.draftSteps[idx - 1], state.draftSteps[idx]] = [state.draftSteps[idx], state.draftSteps[idx - 1]];
              renderBuilderSteps();
            } }),
            el('button', { type: 'button', class: 'small', text: '↓', disabled: idx === state.draftSteps.length - 1, onclick: () => {
              [state.draftSteps[idx + 1], state.draftSteps[idx]] = [state.draftSteps[idx], state.draftSteps[idx + 1]];
              renderBuilderSteps();
            } }),
            el('button', { type: 'button', class: 'small danger', text: 'Remove', onclick: () => {
              state.draftSteps.splice(idx, 1);
              renderBuilderSteps();
            } }),
          ]),
        ]),
        el('div', { class: 'mono', text: `args: ${JSON.stringify(step.args || {})}${step.when ? ` · when: ${step.when}` : ''}` }),
      ]));
    });
  }

  function loadIntoBuilder(wf) {
    state.editingId = wf.id || '';
    $('wfName').value = wf.name || '';
    $('wfDesc').value = wf.description || '';
    $('wfTrigger').value = wf.trigger?.label || 'Manual';
    state.draftSteps = structuredClone(wf.steps || []);
    state.draftParams = structuredClone(wf.parameters || []);
    renderBuilderSteps();
    switchTab('builder');
  }

  function renderExecutionCard(exec, { showApprove = false } = {}) {
    const stepLines = (exec.stepResults || []).map((r) => `• [${r.status}] ${r.label}${r.evidence ? ' — ' + r.evidence : ''}${r.error ? ' — ERROR: ' + r.error : ''}`).join('\n');
    const summaryStep = (exec.stepResults || []).find((r) => r.data?.text);
    return el('div', { class: 'card' }, [
      el('div', { class: 'row', style: 'justify-content:space-between' }, [
        el('div', { class: 'row' }, [
          el('strong', { text: exec.workflowName }),
          el('span', { class: `badge ${badgeClassFor(exec.status)}`, text: exec.verified ? `${exec.status} (verified)` : exec.status }),
          el('span', { class: 'mono', text: `v${exec.workflowVersion} · ${exec.executionId}` }),
        ]),
        showApprove ? el('button', { type: 'button', class: 'primary small', text: 'Approve & resume', onclick: async () => {
          try {
            const res = await api(`/api/workflows/${encodeURIComponent(exec.workflowId)}/run`, {
              method: 'POST',
              body: JSON.stringify({ approved: true, resumeExecutionId: exec.executionId }),
            });
            state.overview = res.overview;
            notice(`Resumed execution ${res.execution.executionId}: ${res.execution.status}.`, res.execution.verified ? 'ok' : '');
            renderAll();
          } catch (err) { notice(err.message, 'bad'); }
        } }) : null,
      ]),
      el('div', { class: 'mono', text: `Started: ${exec.startedAt?.slice(0, 19).replace('T', ' ')} · Trigger: ${exec.triggerSource}` }),
      stepLines ? el('pre', { text: stepLines }) : null,
      exec.driftIssues?.length ? el('div', { class: 'notice bad', text: exec.driftIssues.map((d) => d.message).join(' | ') }) : null,
      summaryStep ? el('pre', { text: summaryStep.data.text }) : null,
      exec.undoBatchId ? el('a', { class: 'badge cyan', href: '/organize.html', text: `Undo available in File Organizer (${exec.undoBatchId})` }) : null,
    ]);
  }

  function renderHistories() {
    const execs = state.overview?.executions || [];
    const hList = $('historyList');
    hList.replaceChildren();
    if (!execs.length) hList.append(el('p', { class: 'muted', text: 'No executions recorded yet.' }));
    else execs.forEach((e) => hList.append(renderExecutionCard(e)));

    const aList = $('approvalsList');
    aList.replaceChildren();
    const awaiting = execs.filter((e) => e.status === 'AWAITING_APPROVAL');
    if (!awaiting.length) aList.append(el('p', { class: 'muted', text: 'No workflows currently awaiting approval.' }));
    else awaiting.forEach((e) => aList.append(renderExecutionCard(e, { showApprove: true })));

    const rList = $('recoveryList');
    rList.replaceChildren();
    const rec = execs.filter((e) => ['FAILED', 'RECOVERY_REQUIRED', 'PARTIALLY_COMPLETED'].includes(e.status));
    if (!rec.length) rList.append(el('p', { class: 'muted', text: 'No recovery actions pending.' }));
    else rec.forEach((e) => rList.append(renderExecutionCard(e)));
  }

  function openRunDialog(wf) {
    state.activeRunWf = wf;
    $('runDialogTitle').textContent = `Run: ${wf.name}`;
    $('runDialogPerms').textContent = `Required permissions: ${(wf.permissions || []).join(', ') || 'none'}`;
    $('runApproveCheck').checked = false;
    $('runOutput').hidden = true;
    const wrap = $('runParamsWrap');
    wrap.replaceChildren();
    for (const p of (wf.parameters || [])) {
      const inp = el('input', { type: p.type === 'number' ? 'number' : 'text', 'data-param': p.name, value: String(p.defaultValue ?? '') });
      wrap.append(el('div', {}, [el('label', { class: 'muted', text: `${p.label || p.name} (${p.type}${p.required ? ', required' : ''})` }), inp]));
    }
    $('runDialog').showModal();
  }

  function collectRunParams() {
    const out = {};
    for (const inp of $('runParamsWrap').querySelectorAll('input[data-param]')) {
      out[inp.dataset.param] = inp.value;
    }
    return out;
  }

  function renderTeaching() {
    const ts = state.overview?.teachingSession;
    $('startTeachBtn').disabled = Boolean(ts?.active);
    $('stopTeachBtn').disabled = !ts?.active;
    $('teachControls').hidden = !ts?.active;
    $('teachLog').textContent = ts?.active
      ? `Recording "${ts.name}": ${(ts.actions || []).length} action(s) captured.`
      : 'Teaching session inactive.';
  }

  function renderAll() {
    populateActionSelects();
    renderKpis();
    renderWorkflows();
    renderTemplates();
    renderBuilderSteps();
    renderHistories();
    renderTeaching();
  }

  async function refresh() {
    state.overview = await api('/api/workflows');
    renderAll();
  }

  // Tabs & controls
  for (const btn of document.querySelectorAll('.tab[data-tab]')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }
  $('wfSearch').addEventListener('input', renderWorkflows);
  $('wfFilter').addEventListener('change', renderWorkflows);

  $('togglePauseAllBtn').addEventListener('click', async () => {
    const nextPaused = !state.overview?.schedulesPaused;
    const res = await api('/api/workflows/schedules/control', { method: 'POST', body: JSON.stringify({ paused: nextPaused }) });
    state.overview = res.overview;
    notice(nextPaused ? 'All workflow schedules paused.' : 'Workflow schedules resumed.', 'ok');
    renderAll();
  });
  $('emergencyStopBtn').addEventListener('click', async () => {
    const res = await api('/api/workflows/schedules/control', { method: 'POST', body: JSON.stringify({ action: 'emergency_stop' }) });
    state.overview = res.overview;
    notice(`Emergency stop complete (${res.stoppedRuns} active run(s) stopped, all schedules paused).`, 'bad');
    renderAll();
  });

  $('parseNlBtn').addEventListener('click', async () => {
    const reqText = $('nlWfInput').value.trim();
    const res = await api('/api/workflows/parse', { method: 'POST', body: JSON.stringify({ request: reqText }) });
    if (res.needsClarification) { notice(res.question, ''); return; }
    loadIntoBuilder(res.draft);
    notice('Draft workflow generated from natural language — review and click Save workflow.', 'ok');
  });

  $('addStepBtn').addEventListener('click', () => {
    const action = $('addStepSelect').value;
    const meta = (state.overview?.actions || []).find((a) => a.id === action);
    state.draftSteps.push({ id: `s${Date.now().toString(36)}`, action, label: meta?.label || action, args: {} });
    renderBuilderSteps();
  });
  $('clearBuilderBtn').addEventListener('click', () => {
    state.editingId = '';
    $('wfName').value = '';
    $('wfDesc').value = '';
    $('wfTrigger').value = 'Manual';
    state.draftSteps = [];
    state.draftParams = [];
    renderBuilderSteps();
  });
  $('saveWfBtn').addEventListener('click', async () => {
    try {
      const payload = {
        name: $('wfName').value.trim(),
        description: $('wfDesc').value.trim(),
        trigger: $('wfTrigger').value.trim() || 'Manual',
        parameters: state.draftParams,
        steps: state.draftSteps,
      };
      const res = state.editingId
        ? await api(`/api/workflows/${encodeURIComponent(state.editingId)}`, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/api/workflows', { method: 'POST', body: JSON.stringify(payload) });
      state.overview = res.overview;
      state.editingId = '';
      notice(`Saved workflow "${res.workflow.name}" (v${res.workflow.version}).`, 'ok');
      switchTab('list');
      renderAll();
    } catch (err) { notice(err.message, 'bad'); }
  });

  $('startTeachBtn').addEventListener('click', async () => {
    const res = await api('/api/workflows/teach/start', { method: 'POST', body: JSON.stringify({ name: $('teachName').value.trim() || 'Taught workflow' }) });
    state.overview.teachingSession = res.session;
    renderTeaching();
  });
  $('recordTeachBtn').addEventListener('click', async () => {
    const action = $('teachActionSelect').value;
    const res = await api('/api/workflows/teach/record', { method: 'POST', body: JSON.stringify({ action }) });
    state.overview.teachingSession = res.session;
    renderTeaching();
  });
  $('stopTeachBtn').addEventListener('click', async () => {
    const res = await api('/api/workflows/teach/stop', { method: 'POST', body: JSON.stringify({ save: true }) });
    state.overview = res.overview;
    if (res.workflow) notice(`Saved taught workflow "${res.workflow.name}" (disabled until reviewed).`, 'ok');
    renderAll();
  });

  $('closeRunDialog').addEventListener('click', () => $('runDialog').close());
  $('runPreviewBtn').addEventListener('click', async () => {
    if (!state.activeRunWf) return;
    try {
      const res = await api(`/api/workflows/${encodeURIComponent(state.activeRunWf.id)}/run`, {
        method: 'POST',
        body: JSON.stringify({ params: collectRunParams(), dryRun: true }),
      });
      $('runOutput').hidden = false;
      $('runOutput').textContent = JSON.stringify(res.execution, null, 2);
    } catch (err) { notice(err.message, 'bad'); }
  });
  $('runExecuteBtn').addEventListener('click', async () => {
    if (!state.activeRunWf) return;
    try {
      const res = await api(`/api/workflows/${encodeURIComponent(state.activeRunWf.id)}/run`, {
        method: 'POST',
        body: JSON.stringify({ params: collectRunParams(), approved: $('runApproveCheck').checked }),
      });
      state.overview = res.overview;
      $('runOutput').hidden = false;
      $('runOutput').textContent = JSON.stringify(res.execution, null, 2);
      notice(`Execution ${res.execution.executionId}: ${res.execution.status}${res.execution.verified ? ' (verified)' : ''}.`, res.execution.verified ? 'ok' : '');
      renderAll();
    } catch (err) { notice(err.message, 'bad'); }
  });

  $('importWfBtn').addEventListener('click', () => $('importDialog').showModal());
  $('closeImportDialog').addEventListener('click', () => $('importDialog').close());
  $('confirmImportBtn').addEventListener('click', async () => {
    try {
      const parsed = JSON.parse($('importJsonText').value);
      const res = await api('/api/workflows/import', { method: 'POST', body: JSON.stringify(parsed) });
      state.overview = res.overview;
      $('importDialog').close();
      notice(`Imported "${res.workflow.name}" (disabled pending review).`, 'ok');
      renderAll();
    } catch (err) { notice(err.message, 'bad'); }
  });

  refresh().catch((err) => notice(err.message, 'bad'));
})();
