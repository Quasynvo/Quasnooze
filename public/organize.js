/* public/organize.js — Phase 5B: Reversible Intelligent File Organization UI.
 * Pure DOM builders (textContent only, zero innerHTML) for strict XSS safety.
 */
(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    overview: null,
    selectedFolderId: '',
    lastScan: null,
    currentPlan: null,
    selectedOpIds: new Set(),
    overrides: {},
    pendingUndoBatchId: '',
    pendingUndoOpIds: new Set(),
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

  function fmtBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
    return `${(n / 1024 ** 3).toFixed(2)} GB`;
  }

  function setNotice(id, text, kind = '') {
    const box = $(id);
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
    for (const t of ['preview', 'duplicates', 'stale', 'history']) {
      const cap = t[0].toUpperCase() + t.slice(1);
      const tab = $(`tab${cap}`);
      const pane = $(`pane${cap}`);
      const active = t === name;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      pane.hidden = !active;
    }
  }

  function renderFolders() {
    const list = $('foldersList');
    list.replaceChildren();
    const folders = state.overview?.folders || [];
    if (!folders.length) {
      list.append(el('p', { class: 'muted', text: 'No approved folders yet.' }));
      $('activeFolderBadge').textContent = 'No folder selected';
      return;
    }
    if (!state.selectedFolderId || !folders.some((f) => f.id === state.selectedFolderId)) {
      state.selectedFolderId = folders[0].id;
    }
    const active = folders.find((f) => f.id === state.selectedFolderId);
    $('activeFolderBadge').textContent = active ? active.label : 'No folder selected';

    for (const f of folders) {
      const isSelected = f.id === state.selectedFolderId;
      const card = el('div', { class: `folder-card${isSelected ? ' active' : ''}` }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('strong', { text: f.label }),
          el('div', { class: 'row', style: 'gap:4px' }, [
            el('button', { type: 'button', class: 'small', text: isSelected ? 'Selected' : 'Select', onclick: () => {
              state.selectedFolderId = f.id;
              renderFolders();
              scanSelectedFolder();
            } }),
            el('button', { type: 'button', class: 'small danger', text: 'Remove', onclick: async () => {
              try {
                const res = await api(`/api/organize/folders?id=${encodeURIComponent(f.id)}`, { method: 'DELETE' });
                state.overview = res.overview;
                if (state.selectedFolderId === f.id) state.selectedFolderId = '';
                renderAll();
              } catch (err) {
                setNotice('folderFeedback', err.message, 'bad');
              }
            } }),
          ]),
        ]),
        el('div', { class: 'folder-path', text: f.path }),
      ]);
      list.append(card);
    }
  }

  function renderStrategies() {
    const sel = $('strategySelect');
    if (sel.options.length) return;
    for (const s of (state.overview?.strategies || [])) {
      sel.append(el('option', { value: s.id, text: `${s.label} — ${s.description.slice(0, 48)}` }));
    }
  }

  function renderRecovery() {
    const issues = state.overview?.recoveryIssues || [];
    $('recoveryPanel').hidden = !issues.length;
    $('recoveryCount').textContent = String(issues.length);
    const list = $('recoveryList');
    list.replaceChildren();
    for (const item of issues) {
      const tone = item.status === 'confirmed_applied' || item.status === 'confirmed_restored'
        ? 'ok'
        : (item.status === 'verification_failed' || item.status === 'conflicting_filesystem_state' ? 'bad' : 'warn');
      list.append(el('div', { class: 'dup-card' }, [
        el('div', { class: `badge ${tone}`, text: item.status }),
        el('div', { class: 'mono', text: `${item.source || '—'} -> ${item.destination || '—'}` }),
        el('p', { class: 'muted', text: item.instructions }),
        item.evidence ? el('div', { class: 'mono', text: `evidence: ${item.evidence}` }) : null,
      ]));
    }
  }

  function renderScanStats() {
    const s = state.lastScan;
    if (!s) return;
    $('kpiFiles').textContent = String(s.fileCount);
    $('kpiSize').textContent = fmtBytes(s.totalBytes);
    $('kpiDuplicates').textContent = s.duplicates ? fmtBytes(s.duplicates.recoverableBytes) : '—';
    $('kpiStale').textContent = String((s.staleFiles || []).length);

    const bars = $('typeBars');
    bars.replaceChildren();
    const entries = Object.entries(s.categoryCounts || {}).sort((a, b) => b[1] - a[1]);
    $('typeDistPanel').hidden = !entries.length;
    const max = entries[0]?.[1] || 1;
    for (const [cat, count] of entries.slice(0, 10)) {
      const pct = Math.max(4, Math.round((count / max) * 100));
      bars.append(el('div', { class: 'bar-row' }, [
        el('span', { text: cat }),
        el('div', { class: 'bar-track' }, [el('div', { class: 'bar-fill', style: `width:${pct}%` })]),
        el('span', { class: 'mono', text: String(count) }),
      ]));
    }

    renderDuplicates(s.duplicates);
    renderStale(s.staleFiles || []);
  }

  function renderDuplicates(dups) {
    const box = $('duplicatesBody');
    box.replaceChildren();
    if (!dups) {
      box.append(el('p', { class: 'muted', text: 'Duplicate analysis not run yet.' }));
      return;
    }
    box.append(el('div', { class: 'notice ok', text: `Potential recoverable space: ${fmtBytes(dups.recoverableBytes)} (${dups.hardlinkAliases} hardlink alias(es) excluded from double-counting). ${dups.note}` }));

    if (!dups.identicalGroups.length && !dups.nameCollisions.length && !dups.versionFamilies.length && !dups.nearDuplicates.length) {
      box.append(el('p', { class: 'muted', text: 'No duplicates, name collisions, or version families found.' }));
      return;
    }

    for (const g of dups.identicalGroups) {
      box.append(el('div', { class: 'dup-card' }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('span', { class: 'badge warn', text: `Identical content · ${g.count} copies · ${fmtBytes(g.recoverableBytes)} recoverable` }),
          el('span', { class: 'mono', text: g.sha256.slice(0, 12) }),
        ]),
        ...g.files.map((f) => el('div', { class: 'mono', text: `• ${f.relPath} (${fmtBytes(g.size)})` })),
      ]));
    }
    for (const c of dups.nameCollisions) {
      box.append(el('div', { class: 'dup-card' }, [
        el('span', { class: 'badge bad', text: `Same filename, different content: ${c.name}` }),
        ...c.files.map((f) => el('div', { class: 'mono', text: `• ${f.relPath} (${fmtBytes(f.size)})` })),
      ]));
    }
    for (const vf of dups.versionFamilies) {
      box.append(el('div', { class: 'dup-card' }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('span', { class: 'badge cyan', text: `Version family: ${vf.family} (${vf.count} versions)` }),
          vf.files.length >= 2 ? el('button', { type: 'button', class: 'small', text: 'Compare latest 2', onclick: () => openCompare(vf.files[0].path, vf.files[1].path) }) : null,
        ]),
        ...vf.files.map((f) => el('div', { class: 'mono', text: `• ${f.relPath} (${fmtBytes(f.size)})` })),
      ]));
    }
    for (const nd of dups.nearDuplicates.slice(0, 20)) {
      box.append(el('div', { class: 'dup-card' }, [
        el('span', { class: 'badge', text: 'Near-duplicate (manual review)' }),
        el('p', { class: 'muted', text: nd.reason }),
        ...nd.files.map((f) => el('div', { class: 'mono', text: `• ${f.relPath} (${fmtBytes(f.size)})` })),
      ]));
    }
  }

  async function openCompare(leftPath, rightPath) {
    try {
      const data = await api('/api/documents/compare', {
        method: 'POST',
        body: JSON.stringify({ leftPath, rightPath }),
      });
      const lines = [
        `LEFT:  ${leftPath}`,
        `RIGHT: ${rightPath}`,
        `Added lines: ${data.addedCount} · Removed lines: ${data.removedCount}`,
        '',
        ...(data.diff || []).slice(0, 120).map((d) => `${d.type === 'added' ? '+' : d.type === 'removed' ? '-' : ' '} ${d.text}`),
      ];
      $('compareContent').textContent = lines.join('\n');
      $('compareDialog').showModal();
    } catch (err) {
      $('compareContent').textContent = `Compare unavailable (ensure folder is also added in Documents): ${err.message}`;
      $('compareDialog').showModal();
    }
  }

  function renderStale(files) {
    const body = $('staleBody');
    body.replaceChildren();
    if (!files.length) {
      body.append(el('tr', {}, [el('td', { colspan: '4', class: 'muted', text: 'No inactive files found for this threshold.' })]));
      return;
    }
    for (const f of files) {
      body.append(el('tr', {}, [
        el('td', { text: f.name }),
        el('td', { class: 'mono', text: f.relPath }),
        el('td', { text: fmtBytes(f.size) }),
        el('td', { class: 'mono', text: f.modifiedAt.slice(0, 10) }),
      ]));
    }
  }

  function updateApproveButton() {
    const count = state.selectedOpIds.size;
    $('approveBtn').textContent = `Approve & apply selected (${count})`;
    $('approveBtn').disabled = !state.currentPlan || count === 0;
    $('cancelPlanBtn').disabled = !state.currentPlan;
  }

  function renderPlan() {
    const body = $('previewBody');
    body.replaceChildren();
    const plan = state.currentPlan;
    if (!plan) {
      $('planMeta').textContent = 'No plan generated yet.';
      body.append(el('tr', {}, [el('td', { colspan: '6', class: 'muted', text: 'Approve a folder and click “Preview plan” to inspect exact changes before anything moves.' })]));
      updateApproveButton();
      return;
    }
    $('planMeta').textContent = `${plan.operations.length} proposed · ${plan.stats.conflictCount} conflict(s) · ${plan.stats.needsReviewCount} needs review · planHash ${plan.planHash.slice(0, 10)}`;

    if (!plan.operations.length) {
      body.append(el('tr', {}, [el('td', { colspan: '6', class: 'muted', text: 'Folder is already organized for this strategy (0 moves needed).' })]));
      updateApproveButton();
      return;
    }

    for (const op of plan.operations) {
      const checked = state.selectedOpIds.has(op.opId);
      const cb = el('input', {
        type: 'checkbox',
        'aria-label': `Select ${op.currentName}`,
        checked,
        onchange: (e) => {
          if (e.target.checked) state.selectedOpIds.add(op.opId);
          else state.selectedOpIds.delete(op.opId);
          updateApproveButton();
        },
      });
      const destInput = el('input', {
        type: 'text',
        class: 'dest-input',
        value: state.overrides[op.opId] || op.proposedRelPath,
        'aria-label': `Destination for ${op.currentName}`,
        onchange: (e) => { state.overrides[op.opId] = e.target.value; },
      });
      const badgeClass = op.conflictStatus === 'conflict_exists' ? 'bad' : op.category === 'Needs Review' ? 'warn' : 'ok';
      const badgeText = op.conflictStatus === 'conflict_exists'
        ? 'Conflict (skip)'
        : op.conflictStatus === 'auto_renamed'
          ? 'Auto-suffix'
          : op.reversibility === 'full' ? 'Reversible' : 'Limited';

      body.append(el('tr', {}, [
        el('td', {}, [cb]),
        el('td', {}, [
          el('div', { text: op.currentName }),
          el('div', { class: 'badge', text: op.category }),
        ]),
        el('td', {}, [destInput]),
        el('td', { class: 'mono', text: fmtBytes(op.size) }),
        el('td', { class: 'muted', text: op.conflictReason || op.reason }),
        el('td', {}, [el('span', { class: `badge ${badgeClass}`, text: badgeText })]),
      ]));
    }
    updateApproveButton();
  }

  function renderHistory() {
    const batches = state.overview?.batches || [];
    $('kpiBatches').textContent = String(batches.length);
    const list = $('historyList');
    list.replaceChildren();
    if (!batches.length) {
      list.append(el('p', { class: 'muted', text: 'No organization batches recorded yet.' }));
      return;
    }
    for (const b of batches) {
      const badgeCls = b.status === 'completed' ? 'ok' : b.status === 'partial' ? 'warn' : '';
      const actions = el('div', { class: 'row' }, [
        el('button', { type: 'button', class: 'small', text: 'Preview undo', onclick: () => openUndoPreview(b.batchId) }),
        b.counts.failed > 0 ? el('button', { type: 'button', class: 'small', text: 'Retry failed', onclick: async () => {
          const r = await api('/api/organize/retry', { method: 'POST', body: JSON.stringify({ batchId: b.batchId }) });
          setNotice('receiptBox', `Retry complete: ${r.succeeded} succeeded, ${r.failed} failed.`, r.failed ? '' : 'ok');
          await refreshOverview();
        } }) : null,
        el('button', { type: 'button', class: 'small', text: 'Export summary', onclick: async () => {
          const summary = await api(`/api/organize/batches/${encodeURIComponent(b.batchId)}/summary`);
          const blob = new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = el('a', { href: url, download: `quasnooze-organize-${b.batchId}.json` });
          a.click();
          URL.revokeObjectURL(url);
        } }),
      ]);
      list.append(el('div', { class: 'dup-card' }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('div', { class: 'row' }, [
            el('strong', { text: b.strategy }),
            el('span', { class: `badge ${badgeCls}`, text: b.verified ? `${b.status} · verified` : b.status }),
            el('span', { class: 'mono', text: b.executedAt.slice(0, 19).replace('T', ' ') }),
          ]),
          actions,
        ]),
        el('p', { class: 'muted', text: b.request }),
        el('div', { class: 'mono', text: `Applied: ${b.counts.applied} · Verified: ${b.counts.verified} · Skipped: ${b.counts.skipped} · Failed: ${b.counts.failed} · Undone: ${b.counts.undone} · ${b.durationMs} ms` }),
      ]));
    }
  }

  async function openUndoPreview(batchId) {
    try {
      const preview = await api(`/api/organize/batches/${encodeURIComponent(batchId)}/undo-preview`);
      state.pendingUndoBatchId = batchId;
      state.pendingUndoOpIds = new Set(preview.items.filter((i) => i.eligible).map((i) => i.opId));
      $('undoDialogMeta').textContent = `${preview.eligibleCount} eligible to restore · ${preview.blockedCount} protected/blocked · ${preview.request}`;
      const body = $('undoDialogBody');
      body.replaceChildren();
      for (const item of preview.items) {
        const cb = el('input', {
          type: 'checkbox',
          checked: item.eligible,
          disabled: !item.eligible,
          onchange: (e) => {
            if (e.target.checked) state.pendingUndoOpIds.add(item.opId);
            else state.pendingUndoOpIds.delete(item.opId);
            $('confirmUndoBtn').disabled = state.pendingUndoOpIds.size === 0;
          },
        });
        body.append(el('tr', {}, [
          el('td', {}, [cb]),
          el('td', { class: 'mono', text: item.destination }),
          el('td', { class: 'mono', text: item.source }),
          el('td', {}, [
            el('span', { class: `badge ${item.eligible ? 'ok' : 'warn'}`, text: item.eligible ? 'Eligible' : (item.modifiedAfterExecution ? 'User edit protected' : 'Blocked') }),
            el('div', { class: 'muted', text: item.reason }),
          ]),
        ]));
      }
      $('confirmUndoBtn').disabled = state.pendingUndoOpIds.size === 0;
      $('undoDialog').showModal();
    } catch (err) {
      setNotice('planFeedback', err.message, 'bad');
    }
  }

  function renderAll() {
    renderFolders();
    renderStrategies();
    renderRecovery();
    renderPlan();
    renderHistory();
  }

  async function refreshOverview() {
    state.overview = await api('/api/organize/state');
    renderAll();
  }

  async function scanSelectedFolder() {
    if (!state.selectedFolderId) return;
    setNotice('planFeedback', 'Scanning approved folder and computing streaming SHA-256 duplicate groups…');
    try {
      state.lastScan = await api('/api/organize/scan', {
        method: 'POST',
        body: JSON.stringify({
          folderId: state.selectedFolderId,
          includeDuplicates: true,
          inactiveDays: Number($('staleDays').value || 180),
        }),
      });
      renderScanStats();
      setNotice('planFeedback', `Scanned ${state.lastScan.fileCount} files in ${state.lastScan.timings.scanMs} ms (duplicates: ${state.lastScan.timings.duplicateMs} ms).`, 'ok');
    } catch (err) {
      setNotice('planFeedback', err.message, 'bad');
    }
  }

  async function generatePlan(requestText = '') {
    if (!state.selectedFolderId) {
      setNotice('planFeedback', 'Approve and select a folder first.', 'bad');
      return;
    }
    setNotice('planFeedback', 'Building preview plan (no files will be modified yet)…');
    try {
      const res = await api('/api/organize/plan', {
        method: 'POST',
        body: JSON.stringify({
          folderId: state.selectedFolderId,
          strategy: $('strategySelect').value || 'category',
          request: requestText,
          conflictMode: $('conflictMode').value,
          renamePattern: $('patternInput').value || '{date}_{category}_{index}',
          customTemplate: $('patternInput').value || '{year}/{category}',
        }),
      });
      if (res.needsClarification) {
        setNotice('planFeedback', `${res.safetyNote ? res.safetyNote + ' ' : ''}${res.question}`, '');
        return;
      }
      if (res.intent === 'undo') {
        switchTab('history');
        setNotice('planFeedback', res.message, 'ok');
        return;
      }
      if (res.intent === 'duplicates') {
        state.lastScan = { ...(state.lastScan || {}), fileCount: res.fileCount, totalBytes: res.totalBytes, duplicates: res.duplicates };
        renderScanStats();
        switchTab('duplicates');
        setNotice('planFeedback', res.explanation, 'ok');
        return;
      }
      if (res.intent === 'filter_stale') {
        state.lastScan = { ...(state.lastScan || {}), staleFiles: res.staleFiles };
        renderScanStats();
        switchTab('stale');
        setNotice('planFeedback', res.explanation, 'ok');
        return;
      }
      state.currentPlan = res;
      state.overrides = {};
      state.selectedOpIds = new Set(res.operations.filter((o) => o.selected).map((o) => o.opId));
      renderPlan();
      switchTab('preview');
      setNotice('planFeedback', `Preview ready: ${res.operations.length} proposed change(s). Review carefully before approving.`, 'ok');
    } catch (err) {
      setNotice('planFeedback', err.message, 'bad');
    }
  }

  async function executeApproved() {
    const plan = state.currentPlan;
    if (!plan || !state.selectedOpIds.size) return;
    $('approveBtn').disabled = true;
    $('progressWrap').hidden = false;
    $('progressFill').style.width = '40%';
    $('progressLabel').textContent = `Applying ${state.selectedOpIds.size} approved operation(s)…`;
    try {
      const out = await api('/api/organize/execute', {
        method: 'POST',
        body: JSON.stringify({
          planId: plan.planId,
          planHash: plan.planHash,
          approved: true,
          selectedOpIds: [...state.selectedOpIds],
          overrides: state.overrides,
          conflictMode: $('conflictMode').value,
        }),
      });
      $('progressFill').style.width = '100%';
      const b = out.batch;
      const syncMsg = out.docReconcile ? ' Document index refreshed.' : '';
      setNotice(
        'receiptBox',
        `Receipt (${b.status}): ${b.counts.applied} applied, ${b.counts.verified} SHA-256 verified, ${b.counts.skipped} skipped, ${b.counts.failed} failed (${b.durationMs} ms).${syncMsg}`,
        b.counts.failed ? '' : 'ok'
      );
      state.currentPlan = null;
      state.selectedOpIds = new Set();
      state.overrides = {};
      await refreshOverview();
      await scanSelectedFolder();
    } catch (err) {
      setNotice('receiptBox', `Execution blocked: ${err.message}`, 'bad');
    } finally {
      $('progressWrap').hidden = true;
      updateApproveButton();
    }
  }

  // Wire events
  $('browseFolderBtn')?.addEventListener('click', async () => {
    try {
      const res = await api('/api/organize/pick-folder', { method: 'POST' });
      if (!res.supported) {
        setNotice('folderFeedback', res.message || 'Paste the full folder path into the box above.', '');
        return;
      }
      if (res.path) {
        $('folderPath').value = res.path;
        setNotice('folderFeedback', 'Folder selected — click “Approve folder” to confirm.', 'ok');
      }
    } catch (err) {
      setNotice('folderFeedback', err.message, 'bad');
    }
  });

  $('addFolderForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = $('folderPath').value.trim();
    if (!p) return;
    try {
      const res = await api('/api/organize/folders', {
        method: 'POST',
        body: JSON.stringify({ path: p, label: $('folderLabel').value.trim() }),
      });
      state.overview = res.overview;
      state.selectedFolderId = res.folder.id;
      $('folderPath').value = '';
      $('folderLabel').value = '';
      setNotice('folderFeedback', `Approved folder "${res.folder.label}".`, 'ok');
      renderAll();
      await scanSelectedFolder();
    } catch (err) {
      setNotice('folderFeedback', err.message, 'bad');
    }
  });

  const dz = $('dropZone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    const txt = e.dataTransfer?.getData('text/plain')?.trim();
    if (txt) {
      $('folderPath').value = txt;
      setNotice('folderFeedback', 'Path pasted from drop — click “Approve folder” to confirm.', 'ok');
    } else {
      setNotice('folderFeedback', 'Browser security hides OS folder paths on drag-and-drop. Paste the full path above and click Approve folder.', '');
    }
  });

  $('planForm').addEventListener('submit', (e) => {
    e.preventDefault();
    generatePlan($('nlRequest').value.trim());
  });
  for (const chip of document.querySelectorAll('.chip[data-prompt]')) {
    chip.addEventListener('click', () => {
      $('nlRequest').value = chip.dataset.prompt;
      generatePlan(chip.dataset.prompt);
    });
  }
  $('scanBtn').addEventListener('click', scanSelectedFolder);
  $('refreshStaleBtn').addEventListener('click', scanSelectedFolder);
  $('refreshHistoryBtn').addEventListener('click', refreshOverview);
  $('selectAllBtn').addEventListener('click', () => {
    if (!state.currentPlan) return;
    state.selectedOpIds = new Set(state.currentPlan.operations.map((o) => o.opId));
    renderPlan();
  });
  $('deselectAllBtn').addEventListener('click', () => {
    state.selectedOpIds = new Set();
    renderPlan();
  });
  $('cancelPlanBtn').addEventListener('click', () => {
    state.currentPlan = null;
    state.selectedOpIds = new Set();
    state.overrides = {};
    renderPlan();
    setNotice('planFeedback', 'Plan cancelled. No files were changed.', '');
  });
  $('approveBtn').addEventListener('click', executeApproved);
  $('cancelExecBtn').addEventListener('click', () => api('/api/organize/cancel', { method: 'POST' }));

  for (const tabBtn of document.querySelectorAll('.tab[data-tab]')) {
    tabBtn.addEventListener('click', () => switchTab(tabBtn.dataset.tab));
  }

  $('closeUndoDialog').addEventListener('click', () => $('undoDialog').close());
  $('cancelUndoBtn').addEventListener('click', () => $('undoDialog').close());
  $('confirmUndoBtn').addEventListener('click', async () => {
    try {
      const res = await api('/api/organize/undo', {
        method: 'POST',
        body: JSON.stringify({
          batchId: state.pendingUndoBatchId,
          opIds: [...state.pendingUndoOpIds],
        }),
      });
      $('undoDialog').close();
      setNotice('receiptBox', `Undo complete: ${res.restored} restored & verified, ${res.skipped} protected/skipped, ${res.failed} failed (${res.durationMs} ms).`, res.failed ? '' : 'ok');
      switchTab('preview');
      await refreshOverview();
      await scanSelectedFolder();
    } catch (err) {
      setNotice('receiptBox', `Undo failed: ${err.message}`, 'bad');
    }
  });
  $('closeCompareDialog').addEventListener('click', () => $('compareDialog').close());

  refreshOverview().catch((err) => setNotice('folderFeedback', err.message, 'bad'));
})();
