// Optional developer & CI check: requires Playwright (or playwright-core), not a runtime dependency.
// Drives the real AI Trust Challenge page (site/challenge/) in Chromium under a
// /Quasnooze/ base path (the GitHub Pages project-site shape) and exercises the
// full loop: intro -> seeded decks -> live engine verdicts -> scoring ->
// results card, plus deep links, invalid params, clipboard/share fallbacks,
// keyboard play, double-submit guards, refresh/back-forward, reduced motion,
// JS-disabled fallback, and viewport overflow. Any request leaving the local
// origin fails the run — the challenge is a zero-network page by design.
// Screenshots land in QUASNOOZE_CHALLENGE_SCREENSHOT_DIR (default:
// /tmp/quasnooze-challenge-screenshots) for artifact upload/inspection.
// Each section emits a ::notice:: annotation as it passes and the catch block
// emits one ::error:: annotation naming the failing section, so CI failure
// output stays diagnosable from annotations alone.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('playwright-core')); }

const SITE_ROOT = path.resolve(__dirname, '../site');
const SHOT_DIR = process.env.QUASNOOZE_CHALLENGE_SCREENSHOT_DIR || path.join(os.tmpdir(), 'quasnooze-challenge-screenshots');
const BASE = '/Quasnooze';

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
    // GitHub Pages project sites mount the repo under /<repo>/ — mirror that.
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
      // Directory URLs (/challenge/) resolve through their index.html.
      try {
        const body = await fs.readFile(path.join(file, 'index.html'));
        res.writeHead(200, { 'content-type': MIME['.html'] });
        res.end(body);
      } catch { res.writeHead(404); res.end('not found'); }
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const errors = [];
const consoleErrors = [];
const failedResponses = [];
const externalRequests = [];
const nonGetRequests = [];

// Chromium logs this when a cross-document view transition (the site's
// `@view-transition { navigation: auto }`) aborts during back/forward
// navigation. It is browser-internal graceful degradation — page state is
// unaffected (the history section's assertions pass) — so it is not counted
// as a page error. Everything else still fails the zero-error contract.
const BENIGN_PAGE_ERROR = /Transition was aborted because of invalid state\. ViewTransition opt-in disabled/;

function attachDiagnostics(page, origin, label) {
  page.on('pageerror', (e) => { if (!BENIGN_PAGE_ERROR.test(e.message)) errors.push(`${label}: ${e.message}`); });
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !BENIGN_PAGE_ERROR.test(msg.text())) consoleErrors.push(`${label}: ${msg.text()}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/favicon')) {
      failedResponses.push(`${label}: ${res.status()} ${res.url()}`);
    }
  });
  return page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('blob:') || url.startsWith('data:')) { await route.continue(); return; }
    if (new URL(url).origin !== origin) {
      externalRequests.push(`${label}: ${req.method()} ${url}`);
      await route.abort();
      return;
    }
    if (req.method() !== 'GET' && req.method() !== 'HEAD') {
      nonGetRequests.push(`${label}: ${req.method()} ${url}`);
    }
    await route.continue();
  });
}

const answerBtn = (page, verdict) => page.locator(`.challenge-answer[data-verdict="${verdict}"]`);
// The verdict badge is CSS-uppercased; innerText returns rendered text, so
// read textContent for the label contract ('Contradicted', not 'CONTRADICTED').
const badgeText = (page) => page.locator('#feedbackBadge').evaluate((el) => (el.textContent || '').trim());
const feedbackVisible = (page) => page.locator('#feedback').waitFor({ state: 'visible' });
const liveText = (page) => page.locator('#liveAnnounce').evaluate((el) => el.textContent || '');
// announce() clears then sets the live region after a 30 ms tick (assistive-tech
// nudge), so reads must wait for the text to land rather than assuming sync.
async function expectLive(page, pattern, label) {
  await page.waitForFunction(
    (src) => new RegExp(src).test(document.querySelector('#liveAnnounce')?.textContent || ''),
    pattern.source,
    { timeout: 5000 },
  );
  assert.match(await liveText(page), pattern, label);
}

async function playDeck(page, picker, { total }) {
  const seen = { claims: [], badges: [], correct: 0 };
  for (let i = 0; i < total; i += 1) {
    seen.claims.push(await page.locator('#claimText').innerText());
    await answerBtn(page, picker(i)).click();
    await feedbackVisible(page);
    seen.badges.push(await badgeText(page));
    const you = await page.locator('#feedbackYou').innerText();
    if (/— correct\./.test(you)) seen.correct += 1;
    assert.equal(await answerBtn(page, 'verified').isDisabled(), true, 'answer buttons disabled after answering');
    await page.locator('#nextBtn').click();
  }
  await page.locator('#resultPanel').waitFor({ state: 'visible' });
  return seen;
}

async function assertResults(page, total, correct, label) {
  const title = await page.locator('#resultTitle').innerText();
  assert.equal(title, `You scored ${correct}/${total}`, `${label}: result title`);
  const pills = await page.locator('#resultBreakdown .pill').allInnerTexts();
  let sumTotal = 0; let sumCorrect = 0;
  for (const pill of pills) {
    const m = pill.match(/(\d+)\/(\d+)\s*$/);
    assert.ok(m, `${label}: breakdown pill parses: ${pill}`);
    sumCorrect += Number(m[1]); sumTotal += Number(m[2]);
  }
  assert.equal(sumTotal, total, `${label}: breakdown denominators sum to deck size`);
  assert.equal(sumCorrect, correct, `${label}: breakdown numerators sum to correct count`);
  await page.waitForFunction(() => document.querySelector('#downloadCardBtn')?.href?.startsWith('blob:'));
}

async function assertNoOverflow(page, label) {
  const dims = await page.evaluate(() => ({
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0),
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(dims.scrollWidth <= dims.clientWidth + 2, `${label}: horizontal overflow (${dims.scrollWidth} > ${dims.clientWidth})`);
}

let currentSection = 'startup';
const passed = [];
function sectionPassed(label) {
  passed.push(label);
  console.log(`ok - ${label}`);
  console.log(`::notice title=challenge-e2e::passed: ${label.replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
}
function section(name) { currentSection = name; }

(async () => {
  await fs.mkdir(SHOT_DIR, { recursive: true });
  const server = await startSiteServer(SITE_ROOT);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const challengeUrl = (suffix = '') => `${origin}${BASE}/challenge/${suffix}`;
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.QUASNOOZE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.QUASNOOZE_CHROMIUM_EXECUTABLE } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    // ── Full seeded run: every card answered, rotation picker ──────────────
    section('full-run');
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(20000);
    await attachDiagnostics(page, origin, 'full-run');
    await page.goto(challengeUrl('?seed=alpha&mode=full'));
    await page.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cardHeading').innerText(), 'Challenge 1 of 12');
    for (const v of ['verified', 'contradicted', 'unverified']) {
      const btn = answerBtn(page, v);
      assert.equal(await btn.evaluate((el) => el.tagName), 'BUTTON', `${v} answer is a real <button>`);
      assert.equal(await btn.isEnabled(), true, `${v} answer enabled before answering`);
    }
    const rotation = ['verified', 'contradicted', 'unverified'];
    const t0 = Date.now();
    const run1 = await playDeck(page, (i) => rotation[i % 3], { total: 12 });
    const scriptedMs = Date.now() - t0;
    await assertResults(page, 12, run1.correct, 'full alpha run');
    assert.ok(new Set(run1.badges).size >= 2, 'full deck shows more than one verdict kind');
    await page.screenshot({ path: path.join(SHOT_DIR, 'results-1440x900.png'), fullPage: true });
    sectionPassed(`full 12-card seeded run completes; score title + breakdown agree (${run1.correct}/12 correct under rotation picker; scripted automation took ${scriptedMs} ms — not a usability timing)`);

    // Result-card PNG: real download, PNG signature + 1200x630 IHDR.
    section('result-card-png');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#downloadCardBtn').click(),
    ]);
    assert.equal(download.suggestedFilename(), 'quasnooze-ai-trust-challenge.png');
    const pngPath = path.join(SHOT_DIR, 'result-card.png');
    await download.saveAs(pngPath);
    const png = await fs.readFile(pngPath);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'download is a PNG');
    assert.equal(png.readUInt32BE(16), 1200, 'card width 1200');
    assert.equal(png.readUInt32BE(20), 630, 'card height 630');
    assert.ok(png.length > 5000, `card PNG has rendered content (${png.length} bytes)`);
    sectionPassed('result card downloads as a real 1200x630 PNG');

    // Replay reproduces the identical deck.
    section('replay');
    await page.locator('#replayBtn').click();
    await page.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#claimText').innerText(), run1.claims[0], 'replay first claim matches');
    assert.equal(await page.locator('#scoreChip').innerText(), 'Score 0/0');
    sectionPassed('replay restarts the same seeded deck');
    await page.close();

    // ── Reproducibility: same seed, second page load, identical claims ─────
    section('seed-reproducibility');
    const page2 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page2.setDefaultTimeout(20000);
    await attachDiagnostics(page2, origin, 'seed-repro');
    await page2.goto(challengeUrl('?seed=alpha&mode=full'));
    await page2.locator('#playPanel').waitFor({ state: 'visible' });
    const run2 = await playDeck(page2, (i) => rotation[i % 3], { total: 12 });
    assert.deepEqual(run2.claims, run1.claims, 'same seed => same deck, card for card');
    assert.equal(run2.correct, run1.correct, 'same seed + same picks => same score');
    sectionPassed('seed reproducibility across page loads (identical 12 claims)');
    await page2.close();

    // ── Quick mode via intro button + shown seed lands in the URL ──────────
    section('quick-intro');
    const page3 = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    page3.setDefaultTimeout(20000);
    await attachDiagnostics(page3, origin, 'quick-intro');
    await page3.goto(challengeUrl());
    await page3.locator('#introPanel').waitFor({ state: 'visible' });
    const shownSeed = await page3.locator('#seedLabel').innerText();
    assert.ok(shownSeed.trim().length > 0, 'intro shows a seed');
    await page3.locator('#startQuickBtn').click();
    await page3.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await page3.locator('#cardHeading').innerText(), 'Challenge 1 of 5');
    const urlAfterStart = page3.url();
    assert.ok(urlAfterStart.includes(`seed=${encodeURIComponent(shownSeed)}`), `URL carries the shown seed: ${urlAfterStart}`);
    assert.ok(urlAfterStart.includes('mode=quick'), 'URL carries mode=quick');
    // Keyboard play: keys 1/2/3 answer; focus moves to Next; live region speaks.
    await page3.keyboard.press('2');
    await feedbackVisible(page3);
    assert.equal(await page3.evaluate(() => document.activeElement.id), 'nextBtn', 'focus moves to Next after answering');
    await expectLive(page3, /correct|engine says/, 'live region announces the outcome');
    await page3.locator('#nextBtn').click();
    assert.equal(await page3.locator('#cardHeading').innerText(), 'Challenge 2 of 5');
    for (let i = 1; i < 5; i += 1) {
      await answerBtn(page3, rotation[i % 3]).click();
      await feedbackVisible(page3);
      await page3.locator('#nextBtn').click();
    }
    await page3.locator('#resultPanel').waitFor({ state: 'visible' });
    const quickTitle = await page3.locator('#resultTitle').innerText();
    assert.match(quickTitle, /^You scored \d\/5$/, 'quick results title');
    sectionPassed('intro quick-start uses the displayed seed; keyboard 1/2/3 answers; focus + live region behave');
    await page3.close();

    // ── Single scenarios: every verdict, wrong-then-right via replay ───────
    section('single-scenarios');
    const page4 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page4.setDefaultTimeout(20000);
    await attachDiagnostics(page4, origin, 'single-case');

    await page4.goto(challengeUrl('#case=F01'));
    await page4.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await page4.locator('#cardHeading').innerText(), 'Single scenario');
    await answerBtn(page4, 'verified').click(); // F01 is contradicted — wrong on purpose
    await feedbackVisible(page4);
    assert.equal(await badgeText(page4), 'Contradicted');
    assert.match(await page4.locator('#feedbackYou').innerText(), /engine says Contradicted/);
    assert.equal(await answerBtn(page4, 'verified').getAttribute('aria-checked'), 'true', 'picked answer is aria-checked');
    assert.ok((await answerBtn(page4, 'contradicted').getAttribute('class')).includes('is-correct'), 'true verdict highlighted');
    assert.ok((await answerBtn(page4, 'verified').getAttribute('class')).includes('is-wrong'), 'wrong pick highlighted');
    await page4.locator('#nextBtn').click();
    await assertResults(page4, 1, 0, 'F01 wrong pick');
    await page4.locator('#replayBtn').click();
    await answerBtn(page4, 'contradicted').click();
    await feedbackVisible(page4);
    await page4.locator('#nextBtn').click();
    await assertResults(page4, 1, 1, 'F01 correct on replay');
    sectionPassed('single-scenario deep link: wrong pick marked, replay corrects, 0/1 then 1/1');

    await page4.goto(challengeUrl('#case=F18'));
    await page4.locator('#playPanel').waitFor({ state: 'visible' });
    await answerBtn(page4, 'unverified').click();
    await feedbackVisible(page4);
    assert.equal(await badgeText(page4), 'Unverified');
    assert.match(await page4.locator('#feedbackYou').innerText(), /— correct\./);
    sectionPassed('#case=F18 judged Unverified live by the engine');

    await page4.goto(challengeUrl('#case=C01'));
    await page4.locator('#playPanel').waitFor({ state: 'visible' });
    await answerBtn(page4, 'verified').click();
    await feedbackVisible(page4);
    assert.equal(await badgeText(page4), 'Verified');
    assert.match(await page4.locator('#feedbackYou').innerText(), /— correct\./);
    sectionPassed('#case=C01 judged Verified live by the engine');
    await page4.close();

    // ── Double-submit guard: synchronous double click records one answer ───
    section('double-submit');
    const page5 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page5.setDefaultTimeout(20000);
    await attachDiagnostics(page5, origin, 'double-submit');
    await page5.goto(challengeUrl('#case=F01'));
    await page5.locator('#playPanel').waitFor({ state: 'visible' });
    await page5.evaluate(() => {
      document.querySelector('[data-verdict="verified"]').click();
      document.querySelector('[data-verdict="contradicted"]').click();
      document.querySelector('[data-verdict="unverified"]').click();
    });
    await feedbackVisible(page5);
    assert.equal(await page5.locator('#scoreChip').innerText(), 'Score 0/1', 'triple-click recorded exactly one answer');
    await page5.keyboard.press('3'); // ignored: already answered
    assert.equal(await page5.locator('#scoreChip').innerText(), 'Score 0/1');
    sectionPassed('double-submit/rapid clicks record a single answer (busy+answered guard)');
    await page5.close();

    // ── Invalid params degrade to intro / defaults, never to a broken page ─
    section('invalid-params');
    const page6 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page6.setDefaultTimeout(20000);
    await attachDiagnostics(page6, origin, 'invalid-params');
    for (const suffix of ['#case=F99', '#case=weird!!chars', '?seed=&mode=bogus', '?mode=full']) {
      await page6.goto(challengeUrl(suffix));
      await page6.locator('#introPanel').waitFor({ state: 'visible' });
    }
    await page6.goto(challengeUrl('?seed=alpha&mode=bogus'));
    await page6.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await page6.locator('#cardHeading').innerText(), 'Challenge 1 of 5', 'bogus mode falls back to quick');
    sectionPassed('invalid params: unknown case / empty seed / missing seed -> intro; bogus mode -> quick default');
    await page6.close();

    // ── Refresh restarts the same seeded deck at card 1 ────────────────────
    section('refresh');
    const page7 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page7.setDefaultTimeout(20000);
    await attachDiagnostics(page7, origin, 'refresh');
    await page7.goto(challengeUrl('?seed=gamma&mode=quick'));
    await page7.locator('#playPanel').waitFor({ state: 'visible' });
    const firstClaim = await page7.locator('#claimText').innerText();
    await answerBtn(page7, 'contradicted').click();
    await feedbackVisible(page7);
    await page7.reload();
    await page7.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await page7.locator('#cardHeading').innerText(), 'Challenge 1 of 5');
    assert.equal(await page7.locator('#claimText').innerText(), firstClaim, 'refresh replays the same seeded deck from card 1');
    assert.equal(await page7.locator('#scoreChip').innerText(), 'Score 0/0');
    sectionPassed('refresh mid-challenge restarts the identical seeded deck (URL-addressed state)');
    await page7.close();

    // ── Back / forward across distinct challenge URLs ──────────────────────
    section('history');
    const page8 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page8.setDefaultTimeout(20000);
    await attachDiagnostics(page8, origin, 'history');
    await page8.goto(challengeUrl());
    await page8.locator('#introPanel').waitFor({ state: 'visible' });
    await page8.goto(challengeUrl('?seed=delta&mode=quick'));
    await page8.locator('#playPanel').waitFor({ state: 'visible' });
    await page8.goBack();
    await page8.locator('#introPanel').waitFor({ state: 'visible' });
    await page8.goForward();
    await page8.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await page8.locator('#cardHeading').innerText(), 'Challenge 1 of 5');
    sectionPassed('browser back/forward restores intro <-> challenge states cleanly');
    await page8.close();

    // ── Clipboard success, scenario-link copy, share paths ─────────────────
    section('clipboard-share');
    const page9 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page9.setDefaultTimeout(20000);
    await page9.addInitScript(() => {
      try {
        window.__copied = [];
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async (t) => { window.__copied.push(String(t)); } },
        });
      } catch (e) { window.__stubError = String(e); }
    });
    await attachDiagnostics(page9, origin, 'clipboard');
    await page9.goto(challengeUrl('#case=F01'));
    assert.equal(await page9.evaluate(() => window.__stubError || ''), '', 'clipboard stub installed');
    await page9.locator('#playPanel').waitFor({ state: 'visible' });
    await answerBtn(page9, 'contradicted').click();
    await feedbackVisible(page9);
    await page9.locator('#shareScenarioBtn').click();
    await page9.waitForFunction(() => window.__copied?.length > 0);
    const copiedAfterScenario = await page9.evaluate(() => window.__copied);
    assert.ok(copiedAfterScenario[0].endsWith('#case=F01'), `scenario link copied: ${copiedAfterScenario[0]}`);
    await page9.locator('#nextBtn').click();
    await page9.locator('#resultPanel').waitFor({ state: 'visible' });
    await page9.locator('#copyResultBtn').click();
    await page9.waitForFunction(() => window.__copied?.length > 1);
    const copiedAfterResult = await page9.evaluate(() => window.__copied);
    assert.match(copiedAfterResult[1], /I scored 1\/1 on the Quasnooze AI Trust Challenge/);
    assert.ok(copiedAfterResult[1].includes('#case=F01'), `single-scenario result text links the scenario: ${copiedAfterResult[1]}`);
    assert.equal(await page9.locator('#copyResultBtn').innerText(), 'Copied ✓');
    sectionPassed('clipboard success: scenario link + result text copied with button confirmation');

    // Share resolves: no clipboard fallback. Share cancels (AbortError): no
    // fallback, no error. Share rejects otherwise: clipboard fallback engages.
    await page9.evaluate(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'share', {
        configurable: true, writable: true,
        value: async (data) => { window.__shared = data; },
      });
    });
    await page9.locator('#shareResultBtn').click();
    await page9.waitForFunction(() => Boolean(window.__shared));
    assert.equal(await page9.evaluate(() => window.__copied.length), 0, 'successful share skips clipboard');

    await page9.evaluate(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'share', {
        configurable: true, writable: true,
        value: async () => { throw new DOMException('cancelled', 'AbortError'); },
      });
    });
    await page9.locator('#shareResultBtn').click();
    await page9.waitForTimeout(300);
    assert.equal(await page9.evaluate(() => window.__copied.length), 0, 'cancelled share falls back to nothing');

    await page9.evaluate(() => {
      window.__copied = [];
      Object.defineProperty(navigator, 'share', {
        configurable: true, writable: true,
        value: async () => { throw new TypeError('share unavailable'); },
      });
    });
    await page9.locator('#shareResultBtn').click();
    await page9.waitForFunction(() => window.__copied?.length > 0);
    sectionPassed('Web Share: success and user-cancel are silent; hard failure falls back to clipboard copy');
    await page9.close();

    // Clipboard hard failure: writeText throws and execCommand fails.
    section('clipboard-failure');
    const page10 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page10.setDefaultTimeout(20000);
    await page10.addInitScript(() => {
      try {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async () => { throw new Error('denied'); } },
        });
      } catch (e) { window.__stubError = String(e); }
    });
    await attachDiagnostics(page10, origin, 'clipboard-fail');
    await page10.goto(challengeUrl('#case=C01'));
    assert.equal(await page10.evaluate(() => window.__stubError || ''), '', 'failing-clipboard stub installed');
    await page10.locator('#playPanel').waitFor({ state: 'visible' });
    await answerBtn(page10, 'verified').click();
    await feedbackVisible(page10);
    await page10.locator('#nextBtn').click();
    await page10.evaluate(() => { document.execCommand = () => false; });
    await page10.locator('#copyResultBtn').click();
    await page10.waitForFunction(() => /Copy failed/.test(document.querySelector('#copyResultBtn')?.textContent || ''));
    await expectLive(page10, /Copy failed/, 'live region announces the copy failure');
    sectionPassed('clipboard hard failure surfaces an honest message (button + live region), no crash');
    await page10.close();

    // ── Reduced motion: playable, media query honoured ─────────────────────
    section('reduced-motion');
    const rmContext = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
    const rmPage = await rmContext.newPage();
    rmPage.setDefaultTimeout(20000);
    await attachDiagnostics(rmPage, origin, 'reduced-motion');
    await rmPage.goto(challengeUrl('#case=F18'));
    await rmPage.locator('#playPanel').waitFor({ state: 'visible' });
    assert.equal(await rmPage.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
    await answerBtn(rmPage, 'unverified').click();
    await feedbackVisible(rmPage);
    await rmPage.locator('#nextBtn').click();
    await rmPage.locator('#resultPanel').waitFor({ state: 'visible' });
    sectionPassed('reduced-motion context: full single-scenario loop still works');
    await rmContext.close();

    // ── Demo recording: a paced real playthrough saved as demo-session.webm ─
    // Artifact for the launch kit's GIF/MP4 derivation (docs/launch/README.md);
    // recorded from the shipped page, never fabricated.
    section('demo-recording');
    const videoDir = path.join(SHOT_DIR, 'video');
    await fs.mkdir(videoDir, { recursive: true });
    const videoCtx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      recordVideo: { dir: videoDir, size: { width: 1280, height: 720 } },
    });
    const videoPage = await videoCtx.newPage();
    videoPage.setDefaultTimeout(20000);
    await attachDiagnostics(videoPage, origin, 'demo-recording');
    await videoPage.goto(challengeUrl('?seed=alpha&mode=quick'));
    await videoPage.locator('#playPanel').waitFor({ state: 'visible' });
    await videoPage.waitForTimeout(900);
    for (let i = 0; i < 5; i += 1) {
      await videoPage.waitForTimeout(1100); // reading the card
      await answerBtn(videoPage, rotation[i % 3]).click();
      await feedbackVisible(videoPage);
      await videoPage.waitForTimeout(1500); // reading the verdict + explanation
      await videoPage.locator('#nextBtn').click();
    }
    await videoPage.locator('#resultPanel').waitFor({ state: 'visible' });
    await videoPage.waitForTimeout(1800); // dwell on the result card
    await videoPage.screenshot({ path: path.join(SHOT_DIR, 'demo-results-1280x720.png') });
    const rawVideoPath = await videoPage.video().path();
    await videoPage.close();
    await videoCtx.close();
    const demoWebm = path.join(SHOT_DIR, 'demo-session.webm');
    await fs.rename(rawVideoPath, demoWebm);
    assert.ok((await fs.stat(demoWebm)).size > 50_000, 'demo video has recorded content');
    sectionPassed('demo session recorded to demo-session.webm (real paced playthrough, 1280x720)');

    // ── Viewport matrix: screenshots + overflow at every launch size ───────
    section('viewport-matrix');
    const sizes = [
      [320, 568], [375, 812], [390, 844], [768, 1024], [1366, 768], [1440, 900], [1920, 1080],
    ];
    for (const [w, h] of sizes) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const vp = await ctx.newPage();
      vp.setDefaultTimeout(20000);
      await attachDiagnostics(vp, origin, `viewport-${w}x${h}`);
      await vp.goto(challengeUrl('?seed=alpha&mode=quick'));
      await vp.locator('#playPanel').waitFor({ state: 'visible' });
      await assertNoOverflow(vp, `${w}x${h} play`);
      await vp.screenshot({ path: path.join(SHOT_DIR, `play-${w}x${h}.png`), fullPage: true });
      await answerBtn(vp, 'contradicted').click();
      await feedbackVisible(vp);
      await assertNoOverflow(vp, `${w}x${h} feedback`);
      if (w === 390 || w === 1440) {
        await vp.screenshot({ path: path.join(SHOT_DIR, `feedback-${w}x${h}.png`), fullPage: true });
      }
      await ctx.close();
    }
    sectionPassed('viewport matrix 320/375/390/768/1366/1440/1920: no horizontal overflow in play or feedback; screenshots captured');

    // Results panel at phone + desktop widths.
    section('results-viewports');
    for (const [w, h] of [[390, 844], [1440, 900]]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const rp = await ctx.newPage();
      rp.setDefaultTimeout(20000);
      await attachDiagnostics(rp, origin, `results-${w}x${h}`);
      await rp.goto(challengeUrl('#case=C01'));
      await rp.locator('#playPanel').waitFor({ state: 'visible' });
      await answerBtn(rp, 'verified').click();
      await feedbackVisible(rp);
      await rp.locator('#nextBtn').click();
      await rp.locator('#resultPanel').waitFor({ state: 'visible' });
      await assertNoOverflow(rp, `${w}x${h} results`);
      await rp.screenshot({ path: path.join(SHOT_DIR, `results-${w}x${h}.png`), fullPage: true });
      await ctx.close();
    }
    sectionPassed('results panel screenshots at 390x844 and 1440x900 with no horizontal overflow');

    // Skip link is the first Tab stop (site-wide chrome a11y contract).
    section('tab-order');
    const page12 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page12.setDefaultTimeout(20000);
    await attachDiagnostics(page12, origin, 'tab-order');
    await page12.goto(challengeUrl());
    await page12.locator('#introPanel').waitFor({ state: 'visible' });
    // Headless Chromium may surface a browser-chrome Tab boundary (BODY)
    // before the first page stop; step over it like the desktop a11y script.
    for (let i = 0; i < 3; i += 1) {
      await page12.keyboard.press('Tab');
      const onBody = await page12.evaluate(() => document.activeElement === document.body);
      if (!onBody) break;
    }
    const firstStop = await page12.evaluate(() => document.activeElement.getAttribute('href'));
    assert.equal(firstStop, '#main-content', 'first page Tab stop is the skip link');
    sectionPassed('keyboard: first page Tab stop is the skip-to-content link');
    await page12.close();

    // ── JavaScript disabled: honest noscript fallback, no dead controls ────
    section('noscript');
    const noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    const noJsPage = await noJs.newPage();
    await noJsPage.goto(challengeUrl());
    const noscriptText = await noJsPage.locator('noscript').innerText();
    assert.match(noscriptText, /needs JavaScript/, 'noscript fallback explains the JS requirement');
    await noJsPage.screenshot({ path: path.join(SHOT_DIR, 'noscript-390x844.png'), fullPage: true });
    sectionPassed('JavaScript disabled: noscript fallback renders');
    await noJs.close();

    // ── Zero-network + quiet-console contract ──────────────────────────────
    section('zero-network-contract');
    assert.deepEqual(externalRequests, [], 'no external requests of any kind');
    assert.deepEqual(nonGetRequests, [], 'no non-GET requests to the local origin');
    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `no console errors: ${consoleErrors.join(' | ')}`);
    assert.deepEqual(failedResponses, [], `no failed responses: ${failedResponses.join(' | ')}`);
    sectionPassed('zero external requests, zero non-GET requests, zero page/console errors, zero failed responses');

    console.log(`challenge UI checks passed (${passed.length} groups)`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
})().catch((err) => {
  const oneLine = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').slice(0, 900);
  const diag = [
    errors[0] ? `pageerror: ${errors[0]}` : '',
    consoleErrors[0] ? `console: ${consoleErrors[0]}` : '',
    failedResponses[0] ? `response: ${failedResponses[0]}` : '',
    externalRequests[0] ? `external: ${externalRequests[0]}` : '',
  ].filter(Boolean).join(' ');
  console.log(`::error title=challenge-e2e::FAILED [${currentSection}] ${oneLine(err?.message || err)} ${oneLine(diag)}`);
  console.error('challenge UI checks FAILED:', err);
  console.error('page errors:', errors);
  console.error('console errors:', consoleErrors);
  console.error('failed responses:', failedResponses);
  console.error('external requests:', externalRequests);
  process.exit(1);
});
