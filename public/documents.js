/**
 * public/documents.js — Private Document Intelligence workspace UI.
 */
const $ = (id) => document.getElementById(id);

let library = { folders: [], paused: false, stats: {}, recentSources: [] };
let compareSelection = [];

function apiHeaders(json = false) {
  const key = new URLSearchParams(location.search).get("key") || sessionStorage.getItem("pinch.key") || localStorage.getItem("pinch.key") || "";
  return { ...(json ? { "content-type": "application/json" } : {}), ...(key ? { "x-quasnooze-key": key } : {}) };
}

function showFeedback(text, cls = "info") {
  const el = $("folderFeedback");
  el.hidden = false;
  el.className = `notice ${cls}`;
  el.textContent = text;
}

function renderLibrary(data) {
  library = data || library;
  const fList = $("foldersList");
  const fFilter = $("folderFilter");
  fList.replaceChildren();
  const prevFilter = fFilter.value;
  fFilter.replaceChildren(new Option("All approved folders", ""));

  if (!library.folders?.length) {
    const empty = document.createElement("p");
    empty.textContent = "No approved folders added yet.";
    fList.append(empty);
  } else {
    for (const f of library.folders) {
      const card = document.createElement("div");
      card.className = "folder-item";
      const top = document.createElement("div");
      top.className = "folder-top";
      const name = document.createElement("span");
      name.className = "folder-name";
      name.textContent = f.label;
      const count = document.createElement("span");
      count.className = "badge";
      count.textContent = `${f.fileCount || 0} files`;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "Revoke";
      rm.onclick = () => removeFolder(f.id);
      top.append(name, count, rm);
      const p = document.createElement("div");
      p.className = "folder-path";
      p.textContent = f.path;
      card.append(top, p);
      fList.append(card);
      fFilter.append(new Option(f.label, f.id));
    }
  }
  fFilter.value = prevFilter;

  const st = library.stats || {};
  $("statFiles").textContent = String(st.filesIndexed ?? 0);
  $("statChunks").textContent = String(st.chunks ?? 0);
  $("statDupes").textContent = String(st.duplicateGroups ?? 0);
  $("statVersions").textContent = String(st.versionFamilies ?? 0);
  const unsup = st.unsupportedCount ? ` · ${st.unsupportedCount} unsupported skipped` : "";
  const timeInfo = st.lastIndexedAt ? `Indexed in ${st.indexDurationMs ?? 0} ms` : "Not indexed yet";
  $("statMeta").textContent = `${library.paused ? "PAUSED · " : ""}${timeInfo}${unsup}.`;
  $("pauseBtn").textContent = library.paused ? "Resume" : "Pause";

  const rec = $("recentList");
  rec.replaceChildren();
  if (!library.recentSources?.length) {
    const empty = document.createElement("p");
    empty.textContent = "None yet.";
    rec.append(empty);
  } else {
    for (const r of library.recentSources.slice(0, 6)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "recent-item";
      btn.textContent = r.fileName;
      btn.onclick = () => openPreview(r.path, 1, 80);
      rec.append(btn);
    }
  }
}

async function loadLibrary() {
  try {
    const res = await fetch("/api/documents/library", { headers: apiHeaders() });
    if (res.ok) renderLibrary(await res.json());
  } catch {}
}

async function addFolder(e) {
  e.preventDefault();
  const path = $("folderPath").value.trim();
  const label = $("folderLabel").value.trim();
  if (!path) { showFeedback("Enter a valid folder path.", "err"); return; }
  $("addFolderBtn").disabled = true;
  try {
    const res = await fetch("/api/documents/folders", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify({ path, label }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    $("folderPath").value = "";
    $("folderLabel").value = "";
    renderLibrary(data.library);
    showFeedback(`Added & indexed "${data.folder.label}".`, "ok");
  } catch (err) {
    showFeedback(`Could not add folder: ${err.message}`, "err");
  } finally {
    $("addFolderBtn").disabled = false;
  }
}

async function removeFolder(id) {
  try {
    const res = await fetch(`/api/documents/folders?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: apiHeaders(),
    });
    const data = await res.json();
    if (res.ok) {
      renderLibrary(data.library);
      showFeedback("Folder access revoked and indexed entries purged.", "ok");
      $("resultsList").replaceChildren();
      $("answerBox").hidden = true;
    }
  } catch (err) {
    showFeedback(`Failed to revoke folder: ${err.message}`, "err");
  }
}

async function controlIndexing(action) {
  try {
    const res = await fetch("/api/documents/control", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify({ action }),
    });
    if (res.ok) renderLibrary(await res.json());
  } catch {}
}

function updateCompareBtn() {
  const btn = $("compareSelectedBtn");
  btn.textContent = `Compare selected (${compareSelection.length}/2)`;
  btn.disabled = compareSelection.length !== 2;
}

function toggleCompare(path, checked) {
  if (checked) {
    if (!compareSelection.includes(path)) {
      if (compareSelection.length >= 2) compareSelection.shift();
      compareSelection.push(path);
    }
  } else {
    compareSelection = compareSelection.filter((p) => p !== path);
  }
  updateCompareBtn();
}

function renderHits(hits, metaText) {
  $("resultsMeta").textContent = metaText;
  const list = $("resultsList");
  list.replaceChildren();
  if (!hits.length) {
    const empty = document.createElement("p");
    empty.textContent = "No matching passages found in approved folders.";
    list.append(empty);
    return;
  }

  for (const h of hits) {
    const card = document.createElement("article");
    card.className = "hit-card";
    const head = document.createElement("div");
    head.className = "hit-head";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = compareSelection.includes(h.path);
    cb.setAttribute("aria-label", `Select ${h.fileName} for comparison`);
    cb.onchange = (e) => toggleCompare(h.path, e.target.checked);

    const title = document.createElement("span");
    title.className = "hit-title";
    title.textContent = `${h.fileName} (lines ${h.start}-${h.end})`;

    const extBadge = document.createElement("span");
    extBadge.className = "badge";
    extBadge.textContent = h.ext;

    const mod = document.createElement("span");
    mod.className = "sub";
    mod.textContent = new Date(h.modifiedAt).toLocaleDateString();

    head.append(cb, title, extBadge, mod);

    if (h.duplicates?.length) {
      const db = document.createElement("span");
      db.className = "badge warn";
      db.textContent = `${h.duplicates.length} duplicate`;
      head.append(db);
    }
    if (h.hasConflictingVersions) {
      const vb = document.createElement("span");
      vb.className = "badge warn";
      vb.setAttribute("aria-label", "Conflicting numeric values across versions");
      vb.textContent = "Conflicting version";
      head.append(vb);
    } else if (h.versionSiblings?.length) {
      const vb = document.createElement("span");
      vb.className = h.isLatestVersion ? "badge ok" : "badge";
      vb.textContent = h.isLatestVersion ? "Latest version" : "Older version";
      head.append(vb);
    }
    if (h.explicitVersion !== null && h.explicitVersion !== undefined) {
      const ev = document.createElement("span");
      ev.className = "badge";
      ev.setAttribute("aria-label", `Explicit version ${h.explicitVersion}`);
      ev.textContent = `v${h.explicitVersion}`;
      head.append(ev);
    }
    if (h.hasFinalLabel) {
      const fl = document.createElement("span");
      fl.className = "badge warn";
      fl.setAttribute("aria-label", "Filename contains final label; check modified date before assuming newest");
      fl.textContent = '"final" label — verify date';
      head.append(fl);
    }
    if (h.injectionWarnings?.length) {
      const ib = document.createElement("span");
      ib.className = "badge warn";
      ib.textContent = "Untrusted instructions ignored";
      head.append(ib);
    }

    const spacer = document.createElement("span");
    spacer.className = "spacer";
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.textContent = "Preview";
    prevBtn.onclick = () => openPreview(h.path, h.start, h.end + 25);
    head.append(spacer, prevBtn);

    const snip = document.createElement("div");
    snip.className = "snippet";
    snip.textContent = h.snippet;
    card.append(head, snip);
    list.append(card);
  }
}

async function runSearchOnly() {
  const q = $("queryInput").value.trim();
  const ext = $("extFilter").value;
  const days = $("daysFilter").value;
  const folderId = $("folderFilter").value;
  const params = new URLSearchParams({ q, ext, days, folderId });
  try {
    const res = await fetch(`/api/documents/search?${params}`, { headers: apiHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderHits(data.hits || [], `${data.hits?.length || 0} passages in ${data.searchMs} ms (${data.totalCandidates} files checked)`);
  } catch (err) {
    renderHits([], `Search error: ${err.message}`);
  }
}

async function runAsk(e) {
  if (e) e.preventDefault();
  const question = $("queryInput").value.trim();
  const ext = $("extFilter").value;
  const days = Number($("daysFilter").value || 0);
  const folderId = $("folderFilter").value;
  if (!question) { await runSearchOnly(); return; }

  try {
    const res = await fetch("/api/documents/ask", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify({ question, ext, days, folderId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    $("answerBox").hidden = false;
    const evState = data.evidenceState || (data.grounded ? "SUPPORTED" : "INSUFFICIENT_EVIDENCE");
    const evLabels = {
      SUPPORTED: { cls: "badge ok", text: "SUPPORTED · Verified citations", aria: "Evidence state: Supported with verified citations" },
      CONFLICTING: { cls: "badge warn", text: "CONFLICTING · Check versions", aria: "Evidence state: Conflicting values across document versions" },
      INSUFFICIENT_EVIDENCE: { cls: "badge warn", text: "INSUFFICIENT_EVIDENCE", aria: "Evidence state: Insufficient local evidence" },
    };
    const evMeta = evLabels[evState] || { cls: "badge warn", text: String(evState), aria: `Evidence state: ${evState}` };
    $("answerBadge").className = evMeta.cls;
    $("answerBadge").setAttribute("aria-label", evMeta.aria);
    $("answerBadge").textContent = evMeta.text;
    $("answerTiming").textContent = `${data.searchMs} ms`;
    $("answerText").textContent = data.answer;

    const warnWrap = $("answerWarnings");
    warnWrap.replaceChildren();
    for (const w of (data.warnings || [])) {
      const div = document.createElement("div");
      div.className = "notice warn";
      div.textContent = w;
      warnWrap.append(div);
    }

    const citWrap = $("answerCitations");
    citWrap.replaceChildren();
    for (const c of (data.citations || [])) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip";
      btn.textContent = `[${c.id}] ${c.fileName} (L${c.start}-${c.end})`;
      btn.onclick = () => openPreview(c.path, c.start, c.end + 25);
      citWrap.append(btn);
    }

    renderHits(data.citations || [], `${data.citations?.length || 0} cited passages (${data.searchMs} ms)`);
  } catch (err) {
    $("answerBox").hidden = false;
    $("answerBadge").className = "badge warn";
    $("answerBadge").textContent = "Error";
    $("answerText").textContent = err.message;
  }
}

async function openPreview(filePath, start = 1, end = 80) {
  $("previewPanel").hidden = false;
  $("previewTitle").textContent = "Loading preview…";
  $("previewBadge").className = "badge";
  $("previewBadge").textContent = "";
  $("previewContent").textContent = "";
  try {
    const params = new URLSearchParams({ path: filePath, start: String(start), end: String(end) });
    const res = await fetch(`/api/documents/preview?${params}`, { headers: apiHeaders() });
    const data = await res.json();
    if (res.status === 404 || data.deleted) {
      $("previewTitle").textContent = "File deleted or moved";
      $("previewBadge").className = "badge warn";
      $("previewBadge").textContent = "Deleted";
      $("previewContent").textContent = data.message || "File no longer exists on disk.";
      return;
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    $("previewTitle").textContent = data.fileName;
    $("previewBadge").className = data.stale ? "badge warn" : "badge ok";
    $("previewBadge").textContent = data.stale ? "Modified since indexing (re-index recommended)" : "Fresh";
    $("previewMeta").textContent = `${data.path} · lines ${data.start}-${data.end} of ${data.totalLines} · modified ${new Date(data.modifiedAt).toLocaleString()}`;
    const pw = $("previewWarnings");
    pw.replaceChildren();
    if (data.injectionWarnings?.length) {
      const div = document.createElement("div");
      div.className = "notice warn";
      div.textContent = "Untrusted instruction-like text detected inside this document. Displayed safely as plain text only.";
      pw.append(div);
    }
    $("previewContent").textContent = data.content;
    void loadLibrary();
  } catch (err) {
    $("previewTitle").textContent = "Preview unavailable";
    $("previewContent").textContent = err.message;
  }
}

async function runCompare() {
  if (compareSelection.length !== 2) return;
  $("comparePanel").hidden = false;
  $("compareBody").replaceChildren();
  try {
    const res = await fetch("/api/documents/compare", {
      method: "POST",
      headers: apiHeaders(true),
      body: JSON.stringify({ leftPath: compareSelection[0], rightPath: compareSelection[1] }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    $("compareBadge").textContent = data.identical ? "Identical" : `+${data.added.length} / -${data.removed.length}`;
    $("compareMeta").textContent = `${data.left.fileName} vs ${data.right.fileName}`;
    const numEl = $("compareNumbers");
    if (data.numberChanges && (data.numberChanges.leftAmounts.length || data.numberChanges.rightAmounts.length)) {
      numEl.hidden = false;
      const parts = [
        `Amounts left: [${data.numberChanges.leftAmounts.join(", ") || "none"}] · right: [${data.numberChanges.rightAmounts.join(", ") || "none"}]`,
      ];
      if (data.numberChanges.currencyMismatch) {
        parts.push("⚠ Mixed currencies detected — amounts were NOT combined or subtracted.");
      } else if (Array.isArray(data.numberChanges.numericDeltas) && data.numberChanges.numericDeltas.length) {
        const deltaText = data.numberChanges.numericDeltas
          .map((d) => `${d.left} → ${d.right} (${d.delta >= 0 ? "+" : ""}${d.delta} ${d.currency})`)
          .join("; ");
        parts.push(`Delta: ${deltaText}`);
      }
      numEl.textContent = parts.join(" · ");
    } else {
      numEl.hidden = true;
    }
    const body = $("compareBody");
    if (data.identical) {
      body.textContent = "Both files have identical SHA-256 contents.";
      return;
    }
    for (const r of data.removed) {
      const d = document.createElement("div");
      d.className = "diff-rem";
      d.textContent = `- ${r}`;
      body.append(d);
    }
    for (const a of data.added) {
      const d = document.createElement("div");
      d.className = "diff-add";
      d.textContent = `+ ${a}`;
      body.append(d);
    }
  } catch (err) {
    $("compareBody").textContent = `Compare error: ${err.message}`;
  }
}

// Event bindings
$("addFolderForm").onsubmit = addFolder;
$("searchForm").onsubmit = runAsk;
$("searchOnlyBtn").onclick = runSearchOnly;
$("reindexBtn").onclick = () => controlIndexing("reindex");
$("pauseBtn").onclick = () => controlIndexing(library.paused ? "resume" : "pause");
$("compareSelectedBtn").onclick = runCompare;
$("closePreviewBtn").onclick = () => { $("previewPanel").hidden = true; };
$("closeCompareBtn").onclick = () => { $("comparePanel").hidden = true; };
document.querySelectorAll(".chip[data-q], .chip[data-days]").forEach((btn) => {
  btn.onclick = () => {
    if (btn.dataset.q) { $("queryInput").value = btn.dataset.q; $("daysFilter").value = "0"; void runAsk(); }
    if (btn.dataset.days) { $("queryInput").value = ""; $("daysFilter").value = btn.dataset.days; void runSearchOnly(); }
  };
});

void loadLibrary();
