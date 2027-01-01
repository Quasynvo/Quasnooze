// Optional developer & CI check: requires the pinned CI tooling in
// .github/ci-tools (playwright-core + lighthouse), not a runtime dependency.
// Measures the AI Trust Challenge landing page (intro state) with Lighthouse
// against a local server mounted at /Quasnooze/ (the GitHub Pages project
// shape), using the Chromium installed by the desktop-ui CI job. Chromium is
// spawned directly with a remote-debugging port (Lighthouse v13 connects via
// puppeteer-core to an already-running browser).
//
// Scores are printed as ::notice:: annotations and the full JSON/HTML reports
// are saved under QUASNOOZE_CHALLENGE_SCREENSHOT_DIR for artifact upload.
// The gate is deliberately catastrophic-only (any category < 0.50): shared CI
// runners make performance scores noisy, and the point of this step is a
// recorded measurement, not a 95-point beauty contest. One navigation run —
// treat the performance number as indicative, not a lab-grade median.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('playwright-core')); }

const SITE_ROOT = path.resolve(__dirname, '../site');
let SHOT_DIR = process.env.QUASNOOZE_CHALLENGE_SCREENSHOT_DIR;
const BASE = '/Quasnooze';
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
const MIN_SCORE = 0.5;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function startSiteServer(root) {
  const server = http.createServer(async (req, res) => {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
    catch { res.writeHead(400); res.end('bad request'); return; }
    if (pathname === BASE) pathname = `${BASE}/`;
    if (pathname.startsWith(`${BASE}/`)) pathname = pathname.slice(BASE.length) || '/';
    const rel = pathname === '/' ? '/index.html' : pathname;
    const file = path.resolve(root, `.${rel}`);
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      try {
        const body = await fs.readFile(path.join(file, 'index.html'));
        res.writeHead(200, { 'content-type': MIME['.html'] });
        res.end(body);
      } catch { res.writeHead(404); res.end('not found'); }
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForDevTools(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) { lastError = err; }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Chromium DevTools endpoint did not come up on port ${port}: ${lastError?.message || 'timeout'}`);
}

function stopProcess(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    const force = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
    child.once('exit', () => { clearTimeout(force); resolve(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(force); resolve(); }
  });
}

(async () => {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  const server = await startSiteServer(SITE_ROOT);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const targetUrl = `${origin}${BASE}/challenge/`;
  const debugPort = await freePort();
  const chromePath = process.env.QUASNOOZE_CHROMIUM_EXECUTABLE || chromium.executablePath();
  let chrome;
  try {
    chrome = spawn(chromePath, [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      `--remote-debugging-port=${debugPort}`,
      '--remote-debugging-address=127.0.0.1',
      '--user-data-dir=' + path.join(os.tmpdir(), `quasnooze-lighthouse-profile-${process.pid}`),
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let chromeLog = '';
    chrome.stderr.on('data', (chunk) => { chromeLog = (chromeLog + chunk).slice(-2000); });
    await waitForDevTools(debugPort);

    if (!SHOT_DIR) SHOT_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'quasnooze-challenge-screenshots-'));

    // ESM import by file URL: resolves the pinned ci-tools copy regardless of
    // NODE_PATH (ESM ignores NODE_PATH) or a stray local node_modules.
    const lighthouseModulePath = path.join(__dirname, '..', '.github', 'ci-tools', 'node_modules', 'lighthouse', 'core', 'index.js');
    const lighthouse = (await import(pathToFileURL(lighthouseModulePath).href)).default;

    const result = await lighthouse(targetUrl, {
      port: debugPort,
      hostname: '127.0.0.1',
      logLevel: 'error',
      output: ['json', 'html'],
      onlyCategories: CATEGORIES,
    });
    assert.ok(result?.lhr, 'Lighthouse returned no result');
    const { lhr, report } = result;
    const [jsonReport, htmlReport] = Array.isArray(report) ? report : [JSON.stringify(lhr), report];
    // mkdtemp gives a private, unpredictable report dir (and a CodeQL-safe sink).
    const reportDir = await fs.mkdtemp(path.join(SHOT_DIR, 'lighthouse-'));
    await fs.writeFile(path.join(reportDir, 'challenge.report.json'), jsonReport);
    if (htmlReport) await fs.writeFile(path.join(reportDir, 'challenge.report.html'), htmlReport);

    const failures = [];
    for (const id of CATEGORIES) {
      const score = lhr.categories?.[id]?.score;
      assert.equal(typeof score, 'number', `Lighthouse category "${id}" has no score`);
      console.log(`::notice title=challenge-lighthouse::${id}: ${Math.round(score * 100)}/100`);
      console.log(`ok - lighthouse ${id}: ${Math.round(score * 100)}/100`);
      if (score < MIN_SCORE) failures.push(`${id} ${Math.round(score * 100)}/100 < ${MIN_SCORE * 100}`);
    }
    if (failures.length > 0) {
      console.log(`::error title=challenge-lighthouse::below catastrophic floor: ${failures.join('; ')}`);
      process.exitCode = 1;
      return;
    }
    console.log(`challenge Lighthouse measurement complete (all categories >= ${MIN_SCORE * 100}; reports in ${reportDir})`);
  } catch (err) {
    console.log(`::error title=challenge-lighthouse::${String(err?.message || err).replace(/%/g, '%25').replace(/\n/g, '%0A').slice(0, 900)}`);
    throw err;
  } finally {
    await stopProcess(chrome);
    server.close();
  }
})().catch((err) => {
  console.error('challenge Lighthouse measurement FAILED:', err);
  process.exit(1);
});
