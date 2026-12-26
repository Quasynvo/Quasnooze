// Phase 7.5 CI visual regression matrix, geometry checks, rendered light-theme contrast
// checks, and real Chromium browser performance measurements (not a runtime dependency).
const assert = require('node:assert/strict');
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

const PAGES = [
  { file: 'desktop.html', name: 'Command Deck', shell: false },
  { file: 'index.html', name: 'Assistant Chat', shell: true },
  { file: 'voice-setup.html', name: 'Voice Calibration', shell: true, centered: true },
  { file: 'voice.html', name: 'Voice Chat', shell: true, centered: true },
  { file: 'cosmic.html?demo=1', name: 'Voice Stage', shell: true },
  { file: 'documents.html', name: 'Documents', shell: true },
  { file: 'organize.html', name: 'File Organizer', shell: true },
  { file: 'workflows.html', name: 'Workflows', shell: true },
  { file: 'onboarding.html', name: 'Onboarding', shell: true, centered: true },
  { file: 'visualizer.html', name: 'Visualizer Embed', shell: false },
];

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

function mockApi(page, origin) {
  return page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { await route.abort(); return; }
    if (!url.pathname.startsWith('/api/')) { await route.continue(); return; }
    const p = url.pathname;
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
    return route.fulfill({ json: { ok: true, folders: [], items: [], workflows: [], runs: [], steps: [] } });
  });
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

(async () => {
  const configuredDir = process.env.QUASNOOZE_VISUAL_DIR;
  const outDir = configuredDir
    ? path.resolve(configuredDir)
    : await fs.mkdtemp(path.join(os.tmpdir(), 'quasnooze-phase75-'));
  await fs.mkdir(outDir, { recursive: true });
  const root = path.resolve(__dirname, '../public');
  const server = await startStaticServer(root);
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;

  const geometry = [];
  const contrastFindings = [];
  const perf = [];
  const shots = [];

  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.QUASNOOZE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.QUASNOOZE_CHROMIUM_EXECUTABLE } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    for (const pg of PAGES) {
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
      await page.waitForTimeout(250);
      const wallMs = Date.now() - t0;

      // Real browser performance metrics
      const navPerf = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 100) / 100 : null;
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

      // Check all 6 viewports in Dark theme
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(100);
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
            skipTargetOk: meta.file === 'visualizer.html' ? true : skipTargetOk,
          };
        }, { file: pg.file, centered: Boolean(pg.centered) });

        geometry.push({ page: pg.file, viewport: vp.tag, theme: 'dark', ...g, pageErrors });
        assert.equal(pageErrors.length, 0, `${pg.file} page errors: ${pageErrors.join('; ')}`);
        assert.equal(g.overflow, false, `${pg.file} horizontal overflow at ${vp.tag} (dark)`);
        if (pg.shell) {
          assert.equal(g.navAboveMain, true, `${pg.file} shell bar overlaps or sits beside <main> at ${vp.tag}`);
          assert.equal(g.skipTargetOk, true, `${pg.file} missing valid skip link target at ${vp.tag}`);
        }
        if (pg.centered && vp.width >= 960) {
          assert.equal(g.centerOffset < 24, true, `${pg.file} not centered at ${vp.tag} (offset ${g.centerOffset}px)`);
        }

        // Capture dark screenshots at 1280x720 (all pages) and 1920x1080 / 390x844 (key pages)
        const capture = vp.tag === '1280x720' || (['desktop.html', 'voice-setup.html', 'index.html', 'cosmic.html?demo=1'].includes(pg.file) && ['1920x1080', '390x844'].includes(vp.tag));
        if (capture) {
          const fname = `${pg.file.replace(/[^a-z0-9]+/gi, '-')}-dark-${vp.tag}.png`;
          await page.screenshot({ path: path.join(outDir, fname), fullPage: true });
          shots.push({ name: pg.name, theme: 'dark', vp: vp.tag, file: fname });
        }
      }

      // Light theme verification (1280x720) — rendered computed contrast check!
      if (pg.file !== 'visualizer.html') {
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
        await page.waitForTimeout(120);
        const lightCheck = await page.evaluate(() => {
          function parseRgb(s) {
            const m = String(s || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            if (!m) return null;
            return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
          }
          function lum(c) {
            const ch = [c.r, c.g, c.b].map((v) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
            });
            return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
          }
          function effBg(el) {
            let cur = el;
            while (cur) {
              const c = parseRgb(getComputedStyle(cur).backgroundColor);
              if (c && c.a > 0.7) return c;
              cur = cur.parentElement;
            }
            return { r: 244, g: 246, b: 250, a: 1 };
          }
          const samples = [];
          for (const el of document.querySelectorAll('h1, h2, h3, p, button, a')) {
            const rect = el.getBoundingClientRect();
            if (!rect.width || !rect.height) continue;
            const txt = (el.textContent || '').trim();
            if (!txt) continue;
            const fg = parseRgb(getComputedStyle(el).color);
            const bg = effBg(el);
            if (!fg || !bg) continue;
            const l1 = Math.max(lum(fg), lum(bg));
            const l2 = Math.min(lum(fg), lum(bg));
            const ratio = Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100;
            if (ratio < 3.0) {
              samples.push({ tag: el.tagName, text: txt.slice(0, 40), ratio });
            }
            if (samples.length >= 10) break;
          }
          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            lowContrastCount: samples.length,
            lowContrastSamples: samples,
          };
        });
        contrastFindings.push({ page: pg.file, theme: 'light', ...lightCheck });
        assert.equal(lightCheck.overflow, false, `${pg.file} light theme horizontal overflow at 1280x720`);
        const fname = `${pg.file.replace(/[^a-z0-9]+/gi, '-')}-light-1280x720.png`;
        await page.screenshot({ path: path.join(outDir, fname), fullPage: true });
        shots.push({ name: pg.name, theme: 'light', vp: '1280x720', file: fname });
      }

      await page.close();
    }

    // Write offline zero-CDN gallery + JSON reports
    await fs.writeFile(path.join(outDir, 'geometry.json'), JSON.stringify(geometry, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(outDir, 'light-contrast.json'), JSON.stringify(contrastFindings, null, 2), { mode: 0o600 });
    await fs.writeFile(path.join(outDir, 'perf.json'), JSON.stringify(perf, null, 2), { mode: 0o600 });

    const cards = shots.map((s) =>
      `<figure><img src="${escapeHtml(s.file)}" loading="lazy" alt="${escapeHtml(`${s.name} ${s.theme} ${s.vp}`)}"><figcaption><b>${escapeHtml(s.name)}</b> · ${escapeHtml(s.theme)} · ${escapeHtml(s.vp)}</figcaption></figure>`
    ).join('\n');
    const gallery = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Quasnooze Phase 7.5 Visual Matrix</title><style>body{margin:0;padding:24px;background:#090d1b;color:#f3f6fc;font:14px/1.4 system-ui,sans-serif}h1{margin:0 0 8px}p{color:#b1bfd6;margin:0 0 20px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:16px}figure{margin:0;background:#11192a;border:1px solid #293650;border-radius:10px;overflow:hidden}img{width:100%;display:block;border-bottom:1px solid #293650}figcaption{padding:10px 12px;font-size:13px;color:#b1bfd6}b{color:#f3f6fc}</style></head><body><h1>Quasnooze Phase 7.5 — Visual Regression Matrix</h1><p>${shots.length} captures across 10 screens, dark &amp; light themes, 6 viewports (geometry, contrast &amp; perf saved alongside).</p><div class="grid">${cards}</div></body></html>`;
    await fs.writeFile(path.join(outDir, 'gallery.html'), gallery, { mode: 0o600 });

    console.log(JSON.stringify({
      status: 'pass',
      environment: { platform: process.platform, node: process.version, browser: await browser.version(), backend: 'synthetic loopback mock server' },
      matrixChecks: geometry.length,
      screenshots: shots.length,
      lightContrastLowItems: contrastFindings.reduce((acc, c) => acc + c.lowContrastCount, 0),
      perfSummary: perf.map((p) => ({ page: p.page, loadMs: p.loadMs, fcpMs: p.fcpMs, cls: p.cls, longTasks: p.longTasks })),
    }, null, 2));
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.log(`::error::Phase 7.5 visual check failed: ${err && err.message ? err.message : err}`);
  console.error(err);
  process.exitCode = 1;
});
