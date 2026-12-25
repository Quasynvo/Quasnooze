// Optional developer & CI check: requires Playwright (or playwright-core), not a runtime dependency.
// Serves static UI from public/ with synthetic loopback /api/* responses (or connects to QUASNOOZE_UI_BASE).
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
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

function startStaticServer(root) {
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    const rel = pathname === '/' ? '/desktop.html' : pathname;
    const file = path.resolve(root, '.' + rel);
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function mockApiRoute(page, origin, stateRef) {
  return page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) { await route.abort(); return; }
    if (!url.pathname.startsWith('/api/')) { await route.continue(); return; }

    if (url.pathname === '/api/desktop') {
      if (req.method() === 'POST') {
        const body = req.postDataJSON() || {};
        if (body.command) {
          stateRef.current = {
            ...stateRef.current,
            text: `It is ${new Date().toLocaleTimeString()}`,
            lastMs: 4,
            recent: [{ command: body.command, ok: true, ms: 4 }, ...stateRef.current.recent].slice(0, 10),
          };
        }
        if (body.control === 'listen') stateRef.current = { ...stateRef.current, mic: true, phase: 'listening' };
        if (body.control === 'mute') stateRef.current = { ...stateRef.current, mic: false, phase: 'muted' };
        if (body.approval) stateRef.current = { ...stateRef.current, approval: null, busy: false, phase: 'muted' };
      }
      await route.fulfill({ json: stateRef.current });
      return;
    }
    if (url.pathname === '/api/models') {
      await route.fulfill({ status: 503, json: { models: [], error: 'Ollama unreachable (synthetic test)' } });
      return;
    }
    if (url.pathname === '/api/health') {
      await route.fulfill({ json: { ok: true, provider: 'ollama', model: 'qwen3:4b', owner: 'local', auth: false } });
      return;
    }
    if (url.pathname === '/api/sessions') {
      await route.fulfill({ json: [{ id: 's-1', title: 'Synthetic session', updated: Date.now() }] });
      return;
    }
    if (url.pathname.startsWith('/api/sessions/')) {
      await route.fulfill({ json: { id: 's-1', title: 'Synthetic session', messages: [] } });
      return;
    }
    if (url.pathname === '/api/events') {
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: ': synthetic\n\n' });
      return;
    }
    if (url.pathname === '/api/memory') {
      await route.fulfill({ json: { facts: [{ text: '<img src=x onerror="window.INJECTED=1">Safe fact' }] } });
      return;
    }
    if (url.pathname === '/api/tasks') {
      await route.fulfill({ json: [{ id: 't-1', title: 'Review invoice summary', done: false }] });
      return;
    }
    if (url.pathname === '/api/reminders') {
      await route.fulfill({ json: { pending: [{ id: 'r-1', text: 'Stand up and stretch', at: Date.now() + 3600_000 }] } });
      return;
    }
    if (url.pathname === '/api/cost') {
      await route.fulfill({ json: { totalUsd: 0, turns: 0, localTurns: 0 } });
      return;
    }
    await route.fulfill({ json: { ok: true } });
  });
}

(async () => {
  const externalBase = process.env.QUASNOOZE_UI_BASE || process.env.PINCH_UI_BASE || '';
  const screenshotDir = process.env.QUASNOOZE_UI_SCREENSHOT_DIR || '';
  const root = path.resolve(__dirname, '../public');
  const server = externalBase ? null : await startStaticServer(root);
  const base = externalBase || `http://127.0.0.1:${server.address().port}`;
  const origin = new URL(base).origin;
  const errors = [];
  const passed = [];
  let browser;

  if (screenshotDir) {
    await fs.mkdir(screenshotDir, { recursive: true });
  }

  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.QUASNOOZE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.QUASNOOZE_CHROMIUM_EXECUTABLE } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    const stateRef = {
      current: { available: false, mic: false, phase: 'unavailable', text: 'Ready', lastMs: 1, recent: [], approval: null },
    };

    // 1. Command Deck (desktop.html)
    const deck = await browser.newPage({ viewport: { width: 1568, height: 1000 } });
    deck.on('pageerror', (e) => errors.push(`desktop.html: ${e.message}`));
    if (!externalBase) await mockApiRoute(deck, origin, stateRef);
    await deck.goto(`${base}/desktop.html`);
    await deck.getByText('LOCAL SERVICE CONNECTED', { exact: true }).waitFor();
    assert.equal(await deck.locator('#micState').textContent(), 'OFF');
    assert.match(await deck.locator('#notice').textContent(), /not running/);
    await deck.locator('#command').fill('what time is it');
    await deck.locator('#runButton').click();
    await deck.waitForFunction(() => document.querySelector('#result').textContent.startsWith('It is'));
    assert.match(await deck.locator('#resultKind').textContent(), /NO LLM/);
    await deck.locator('#modelButton').click();
    await deck.locator('#modelFeedback').getByText(/no available models|unreachable/).waitFor();
    assert.equal(await deck.locator('#saveModel').isDisabled(), true);
    await deck.locator('[data-close="modelDialog"]').click();
    await deck.locator('#nativeHelp').click();
    assert.equal(await deck.locator('#nativeDialog').isVisible(), true);
    await deck.locator('[data-close="nativeDialog"]').click();
    for (const width of [1568, 1024, 768, 390]) {
      await deck.setViewportSize({ width, height: 1000 });
      assert.equal(await deck.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `desktop.html horizontal overflow at ${width}`);
    }
    await deck.setViewportSize({ width: 1568, height: 1000 });
    if (process.env.PINCH_UI_SCREENSHOT) await deck.screenshot({ path: process.env.PINCH_UI_SCREENSHOT, fullPage: true });
    if (screenshotDir) await deck.screenshot({ path: path.join(screenshotDir, 'desktop-1568.png'), fullPage: true });
    passed.push('desktop.html: clock fast path, native-unavailable state, model failure, dialogs, 1568/1024/768/390 layout');

    // 2. XSS rendering safety on desktop.html
    const xss = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    xss.on('pageerror', (e) => errors.push(`xss: ${e.message}`));
    await xss.route('**/api/desktop', (r) => r.fulfill({ json: { available: false, mic: false, phase: 'attention', text: '<img src=x onerror="window.INJECTED=1">', lastMs: 1, recent: [{ command: '<script>window.INJECTED=1</script>', ok: false, ms: 1 }] } }));
    await xss.goto(`${base}/desktop.html`);
    await xss.getByText('LOCAL SERVICE CONNECTED', { exact: true }).waitFor();
    assert.equal(await xss.evaluate(() => window.INJECTED), undefined);
    assert.match(await xss.locator('#result').textContent(), /<img/);
    passed.push('desktop.html: text-only XSS rendering safety');

    // 3. Chat & Memory/Tasks/Reminders Drawer (index.html)
    if (!externalBase) {
      const chat = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      chat.on('pageerror', (e) => errors.push(`index.html: ${e.message}`));
      await mockApiRoute(chat, origin, stateRef);
      await chat.goto(`${base}/index.html`);
      await chat.locator('#memBtn').click();
      await chat.locator('#tasksView').getByText('Review invoice summary').waitFor();
      await chat.locator('#remindersView').getByText(/Stand up and stretch/).waitFor();
      await chat.locator('#facts').getByText(/Safe fact/).waitFor();
      assert.equal(await chat.evaluate(() => window.INJECTED), undefined, 'XSS executed in memory drawer');
      for (const width of [1280, 768, 390]) {
        await chat.setViewportSize({ width, height: 900 });
        assert.equal(await chat.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `index.html horizontal overflow at ${width}`);
      }
      await chat.setViewportSize({ width: 1280, height: 900 });
      if (screenshotDir) await chat.screenshot({ path: path.join(screenshotDir, 'index-drawer-1280.png'), fullPage: true });
      passed.push('index.html: memory/tasks/reminders drawer, XSS-safe rendering, 1280/768/390 layout');
    }

    // 4. Static Conversation Preview (cosmic.html?demo=1) & Voice Surface (voice.html)
    for (const screen of [
      { file: 'cosmic.html?demo=1', shot: 'cosmic-demo-1280.png' },
      { file: 'visualizer.html', shot: 'visualizer-1280.png' },
      { file: 'voice.html', shot: 'voice-1280.png' },
    ]) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      p.on('pageerror', (e) => errors.push(`${screen.file}: ${e.message}`));
      if (!externalBase) await mockApiRoute(p, origin, stateRef);
      const resp = await p.goto(`${base}/${screen.file}`);
      if (resp && resp.status() === 404) {
        await p.close();
        continue;
      }
      await p.waitForTimeout(300);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${screen.file} horizontal overflow at 1280`);
      if (screenshotDir) await p.screenshot({ path: path.join(screenshotDir, screen.shot), fullPage: true });
      passed.push(`${screen.file}: renders without page errors or overflow`);
      await p.close();
    }

    assert.deepEqual(errors, []);
    console.log(JSON.stringify({
      status: 'pass',
      environment: {
        platform: process.platform,
        node: process.version,
        browser: await browser.version(),
        backend: externalBase ? `external (${externalBase})` : 'synthetic loopback mock server; no native host/model',
      },
      passed,
      limitations: [
        'Automated Chromium checks are not proof of native Windows voice host, microphone hardware, or screen-reader pass.',
      ],
    }, null, 2));
  } finally {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
