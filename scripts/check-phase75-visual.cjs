// Phase 7.6 CI visual correctness, full 108+6+10 screenshot matrix, geometry checks,
// WCAG 2.2 AA rendered contrast quality gate (Dark & Light themes), focus indicator checks,
// offline filterable gallery, contact sheets, real Chromium perf metrics & job summary.
// Not a runtime dependency.
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('playwright-core')); }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const VIEWPORTS = [
  { width: 1920, height: 1080, tag: '1920x1080' },
  { width: 1536, height: 864, tag: '1536x864' },
  { width: 1366, height: 768, tag: '1366x768' },
  { width: 1280, height: 720, tag: '1280x720' },
  { width: 1024, height: 768, tag: '1024x768' },
  { width: 390, height: 844, tag: '390x844' },
];

const THEMED_PAGES = [
  { file: 'desktop.html', name: 'Command Deck', shell: false },
  { file: 'index.html', name: 'Assistant Chat', shell: true },
  { file: 'voice-setup.html', name: 'Voice Calibration', shell: true, centered: true },
  { file: 'voice.html', name: 'Voice Chat', shell: true, centered: true },
  { file: 'cosmic.html?demo=1', name: 'Voice Stage', shell: true },
  { file: 'documents.html', name: 'Documents', shell: true },
  { file: 'organize.html', name: 'File Organizer', shell: true },
  { file: 'workflows.html', name: 'Workflows', shell: true },
  { file: 'onboarding.html', name: 'Onboarding', shell: true, centered: true },
];

const VISUALIZER_PAGE = { file: 'visualizer.html', name: 'Visualizer Embed', shell: false };

function slugify(s) {
  return String(s).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function startStaticServer(root) {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const rel = pathname === '/' ? '/desktop.html' : pathname;
    const file = path.resolve(root, '.' + rel);
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403); res.end('forbidden'); return;
    }
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function mockApi(page, origin, overrides = {}) {
  return page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { await route.abort(); return; }
    if (!url.pathname.startsWith('/api/')) { await route.continue(); return; }
    const p = url.pathname;
    if (typeof overrides[p] === 'function') {
      return overrides[p](route, url);
    }
    if (p === '/api/health') {
      return route.fulfill({ json: { ok: true, owner: 'local', provider: 'ollama', model: 'qwen3:4b', channels: { web: 'on' }, memoryFacts: 1, pendingReminders: 1, uptimeSeconds: 95, workspace: ['/synthetic'] } });
    }
    if (p === '/api/desktop') {
      return route.fulfill({ json: { available: false, mic: false, phase: 'unavailable', text: 'Ready', lastMs: null, recent: [], approval: null } });
    }
    if (p === '/api/models') {
      return route.fulfill({ json: { ollama: { ok: false, models: [], error: 'Ollama offline (synthetic)' }, active: { provider: 'ollama', model: 'qwen3:4b' } } });
    }
    if (p === '/api/sessions') return route.fulfill({ json: [{ id: 's-1', title: 'Sample session', updated: Date.now() }] });
    if (p.startsWith('/api/session/')) return route.fulfill({ json: { id: 's-1', title: 'Sample session', messages: [] } });
    if (p === '/api/events') return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: ': ping\n\n' });
    if (p === '/api/tasks') return route.fulfill({ json: [{ id: 't-1', title: 'Review budget notes', done: false }] });
    if (p === '/api/reminders') return route.fulfill({ json: { pending: [{ id: 'r-1', text: 'Stretch break', at: Date.now() + 3600000 }], recent: [] } });
    if (p === '/api/memory') return route.fulfill({ json: { facts: [{ text: 'Prefers dark cosmic theme.' }] } });
    if (p === '/api/cost') return route.fulfill({ json: { ledger: { rows: [] }, summary: { days: 30, low: 0, high: 0, unknownTurns: 0 }, spend: { spentUsd: 0, limitUsd: 5, overCap: false } } });
    if (p === '/api/voice/calibration') return route.fulfill({ json: { ok: true, profile: { localOnly: true, continuousMode: false, language: 'en-IN' } } });
    if (p === '/api/organize/folders' || p === '/api/documents/folders') return route.fulfill({ json: { ok: true, folders: [] } });
    if (p === '/api/organize/status') return route.fulfill({ json: { ok: true, strategies: [{ id: 'by_type', label: 'By file type' }], recovery: [], batches: [] } });
    return route.fulfill({ json: { ok: true, folders: [], items: [], workflows: [], runs: [], steps: [], templates: [], actions: [], recovery: [], approvals: [], batches: [] } });
  });
}

// Runs inside browser page: alpha-blended WCAG 2.2 AA contrast audit across all visible text nodes.
async function auditContrastInPage(page, meta) {
  return page.evaluate((m) => {
    function clamp01(v) { return Math.max(0, Math.min(1, v)); }
    function parseColor(s) {
      if (!s) return null;
      const str = String(s).trim().toLowerCase();
      if (str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
      const rgb = str.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/);
      if (rgb) {
        return {
          r: Math.round(parseFloat(rgb[1])),
          g: Math.round(parseFloat(rgb[2])),
          b: Math.round(parseFloat(rgb[3])),
          a: rgb[4] === undefined ? 1 : clamp01(parseFloat(rgb[4])),
        };
      }
      const hex = str.match(/^#([0-9a-f]{3,8})$/);
      if (hex) {
        let h = hex[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + 'ff';
        else if (h.length === 4) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
        else if (h.length === 6) h += 'ff';
        if (h.length === 8) {
          return {
            r: parseInt(h.slice(0, 2), 16),
            g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16),
            a: clamp01(parseInt(h.slice(6, 8), 16) / 255),
          };
        }
      }
      return null;
    }
    function blend(fg, bg) {
      const a = fg.a + bg.a * (1 - fg.a);
      if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
      return {
        r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
        g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
        b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
        a,
      };
    }
    function fmtRgb(c) {
      return `rgb(${c.r}, ${c.g}, ${c.b})`;
    }
    function luminance(c) {
      const ch = [c.r, c.g, c.b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    }
    function contrast(a, b) {
      const l1 = Math.max(luminance(a), luminance(b));
      const l2 = Math.min(luminance(a), luminance(b));
      return Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100;
    }
    function extractGradientColors(bgImage) {
      if (!bgImage || !/gradient\(/i.test(bgImage)) return [];
      const matches = bgImage.match(/rgba?\([^)]+\)|#[0-9a-fA-F]{3,8}/g) || [];
      return matches.map(parseColor).filter((c) => c && c.a > 0.25);
    }
    function effectiveOpacity(el) {
      let op = 1;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const v = parseFloat(getComputedStyle(cur).opacity);
        if (!Number.isNaN(v)) op *= v;
        cur = cur.parentElement;
      }
      return clamp01(op);
    }
    function effectiveBg(el) {
      const fallback = m.theme === 'light'
        ? { r: 244, g: 246, b: 250, a: 1 }
        : { r: 9, g: 13, b: 27, a: 1 };
      const chain = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        chain.push(cur);
        cur = cur.parentElement;
      }
      let bg = fallback;
      let bgSource = 'solid';
      for (let i = chain.length - 1; i >= 0; i--) {
        const cs = getComputedStyle(chain[i]);
        const c = parseColor(cs.backgroundColor);
        if (c && c.a > 0) {
          bg = blend(c, bg);
          bgSource = 'solid';
        }
        // Only treat non-text-clipped linear/radial gradients as surface backdrops
        const clip = (cs.webkitBackgroundClip || cs.backgroundClip || '').toLowerCase();
        if (clip !== 'text' && cs.backgroundImage && cs.backgroundImage !== 'none' && /gradient\(/i.test(cs.backgroundImage)) {
          const stops = extractGradientColors(cs.backgroundImage);
          if (stops.length && (!c || c.a < 0.7)) {
            bg = blend(stops[0], bg);
            bgSource = 'gradient';
          }
        }
      }
      return { color: bg, source: bgSource };
    }
    function selectorOf(el) {
      if (el.id) return `#${el.id}`;
      const cls = (typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : []);
      return el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '');
    }
    function accessibleNameOf(el) {
      return (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.getAttribute('title') || '')
        .replace(/\s+/g, ' ').trim().slice(0, 60);
    }
    function hasDirectText(el) {
      for (const node of el.childNodes) {
        if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
          return node.textContent.trim();
        }
      }
      return '';
    }
    function isVisuallyHidden(el) {
      if (el.closest('[hidden], .sr-only, .sr, .qz-skip-link:not(:focus)')) return true;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) return true;
      if (rect.right < 0 || rect.bottom < 0) return true;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return true;
      if (cs.clip === 'rect(0px, 0px, 0px, 0px)') return true;
      return false;
    }

    const violations = [];
    let checked = 0;
    let passed = 0;
    let exemptDisabled = 0;

    const all = document.querySelectorAll('body *');
    for (const el of all) {
      const tag = el.tagName.toLowerCase();
      if (['script', 'style', 'svg', 'path', 'circle', 'rect', 'canvas', 'img', 'meta', 'link', 'title', 'noscript', 'option'].includes(tag)) continue;
      if (isVisuallyHidden(el)) continue;

      const directText = (tag === 'input' || tag === 'textarea' || tag === 'select')
        ? (el.value || el.getAttribute('placeholder') || '').trim()
        : hasDirectText(el);
      if (!directText) continue;

      // Ignore single-character decorative symbols/arrows/emoji icons
      if (/^[\s\u2190-\u21FF\u2600-\u27BF\u2300-\u23FF\u25A0-\u25FF\u2200-\u22FF\uD800-\uDFFF×+−•·◎↳∿▤⊞⇄✓◈↗⚙＋↑✧☰👂🔈🧠📎🎙➤⏹✕️]+$/u.test(directText)) {
        continue;
      }

      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[aria-disabled="true"]')) {
        exemptDisabled++;
        continue;
      }

      const cs = getComputedStyle(el);
      const isPlaceholder = (tag === 'input' || tag === 'textarea') && !el.value && Boolean(el.getAttribute('placeholder'));
      const fgCs = isPlaceholder ? getComputedStyle(el, '::placeholder') : cs;
      const fontSize = parseFloat(cs.fontSize) || 14;
      const fontWeight = parseInt(cs.fontWeight, 10) || 400;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const threshold = isLarge ? 3.0 : 4.5;

      const bgInfo = effectiveBg(el);
      const elOp = effectiveOpacity(el);
      let fgCandidates = [];

      const rawFg = parseColor(fgCs.color);
      const clip = (cs.webkitBackgroundClip || cs.backgroundClip || '').toLowerCase();
      if (rawFg && rawFg.a < 0.1 && clip === 'text' && /gradient\(/i.test(cs.backgroundImage)) {
        const stops = extractGradientColors(cs.backgroundImage);
        fgCandidates = stops.map((s) => blend({ ...s, a: s.a * elOp }, bgInfo.color));
      } else if (rawFg) {
        fgCandidates = [blend({ ...rawFg, a: rawFg.a * elOp }, bgInfo.color)];
      }
      if (!fgCandidates.length) continue;

      let worstRatio = Infinity;
      let worstFg = fgCandidates[0];
      for (const fgC of fgCandidates) {
        const r = contrast(fgC, bgInfo.color);
        if (r < worstRatio) { worstRatio = r; worstFg = fgC; }
      }

      checked++;
      if (worstRatio + 0.001 >= threshold) {
        passed++;
      } else {
        violations.push({
          page: m.file,
          viewport: m.viewport,
          theme: m.theme,
          selector: selectorOf(el),
          accessibleName: accessibleNameOf(el),
          text: directText.slice(0, 60),
          fg: fmtRgb(worstFg),
          bg: fmtRgb(bgInfo.color),
          bgSource: bgInfo.source,
          ratio: worstRatio,
          threshold,
          fontSize: Math.round(fontSize * 10) / 10,
          fontWeight,
          isLarge,
          isPlaceholder,
          screenshot: m.screenshot,
        });
      }
    }

    return { checked, passed, exemptDisabled, violations };
  }, meta);
}

// Verify visible focus rings via real Tabbing and primary control visibility.
async function checkFocusAndControls(page, meta) {
  const brokenControls = await page.evaluate(() => {
    const issues = [];
    for (const btn of document.querySelectorAll('button.primary, .primary, .talk-button, #runButton, #send')) {
      if (btn.closest('[hidden], dialog:not([open])')) continue;
      // Walk ancestors to skip genuinely unrendered containers (e.g. inactive wizard cards with display:none)
      let hiddenAncestor = false;
      let cur = btn;
      while (cur && cur.nodeType === 1) {
        const acs = getComputedStyle(cur);
        if (acs.display === 'none' || acs.visibility === 'hidden') { hiddenAncestor = true; break; }
        cur = cur.parentElement;
      }
      if (hiddenAncestor) continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12) {
        issues.push({ selector: btn.id ? `#${btn.id}` : btn.className, reason: `too small (${Math.round(rect.width)}x${Math.round(rect.height)})` });
      }
    }
    return issues;
  });

  const focusMissing = [];
  let focusChecked = 0;
  // Reset focus to start of body then Tab up to 6 times to test real :focus-visible styling.
  await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return null;
      const cs = getComputedStyle(el);
      const outlineW = parseFloat(cs.outlineWidth) || 0;
      const hasOutline = cs.outlineStyle !== 'none' && outlineW >= 1;
      const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
      const hasBorderHighlight = cs.borderColor && !/transparent/.test(cs.borderColor) && cs.borderStyle !== 'none';
      const isSkip = el.classList.contains('qz-skip-link');
      return {
        selector: el.id ? `#${el.id}` : el.tagName.toLowerCase(),
        text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40),
        hasIndicator: hasOutline || hasShadow || (isSkip && el.getBoundingClientRect().top >= 0) || (el.tagName === 'INPUT' && hasBorderHighlight),
        outline: `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}`,
      };
    });
    if (!info) break;
    focusChecked++;
    if (!info.hasIndicator) {
      focusMissing.push({ page: meta.file, theme: meta.theme, ...info });
    }
  }

  return { brokenControls, focusChecked, focusMissing };
}

function buildContactSheet(title, items) {
  const cards = items.map((s) =>
    `<figure><img src="${escapeHtml(s.file)}" loading="lazy" alt="${escapeHtml(`${s.name} ${s.theme} ${s.vp} ${s.state || ''}`)}"><figcaption><b>${escapeHtml(s.name)}</b> · ${escapeHtml(s.theme)} · ${escapeHtml(s.vp)}${s.state ? ` · ${escapeHtml(s.state)}` : ''}</figcaption></figure>`
  ).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{margin:0;padding:20px;background:#090d1b;color:#f3f6fc;font:14px/1.4 system-ui,sans-serif}h1{margin:0 0 6px;font-size:20px}p{color:#b1bfd6;margin:0 0 16px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}figure{margin:0;background:#11192a;border:1px solid #293650;border-radius:10px;overflow:hidden}img{width:100%;display:block;border-bottom:1px solid #293650}figcaption{padding:8px 10px;font-size:12.5px;color:#b1bfd6}b{color:#f3f6fc}</style></head><body><h1>${escapeHtml(title)}</h1><p>${items.length} captures · <a style="color:#83f5ed" href="gallery.html">← Full filterable gallery</a></p><div class="grid">${cards}</div></body></html>`;
}

// Offline zero-CDN gallery with DOM-safe filtering (zero innerHTML).
function buildFilterableGallery(shots, pageNames) {
  const safeData = JSON.stringify(shots).replace(/</g, '\\u003c');
  const pageOptions = pageNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Quasnooze Phase 7.6 Visual Matrix</title><style>
body{margin:0;padding:24px;background:#090d1b;color:#f3f6fc;font:14px/1.45 system-ui,sans-serif}
h1{margin:0 0 6px;font-size:24px}p{color:#b1bfd6;margin:0 0 14px}
.bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:0 0 18px;padding:12px;background:#11192a;border:1px solid #293650;border-radius:10px}
select,button{background:#17233a;color:#f3f6fc;border:1px solid #41557a;border-radius:8px;padding:7px 10px;font:13px system-ui,sans-serif}
a{color:#83f5ed;font-size:13px;margin-right:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}
figure{margin:0;background:#11192a;border:1px solid #293650;border-radius:10px;overflow:hidden}
figure.has-issue{border-color:#ff9999}
img{width:100%;display:block;border-bottom:1px solid #293650}
figcaption{padding:9px 11px;font-size:12.5px;color:#b1bfd6}
figcaption b{color:#f3f6fc}
.tag{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;font-size:11px;border:1px solid #41557a}
.tag.err{border-color:#ff9999;color:#ff9999}
.tag.ok{border-color:#4ee1a0;color:#4ee1a0}
</style></head><body>
<h1>Quasnooze Phase 7.6 — Visual Regression Matrix</h1>
<p id="summary">Loading gallery…</p>
<p><a href="contact-dark-1280x720.html">Dark 1280×720 contact sheet</a><a href="contact-light-1280x720.html">Light 1280×720 contact sheet</a><a href="contact-mobile-390x844.html">Mobile 390×844 contact sheet</a></p>
<div class="bar">
  <select id="fPage" aria-label="Filter by page"><option value="">All pages</option>${pageOptions}</select>
  <select id="fTheme" aria-label="Filter by theme"><option value="">All themes</option><option value="dark">Dark</option><option value="light">Light</option></select>
  <select id="fVp" aria-label="Filter by resolution"><option value="">All resolutions</option><option value="1920x1080">1920×1080</option><option value="1536x864">1536×864</option><option value="1366x768">1366×768</option><option value="1280x720">1280×720</option><option value="1024x768">1024×768</option><option value="390x844">390×844</option></select>
  <select id="fKind" aria-label="Filter by state or findings"><option value="">All captures</option><option value="state">Deterministic states only</option><option value="findings">With contrast findings</option><option value="overflow">With overflow</option></select>
  <button id="fReset" type="button">Reset</button>
</div>
<div class="grid" id="grid"></div>
<script>
const SHOTS = ${safeData};
const grid = document.getElementById('grid');
const summary = document.getElementById('summary');
function render() {
  const fp = document.getElementById('fPage').value;
  const ft = document.getElementById('fTheme').value;
  const fv = document.getElementById('fVp').value;
  const fk = document.getElementById('fKind').value;
  const shown = SHOTS.filter((s) =>
    (!fp || s.name === fp) &&
    (!ft || s.theme === ft) &&
    (!fv || s.vp === fv) &&
    (!fk || (fk === 'state' && Boolean(s.state)) || (fk === 'findings' && s.findings > 0) || (fk === 'overflow' && s.overflow))
  );
  while (grid.firstChild) grid.removeChild(grid.firstChild);
  for (const s of shown) {
    const fig = document.createElement('figure');
    if (s.findings > 0 || s.overflow) fig.className = 'has-issue';
    const img = document.createElement('img');
    img.src = s.file;
    img.loading = 'lazy';
    img.alt = s.name + ' ' + s.theme + ' ' + s.vp + (s.state ? ' ' + s.state : '');
    const cap = document.createElement('figcaption');
    const b = document.createElement('b');
    b.textContent = s.name;
    cap.appendChild(b);
    cap.appendChild(document.createTextNode(' · ' + s.theme + ' · ' + s.vp + (s.state ? ' · ' + s.state : '')));
    if (s.findings > 0) {
      const t = document.createElement('span');
      t.className = 'tag err';
      t.textContent = s.findings + ' contrast';
      cap.appendChild(t);
    } else if (s.overflow) {
      const t = document.createElement('span');
      t.className = 'tag err';
      t.textContent = 'overflow';
      cap.appendChild(t);
    }
    fig.appendChild(img);
    fig.appendChild(cap);
    grid.appendChild(fig);
  }
  summary.textContent = 'Showing ' + shown.length + ' of ' + SHOTS.length + ' screenshots (offline, zero external CDN).';
}
for (const id of ['fPage', 'fTheme', 'fVp', 'fKind']) document.getElementById(id).addEventListener('change', render);
document.getElementById('fReset').addEventListener('click', () => {
  for (const id of ['fPage', 'fTheme', 'fVp', 'fKind']) document.getElementById(id).value = '';
  render();
});
render();
</script></body></html>`;
}

async function captureStateShots(browser, origin, outDir, shots) {
  const specs = [
    {
      name: 'Documents', state: 'populated-library', file: 'documents.html',
      overrides: {
        '/api/documents/folders': (r) => r.fulfill({ json: { ok: true, folders: [{ id: 'f-1', label: 'Work Notes', path: '/synthetic/work-notes', files: 14, chunks: 68 }] } }),
        '/api/documents/status': (r) => r.fulfill({ json: { ok: true, indexedFiles: 14, totalChunks: 68, duplicates: 1, versions: 2, lastIndexed: Date.now() } }),
      },
      action: async () => {},
    },
    {
      name: 'File Organizer', state: 'organization-preview', file: 'organize.html',
      overrides: {
        '/api/organize/folders': (r) => r.fulfill({ json: { ok: true, folders: [{ id: 'org-1', label: 'Downloads', path: '/synthetic/downloads' }] } }),
        '/api/organize/status': (r) => r.fulfill({ json: { ok: true, strategies: [{ id: 'by_type', label: 'By file type' }], recovery: [], batches: [] } }),
      },
      action: async (page) => {
        await page.evaluate(() => {
          const b = document.getElementById('activeFolderBadge'); if (b) b.textContent = 'Downloads';
          const k1 = document.getElementById('kpiFiles'); if (k1) k1.textContent = '42';
          const k2 = document.getElementById('kpiSize'); if (k2) k2.textContent = '128 MB';
          const tb = document.getElementById('previewBody');
          if (tb) {
            tb.replaceChildren();
            const rows = [
              ['invoice-2026-11.pdf', 'Documents/Invoices/invoice-2026-11.pdf', '240 KB', 'Invoice pattern', 'Ready'],
              ['resume-draft-v2.docx', 'Documents/Resumes/resume-draft-v2.docx', '82 KB', 'Resume keyword', 'Ready'],
            ];
            for (const r of rows) {
              const tr = document.createElement('tr');
              const td0 = document.createElement('td');
              const chk = document.createElement('input'); chk.type = 'checkbox'; chk.checked = true; td0.appendChild(chk);
              tr.appendChild(td0);
              for (const val of r) { const td = document.createElement('td'); td.textContent = val; tr.appendChild(td); }
              tb.appendChild(tr);
            }
          }
        });
      },
    },
    {
      name: 'Workflows', state: 'workflow-builder', file: 'workflows.html',
      action: async (page) => { await page.locator('#tabBuilder').click(); },
    },
    {
      name: 'Command Deck', state: 'approval-dialog', file: 'desktop.html',
      overrides: {
        '/api/desktop': (r) => r.fulfill({
          json: {
            available: true, mic: false, phase: 'approval', busy: true, text: 'Approval pending.', lastMs: 120, recent: [],
            approval: { id: 'ap-demo', description: 'Run local command: echo hello', preview: { kind: 'shell', summary: 'Prints hello to stdout' } },
          },
        }),
      },
      action: async (page) => { await page.waitForTimeout(150); },
    },
    {
      name: 'Assistant Chat', state: 'memory-drawer', file: 'index.html?drawer=memory',
      action: async (page) => { await page.locator('#panelMemory').waitFor({ state: 'visible' }).catch(() => {}); },
    },
    {
      name: 'Assistant Chat', state: 'tasks-drawer', file: 'index.html?drawer=tasks',
      action: async (page) => { await page.locator('#panelTasks').waitFor({ state: 'visible' }).catch(() => {}); },
    },
    {
      name: 'Assistant Chat', state: 'reminders-drawer', file: 'index.html?drawer=reminders',
      action: async (page) => { await page.locator('#panelReminders').waitFor({ state: 'visible' }).catch(() => {}); },
    },
    {
      name: 'Voice Calibration', state: 'recognition-step', file: 'voice-setup.html',
      action: async (page) => { await page.locator('.step-tab[data-step="3"]').click(); },
    },
    {
      name: 'Command Deck', state: 'model-unavailable', file: 'desktop.html',
      action: async (page) => { await page.locator('#modelButton').click(); await page.waitForTimeout(150); },
    },
    {
      name: 'File Organizer', state: 'recovery-required', file: 'organize.html',
      action: async (page) => {
        await page.evaluate(() => {
          const panel = document.getElementById('recoveryPanel');
          const count = document.getElementById('recoveryCount');
          const list = document.getElementById('recoveryList');
          if (panel) panel.hidden = false;
          if (count) count.textContent = '1';
          if (list) {
            const p = document.createElement('p');
            p.className = 'notice';
            p.textContent = 'Interrupted move awaiting manual review: report.pdf → Archive/report.pdf';
            list.replaceChildren(p);
          }
        });
      },
    },
  ];

  for (const spec of specs) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
    await mockApi(page, origin, spec.overrides || {});
    await page.goto(`${origin}/${spec.file}`, { waitUntil: 'load' });
    await page.waitForTimeout(220);
    await spec.action(page);
    await page.waitForTimeout(120);
    const fname = `state-${slugify(spec.state)}-dark-1280x720.png`;
    await page.screenshot({ path: path.join(outDir, fname), fullPage: true, animations: 'disabled' });
    shots.push({ name: spec.name, theme: 'dark', vp: '1280x720', state: spec.state, file: fname, findings: 0, overflow: false });
    await page.close();
  }
}

(async () => {
  const configuredDir = process.env.QUASNOOZE_VISUAL_DIR;
  const outDir = configuredDir
    ? path.resolve(configuredDir)
    : await fs.mkdtemp(path.join(os.tmpdir(), 'quasnooze-phase76-'));
  await fs.mkdir(outDir, { recursive: true });
  const root = path.resolve(__dirname, '../public');
  const server = await startStaticServer(root);
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;

  const geometry = [];
  const darkContrast = [];
  const lightContrast = [];
  const focusResults = [];
  const brokenControls = [];
  const perf = [];
  const shots = [];
  const allPageErrors = [];

  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.QUASNOOZE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.QUASNOOZE_CHROMIUM_EXECUTABLE } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    // 1. All 9 themed pages × 6 viewports × 2 themes = 108 screenshots
    for (const pg of THEMED_PAGES) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await mockApi(page, origin);
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      // Install Web Vitals / Long Task observer before navigation
      await page.addInitScript(() => {
        window.__qzPerf = { fcp: null, cls: 0, longTasks: 0 };
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.name === 'first-contentful-paint') window.__qzPerf.fcp = Math.round(entry.startTime);
            }
          }).observe({ type: 'paint', buffered: true });
        } catch {}
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) window.__qzPerf.cls += entry.value;
            }
          }).observe({ type: 'layout-shift', buffered: true });
        } catch {}
        try {
          new PerformanceObserver((list) => {
            window.__qzPerf.longTasks += list.getEntries().length;
          }).observe({ type: 'longtask', buffered: true });
        } catch {}
      });

      const t0 = Date.now();
      await page.goto(`${origin}/${pg.file}`, { waitUntil: 'load' });
      await page.waitForTimeout(350);
      const wallMs = Date.now() - t0;

      const navPerf = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const heap = performance.memory ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 100) / 100 : null;
        return {
          domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
          loadMs: nav ? Math.round(nav.loadEventEnd) : null,
          fcpMs: window.__qzPerf?.fcp ?? null,
          cls: Math.round((window.__qzPerf?.cls ?? 0) * 10000) / 10000,
          longTasks: window.__qzPerf?.longTasks ?? null,
          usedHeapMB: heap,
        };
      });
      perf.push({ page: pg.file, wallMs, ...navPerf });

      for (const theme of ['dark', 'light']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        await page.waitForTimeout(60);

        // Run WCAG 2.2 AA contrast & focus/controls audit once per page/theme at 1280x720
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.waitForTimeout(60);
        const refShot = `${slugify(pg.file)}-${theme}-1280x720.png`;
        const cRes = await auditContrastInPage(page, { file: pg.file, viewport: '1280x720', theme, screenshot: refShot });
        const fcRes = await checkFocusAndControls(page, { file: pg.file, theme });

        if (theme === 'dark') darkContrast.push({ page: pg.file, theme, ...cRes });
        else lightContrast.push({ page: pg.file, theme, ...cRes });
        focusResults.push({ page: pg.file, theme, focusChecked: fcRes.focusChecked, focusMissing: fcRes.focusMissing });
        for (const bc of fcRes.brokenControls) brokenControls.push({ page: pg.file, theme, ...bc });

        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await page.waitForTimeout(60);
          const g = await page.evaluate((meta) => {
            const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
            const bar = document.getElementById('qzShellBar');
            const main = document.querySelector('main');
            const barRect = bar ? bar.getBoundingClientRect() : null;
            const mainRect = main ? main.getBoundingClientRect() : null;
            const navAboveMain = bar && main ? barRect.bottom <= mainRect.top + 3 : true;
            const centerOffset = meta.centered && mainRect
              ? Math.round(Math.abs((mainRect.left + mainRect.width / 2) - (window.innerWidth / 2)))
              : 0;
            const skipHref = document.querySelector('.qz-skip-link')?.getAttribute('href') || null;
            const skipTargetOk = skipHref && skipHref.startsWith('#') ? Boolean(document.getElementById(skipHref.slice(1))) : false;
            return {
              overflow,
              navAboveMain,
              barWidth: barRect ? Math.round(barRect.width) : null,
              mainWidth: mainRect ? Math.round(mainRect.width) : null,
              centerOffset,
              skipTargetOk,
            };
          }, { centered: Boolean(pg.centered) });

          geometry.push({ page: pg.file, viewport: vp.tag, theme, ...g, pageErrors });
          const fname = `${slugify(pg.file)}-${theme}-${vp.tag}.png`;
          await page.screenshot({ path: path.join(outDir, fname), fullPage: true, animations: 'disabled' });
          shots.push({
            name: pg.name,
            theme,
            vp: vp.tag,
            file: fname,
            findings: vp.tag === '1280x720' ? cRes.violations.length : 0,
            overflow: g.overflow,
          });
        }
      }

      if (pageErrors.length) {
        allPageErrors.push({ page: pg.file, errors: pageErrors });
      }
      await page.close();
    }

    // 2. Standalone visualizer × 6 viewports = 6 screenshots
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      await mockApi(page, origin);
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.addInitScript(() => {
        window.__qzPerf = { fcp: null, cls: 0, longTasks: 0 };
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.name === 'first-contentful-paint') window.__qzPerf.fcp = Math.round(entry.startTime);
            }
          }).observe({ type: 'paint', buffered: true });
        } catch {}
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) window.__qzPerf.cls += entry.value;
            }
          }).observe({ type: 'layout-shift', buffered: true });
        } catch {}
        try {
          new PerformanceObserver((list) => {
            window.__qzPerf.longTasks += list.getEntries().length;
          }).observe({ type: 'longtask', buffered: true });
        } catch {}
      });
      const t0 = Date.now();
      await page.goto(`${origin}/${VISUALIZER_PAGE.file}`, { waitUntil: 'load' });
      await page.waitForTimeout(250);
      const wallMs = Date.now() - t0;
      const navPerf = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        return {
          domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
          loadMs: nav ? Math.round(nav.loadEventEnd) : null,
          fcpMs: window.__qzPerf?.fcp ?? null,
          cls: Math.round((window.__qzPerf?.cls ?? 0) * 10000) / 10000,
          longTasks: window.__qzPerf?.longTasks ?? null,
        };
      });
      perf.push({ page: VISUALIZER_PAGE.file, wallMs, ...navPerf });
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(60);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        geometry.push({ page: VISUALIZER_PAGE.file, viewport: vp.tag, theme: 'dark', overflow, navAboveMain: true, skipTargetOk: true, centerOffset: 0, pageErrors });
        const fname = `${slugify(VISUALIZER_PAGE.file)}-dark-${vp.tag}.png`;
        await page.screenshot({ path: path.join(outDir, fname), fullPage: true, animations: 'disabled' });
        shots.push({ name: VISUALIZER_PAGE.name, theme: 'dark', vp: vp.tag, file: fname, findings: 0, overflow });
      }
      if (pageErrors.length) allPageErrors.push({ page: VISUALIZER_PAGE.file, errors: pageErrors });
      await page.close();
    }

    // 3. Repeated 5-run cold File Organizer FCP probe (separates runner noise from real regressions)
    const organizerColdSamples = [];
    for (let run = 0; run < 5; run += 1) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const p = await ctx.newPage();
      await p.addInitScript(() => {
        window.__qzFcp = null;
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (entry.name === 'first-contentful-paint') window.__qzFcp = Math.round(entry.startTime);
            }
          }).observe({ type: 'paint', buffered: true });
        } catch {}
      });
      await p.goto(`${origin}/organize.html`, { waitUntil: 'load' });
      await p.waitForTimeout(200);
      const fcp = await p.evaluate(() => window.__qzFcp);
      if (typeof fcp === 'number') organizerColdSamples.push(fcp);
      await ctx.close();
    }
    const sortedOrg = [...organizerColdSamples].sort((a, b) => a - b);
    const organizerFcpProbe = {
      runs: organizerColdSamples.length,
      samplesMs: organizerColdSamples,
      medianMs: sortedOrg.length ? sortedOrg[Math.floor((sortedOrg.length - 1) * 0.5)] : null,
      p95Ms: sortedOrg.length ? sortedOrg[Math.min(sortedOrg.length - 1, Math.floor((sortedOrg.length - 1) * 0.95))] : null,
      note: 'Repeated cold Chromium runs to separate runner scheduling jitter from real regressions.',
    };

    // 4. 10 deterministic state screenshots
    await captureStateShots(browser, origin, outDir, shots);

    // Aggregate violations for quality gate
    const darkViolations = darkContrast.flatMap((c) => c.violations);
    const lightViolations = lightContrast.flatMap((c) => c.violations);
    const overflowViolations = geometry.filter((g) => g.overflow);
    const navOverlapViolations = geometry.filter((g) => g.navAboveMain === false);
    const skipLinkViolations = geometry.filter((g) => g.skipTargetOk === false);
    const centeringViolations = geometry.filter((g) => g.centerOffset >= 24 && parseInt(g.viewport.split('x')[0], 10) >= 960);
    const focusViolations = focusResults.flatMap((f) => f.focusMissing);

    const darkChecked = darkContrast.reduce((a, c) => a + c.checked, 0);
    const darkPassed = darkContrast.reduce((a, c) => a + c.passed, 0);
    const lightChecked = lightContrast.reduce((a, c) => a + c.checked, 0);
    const lightPassed = lightContrast.reduce((a, c) => a + c.passed, 0);
    const totalFailures = darkViolations.length + lightViolations.length + overflowViolations.length +
      navOverlapViolations.length + skipLinkViolations.length + centeringViolations.length +
      focusViolations.length + brokenControls.length + allPageErrors.length;

    const summary = {
      status: totalFailures === 0 ? 'pass' : 'fail',
      environment: { platform: process.platform, node: process.version, browser: await browser.version(), backend: 'synthetic loopback mock server' },
      screenshots: {
        total: shots.length,
        themedMatrix: THEMED_PAGES.length * VIEWPORTS.length * 2,
        visualizerMatrix: VIEWPORTS.length,
        deterministicStates: shots.filter((s) => Boolean(s.state)).length,
      },
      pagesTested: THEMED_PAGES.length + 1,
      viewportCombinations: VIEWPORTS.length,
      contrast: {
        dark: { checked: darkChecked, passed: darkPassed, failed: darkViolations.length },
        light: { checked: lightChecked, passed: lightPassed, failed: lightViolations.length },
      },
      overflowCount: overflowViolations.length,
      navOverlapCount: navOverlapViolations.length,
      skipLinkFailures: skipLinkViolations.length,
      centeringFailures: centeringViolations.length,
      focusFailures: focusViolations.length,
      brokenControls: brokenControls.length,
      pageErrors: allPageErrors.length,
      perf,
      organizerFcpProbe,
      remainingManualValidation: [
        'Physical Windows 10/11 desktop visual inspection',
        'Screen-reader pass (Narrator / NVDA / JAWS)',
        'Physical microphone & native Windows speech recognition check',
        'Live Ollama qwen3:4b acceptance evaluation (Phase 6.9)',
      ],
    };

    // Always write ALL JSON artifacts, contact sheets, and offline filterable gallery (even on failure).
    await fs.writeFile(path.join(outDir, 'geometry.json'), JSON.stringify(geometry, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(outDir, 'dark-contrast.json'), JSON.stringify(darkContrast, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(outDir, 'light-contrast.json'), JSON.stringify(lightContrast, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(outDir, 'focus-checks.json'), JSON.stringify({ focusResults, brokenControls }, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(outDir, 'perf.json'), JSON.stringify(perf, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), { mode: 0o600 });

    const pageNames = [...THEMED_PAGES.map((p) => p.name), VISUALIZER_PAGE.name];
    await fs.writeFile(path.join(outDir, 'gallery.html'), buildFilterableGallery(shots, pageNames), { mode: 0o600 });
    await fs.writeFile(
      path.join(outDir, 'contact-dark-1280x720.html'),
      buildContactSheet('Quasnooze Dark Theme · 1280×720', shots.filter((s) => s.theme === 'dark' && s.vp === '1280x720' && !s.state)),
      { mode: 0o600 },
    );
    await fs.writeFile(
      path.join(outDir, 'contact-light-1280x720.html'),
      buildContactSheet('Quasnooze Light Theme · 1280×720', shots.filter((s) => s.theme === 'light' && s.vp === '1280x720' && !s.state)),
      { mode: 0o600 },
    );
    await fs.writeFile(
      path.join(outDir, 'contact-mobile-390x844.html'),
      buildContactSheet('Quasnooze Mobile · 390×844', shots.filter((s) => s.vp === '390x844' && !s.state)),
      { mode: 0o600 },
    );

    // Human-readable Markdown summary for both CI logs and GitHub Actions job summary
    const mdLines = [
      `## Phase 7.6 Visual & Accessibility Quality Gate — **${summary.status.toUpperCase()}**`,
      '',
      `- **Screenshots generated:** ${summary.screenshots.total} (${summary.screenshots.themedMatrix} themed matrix + ${summary.screenshots.visualizerMatrix} visualizer + ${summary.screenshots.deterministicStates} deterministic states)`,
      `- **Pages tested:** ${summary.pagesTested} · **Viewports:** ${VIEWPORTS.map((v) => v.tag).join(', ')}`,
      `- **Dark theme contrast (WCAG 2.2 AA):** ${darkPassed}/${darkChecked} passed, **${darkViolations.length} failed**`,
      `- **Light theme contrast (WCAG 2.2 AA):** ${lightPassed}/${lightChecked} passed, **${lightViolations.length} failed**`,
      `- **Overflow:** ${overflowViolations.length} · **Nav overlap:** ${navOverlapViolations.length} · **Skip-link failures:** ${skipLinkViolations.length} · **Centering failures:** ${centeringViolations.length}`,
      `- **Focus indicator failures:** ${focusViolations.length} · **Broken controls:** ${brokenControls.length} · **Page errors:** ${allPageErrors.length}`,
      '',
      '### Contrast Findings by Page',
      '| Page | Dark checked | Dark failed | Light checked | Light failed |',
      '|---|---:|---:|---:|---:|',
      ...THEMED_PAGES.map((p) => {
        const d = darkContrast.find((x) => x.page === p.file);
        const l = lightContrast.find((x) => x.page === p.file);
        return `| \`${p.file}\` | ${d?.checked ?? 0} | ${d?.violations.length ?? 0} | ${l?.checked ?? 0} | ${l?.violations.length ?? 0} |`;
      }),
      '',
      '### Frontend Performance (Chromium Lab CI · 1280×720)',
      '| Page | FCP (ms) | Load (ms) | CLS | Long tasks |',
      '|---|---:|---:|---:|---:|',
      ...perf.map((p) => `| \`${p.page}\` | ${p.fcpMs ?? 'n/a'} | ${p.loadMs ?? 'n/a'} | ${p.cls} | ${p.longTasks ?? 'n/a'} |`),
      '',
      `- **Organizer 5-run cold FCP probe:** median **${organizerFcpProbe.medianMs ?? 'n/a'} ms**, p95 **${organizerFcpProbe.p95Ms ?? 'n/a'} ms**, samples: \`[${organizerFcpProbe.samplesMs.join(', ')}]\``,
      '',
    ];

    if (darkViolations.length || lightViolations.length) {
      mdLines.push('### Sample Confirmed Contrast Violations (first 30)');
      mdLines.push('| Theme | Page | Selector | Name | FG | BG | Ratio | Target | Screenshot |');
      mdLines.push('|---|---|---|---|---|---|---:|---:|---|');
      for (const v of [...lightViolations, ...darkViolations].slice(0, 30)) {
        mdLines.push(`| ${v.theme} | \`${v.page}\` | \`${v.selector}\` | ${v.accessibleName.replace(/\|/g, '/')} | \`${v.fg}\` | \`${v.bg}\` (${v.bgSource}) | ${v.ratio}:1 | ${v.threshold}:1 | \`${v.screenshot}\` |`);
      }
      mdLines.push('');
    }
    if (overflowViolations.length) {
      mdLines.push('### Overflow Violations');
      for (const o of overflowViolations.slice(0, 20)) mdLines.push(`- ${o.page} (${o.theme}, ${o.viewport})`);
      mdLines.push('');
    }
    if (focusViolations.length) {
      mdLines.push('### Focus Indicator Violations');
      for (const f of focusViolations.slice(0, 20)) mdLines.push(`- ${f.page} (${f.theme}) \`${f.selector}\` "${f.text}" (outline: ${f.outline})`);
      mdLines.push('');
    }
    mdLines.push('### Remaining Manual Validation');
    for (const item of summary.remainingManualValidation) mdLines.push(`- ${item}`);
    mdLines.push('');

    const mdReport = mdLines.join('\n');
    console.log(mdReport);
    console.log(JSON.stringify(summary, null, 2));

    if (process.env.GITHUB_STEP_SUMMARY) {
      await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, mdReport + '\n');
    }

    if (totalFailures > 0) {
      for (const v of [...lightViolations, ...darkViolations].slice(0, 15)) {
        console.log(`::error::contrast ${v.theme} ${v.page} ${v.selector} "${v.text}" fg=${v.fg} bg=${v.bg} ratio=${v.ratio}:1 target=${v.threshold}:1`);
      }
      for (const bc of brokenControls.slice(0, 10)) {
        console.log(`::error::control ${bc.theme} ${bc.page} ${bc.selector}: ${bc.reason}`);
      }
      const msg = `Phase 7.6 quality gate failed: darkContrast=${darkViolations.length}, lightContrast=${lightViolations.length}, overflow=${overflowViolations.length}, navOverlap=${navOverlapViolations.length}, skipLink=${skipLinkViolations.length}, centering=${centeringViolations.length}, focus=${focusViolations.length}, brokenControls=${brokenControls.length}, pageErrors=${allPageErrors.length}`;
      console.log(`::error::${msg}`);
      process.exitCode = 1;
    }
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.log(`::error::Phase 7.6 visual gate crashed: ${err && err.message ? err.message : err}`);
  console.error(err);
  process.exitCode = 1;
});
