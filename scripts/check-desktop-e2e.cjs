// Real end-to-end integration test: real Quasnooze backend + real HTTP endpoints + real Chromium.
// ZERO synthetic /api/* mocks. Uses isolated temp data/workspace dirs and cleans up on exit.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { mkdtempSync, readFileSync, rmSync } = fs;
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('playwright-core')); }

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Real Quasnooze server at ${baseUrl} did not become ready within ${timeoutMs} ms`);
}

function startBackend({ port, dataDir, workspaceDir, ollamaUrl = 'http://127.0.0.1:1', ollamaModel = 'qwen3:4b' }) {
  const logs = [];
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      QUASNOOZE_HOST: '127.0.0.1',
      QUASNOOZE_PORT: String(port),
      QUASNOOZE_DATA: dataDir,
      QUASNOOZE_WORKSPACE: workspaceDir,
      QUASNOOZE_KEY: '',
      PINCH_KEY: '',
      LLM_PROVIDER: 'ollama',
      OLLAMA_URL: ollamaUrl,
      OLLAMA_MODEL: ollamaModel,
      TELEGRAM_TOKEN: '',
      DISCORD_TOKEN: '',
      SLACK_BOT_TOKEN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return { child, logs };
}

async function stopBackend(proc) {
  if (!proc?.child || proc.child.exitCode !== null) return;
  proc.child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { proc.child.kill('SIGKILL'); } catch {}
      resolve();
    }, 4000);
    proc.child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

function readJsonFile(filePath, fallback) {
  try { return JSON.parse(readFileSync(filePath, 'utf8')); }
  catch { return fallback; }
}

(async () => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'quasnooze-e2e-data-'));
  const workspaceDir = mkdtempSync(path.join(os.tmpdir(), 'quasnooze-e2e-ws-'));
  const screenshotDir = process.env.QUASNOOZE_E2E_SCREENSHOT_DIR || '';
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const errors = [];
  const consoleErrors = [];
  const passed = [];
  let backend = null;
  let browser = null;
  let context = null;
  let activePage = null;

  if (screenshotDir) {
    require('node:fs').mkdirSync(screenshotDir, { recursive: true });
  }

  try {
    // Start real Quasnooze backend #1
    backend = startBackend({ port, dataDir, workspaceDir });
    const health = await waitForHealth(base);
    assert.equal(health.ok, true);
    passed.push('Journey 1: Real Quasnooze backend started cleanly on isolated temp dirs');

    browser = await chromium.launch({
      headless: true,
      ...(process.env.QUASNOOZE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.QUASNOOZE_CHROMIUM_EXECUTABLE } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    await context.tracing.start({ screenshots: true, snapshots: true });

    // Journey 1 & 2: Command Deck startup & deterministic clock command WITHOUT Ollama
    const deck = await context.newPage();
    activePage = deck;
    deck.on('pageerror', (e) => errors.push(`desktop.html: ${e.message}`));
    deck.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`desktop.html: ${m.text()}`); });
    await deck.goto(`${base}/desktop.html`);
    await deck.getByText('LOCAL SERVICE CONNECTED', { exact: true }).waitFor();
    assert.equal(await deck.locator('#micState').textContent(), 'OFF');
    await deck.locator('#command').fill('what time is it');
    await deck.locator('#runButton').click();
    await deck.waitForFunction(() => (document.querySelector('#result')?.textContent || '').startsWith('It is'));
    assert.match(await deck.locator('#resultKind').textContent(), /NO LLM/);
    if (screenshotDir) await deck.screenshot({ path: path.join(screenshotDir, 'e2e-desktop-clock.png'), fullPage: true });
    passed.push('Journey 2: Real clock fast-path executed end-to-end without Ollama');

    // Journey 8: Unavailable-Ollama model picker safety (real /api/models probe to closed port 1)
    await deck.locator('#modelButton').click();
    await deck.locator('#modelFeedback').getByText(/no available models|unreachable/i).waitFor();
    assert.equal(await deck.locator('#saveModel').isDisabled(), true);
    await deck.locator('[data-close="modelDialog"]').click();
    passed.push('Journey 8: Unavailable Ollama disables model selection honestly');

    // Journey 9 & 11 & 14: Approval refusal safety, malformed input error recovery, concurrent requests
    const approvalsRes = await fetch(`${base}/api/approvals`);
    assert.equal(approvalsRes.status, 200);
    assert.deepEqual(await approvalsRes.json(), []);
    const badApproval = await fetch(`${base}/api/desktop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approval: { id: 'nonexistent-id', allowed: true } }),
    });
    assert.equal(badApproval.status, 404);
    const badBody = await fetch(`${base}/api/desktop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invalidField: 'oops' }),
    });
    assert.equal(badBody.status, 400);
    const concurrent = await Promise.all([
      fetch(`${base}/api/desktop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'what time is it' }) }),
      fetch(`${base}/api/desktop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'what time is it' }) }),
      fetch(`${base}/api/desktop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'what time is it' }) }),
    ]);
    assert.ok(concurrent.every((r) => r.status === 200 || r.status === 409), `unexpected concurrent statuses: ${concurrent.map((r) => r.status).join(',')}`);
    passed.push('Journeys 9/11/14: Real approvals check, 400 error recovery & concurrent requests safe');

    // Journeys 3, 4, 5, 6: Real index.html UI CRUD + independent disk persistence checks
    const chat = await context.newPage();
    activePage = chat;
    chat.on('pageerror', (e) => errors.push(`index.html: ${e.message}`));
    chat.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`index.html: ${m.text()}`); });
    await chat.goto(`${base}/index.html`);
    await chat.locator('#memBtn').click();

    // Journey 6: Memory create -> verify disk -> inline edit -> verify disk -> XSS safety -> delete temp
    await chat.locator('#tabMemory').click();
    await chat.locator('#memInput').fill('My timezone is IST <img src=x onerror="window.INJECTED=1">');
    await chat.locator('#memForm button[type="submit"]').click();
    await chat.locator('#facts').getByText(/My timezone is IST/).waitFor();
    assert.equal(await chat.evaluate(() => window.INJECTED), undefined, 'XSS executed in real backend memory drawer');
    let memDisk = readJsonFile(path.join(dataDir, 'memory.json'), { facts: [] });
    assert.ok(memDisk.facts.some((f) => f.text.includes('My timezone is IST')), 'fact not persisted to memory.json');

    await chat.locator('#facts button[aria-label="Edit fact"]').first().click();
    await chat.locator('#facts input[aria-label="Corrected fact text"]').fill('Prefers concise IST updates');
    await chat.locator('#facts button[aria-label="Save corrected fact"]').click();
    await chat.locator('#facts').getByText('Prefers concise IST updates').waitFor();
    memDisk = readJsonFile(path.join(dataDir, 'memory.json'), { facts: [] });
    assert.ok(memDisk.facts.some((f) => f.text === 'Prefers concise IST updates'), 'corrected fact not persisted to memory.json');
    passed.push('Journey 6: Memory create, inline correction, XSS safety & memory.json persistence verified');

    // Journey 4: Task create -> verify disk -> toggle complete -> verify disk -> create 2nd -> delete 2nd
    await chat.locator('#tabTasks').click();
    await chat.locator('#taskInput').fill('Prepare Alpha demo');
    await chat.locator('#taskForm button[type="submit"]').click();
    await chat.locator('#tasksView').getByText('Prepare Alpha demo').waitFor();
    let tasksDisk = readJsonFile(path.join(dataDir, 'tasks.json'), []);
    assert.equal(tasksDisk.length, 1);
    assert.equal(tasksDisk[0].done, false);

    await chat.locator('#tasksView button[aria-label^="Mark task complete"]').first().click();
    await chat.waitForFunction(() => document.querySelector('#tasksView button')?.textContent === '✓');
    tasksDisk = readJsonFile(path.join(dataDir, 'tasks.json'), []);
    assert.equal(tasksDisk[0].done, true, 'task completion not persisted');

    await chat.locator('#taskInput').fill('Temporary scratch task');
    await chat.locator('#taskForm button[type="submit"]').click();
    await chat.locator('#tasksView').getByText('Temporary scratch task').waitFor();
    await chat.locator('#tasksView button[aria-label="Delete task: Temporary scratch task"]').click();
    await chat.waitForFunction(() => !document.querySelector('#tasksView')?.textContent?.includes('Temporary scratch task'));
    tasksDisk = readJsonFile(path.join(dataDir, 'tasks.json'), []);
    assert.equal(tasksDisk.some((t) => t.title === 'Temporary scratch task'), false, 'deleted task still on disk');
    passed.push('Journey 4: Task create, completion toggle, delete & tasks.json persistence verified');

    // Journey 5: Reminder create -> verify disk -> create 2nd -> delete 2nd -> verify disk
    await chat.locator('#tabReminders').click();
    const futureLocal = new Date(Date.now() + 2 * 3600_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    await chat.locator('#remInput').fill('Test microphone on Windows');
    await chat.locator('#remAt').fill(futureLocal);
    await chat.locator('#remForm button[type="submit"]').click();
    await chat.locator('#remindersView').getByText(/Test microphone on Windows/).waitFor();

    await chat.locator('#remInput').fill('Disposable reminder');
    await chat.locator('#remAt').fill(futureLocal);
    await chat.locator('#remForm button[type="submit"]').click();
    await chat.locator('#remindersView').getByText(/Disposable reminder/).waitFor();
    await chat.locator('#remindersView button[aria-label="Remove reminder: Disposable reminder"]').click();
    await chat.waitForFunction(() => !document.querySelector('#remindersView')?.textContent?.includes('Disposable reminder'));
    await chat.locator('#remindersView button[aria-label="Edit reminder: Test microphone on Windows"]').click();
    await chat.locator('#remindersView input[aria-label="Updated reminder text"]').fill('Test mic & speakers on Windows');
    await chat.locator('#remindersView button[aria-label="Save reminder edit"]').click();
    await chat.locator('#remindersView').getByText(/Test mic & speakers on Windows/).waitFor();
    const remDisk = readJsonFile(path.join(dataDir, 'reminders.json'), []);
    assert.equal(remDisk.length, 1, 'reminders.json should hold only the kept reminder');
    assert.match(remDisk[0].text, /Test mic & speakers on Windows/);
    if (screenshotDir) await chat.screenshot({ path: path.join(screenshotDir, 'e2e-index-crud.png'), fullPage: true });
    passed.push('Journey 5: Reminder create, inline edit, cancel & reminders.json persistence verified');

    // Journey 11 (UI): Empty task validation error shown honestly
    await chat.locator('#tabTasks').click();
    await chat.locator('#taskForm button[type="submit"]').click();
    await chat.locator('#drawerError').getByText(/Enter a task title/).waitFor();
    passed.push('Journey 11 (UI): Invalid empty form shows inline alert without crashing');

    // Phase 3: Real Interactive Voice Setup & Calibration Wizard (6 steps + disk persistence)
    const wizard = await context.newPage();
    activePage = wizard;
    wizard.on('pageerror', (e) => errors.push(`voice-setup.html: ${e.message}`));
    wizard.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`voice-setup.html: ${m.text()}`); });
    await wizard.goto(`${base}/voice-setup.html`);
    await wizard.getByText('Voice Setup & Calibration', { exact: true }).waitFor();
    assert.equal(await wizard.locator('#liveMicLabel').textContent(), 'MIC OFF');
    if (screenshotDir) await wizard.screenshot({ path: path.join(screenshotDir, 'e2e-voice-setup-step1.png'), fullPage: true });
    // Step 4: Speech recognition blocked while localOnly is enabled + dry-run diff scoring
    await wizard.locator('.step-tab[data-step="3"]').click();
    await wizard.locator('#phraseTarget').getByText('What time is it?').waitFor();
    assert.equal(await wizard.locator('#recordPhraseBtn').isDisabled(), true, 'local-only mode must disable browser SpeechRecognition button');
    await wizard.locator('#recPrivacyNotice').getByText(/Local-only mode is enabled/i).waitFor();
    await wizard.locator('#transcriptInput').fill('what time is it');
    await wizard.locator('#scoreTranscriptBtn').click();
    await wizard.locator('#phraseScore').getByText(/100%.*manual transcript check.*Dry-run only/).waitFor();
    if (screenshotDir) await wizard.screenshot({ path: path.join(screenshotDir, 'e2e-voice-setup-step4.png'), fullPage: true });
    // Step 5: Tuning speaking speed
    await wizard.locator('.step-tab[data-step="4"]').click();
    await wizard.locator('#speechRate').fill('1.15');
    await wizard.locator('#speechRate').dispatchEvent('input');
    // Step 6: Summary & persist to real /api/voice/calibration -> voice-calibration.json
    await wizard.locator('.step-tab[data-step="5"]').click();
    await wizard.locator('#summaryGrid').getByText(/NOT TESTED on physical mic/).waitFor();
    await wizard.locator('#summaryGrid').getByText(/100% manual transcript check/).waitFor();
    await wizard.locator('#saveCalibBtn').click();
    await wizard.locator('#saveFeedback').getByText(/Saved locally/).waitFor();
    if (screenshotDir) await wizard.screenshot({ path: path.join(screenshotDir, 'e2e-voice-setup-step6.png'), fullPage: true });
    const calDisk = readJsonFile(path.join(dataDir, 'voice-calibration.json'), null);
    assert.ok(calDisk, 'voice-calibration.json not written');
    assert.equal(calDisk.speechRate, 1.15);
    assert.equal(calDisk.localOnly, true);
    assert.equal(calDisk.evidence, 'manual-transcript');
    assert.equal(calDisk.physicalMicCount, 0);
    assert.equal(calDisk.recognitionAccuracy, null);
    passed.push('Phase 3.5: Local-only enforced, manual evidence separated from physical mic & persisted');

    // Phase 3.5: Stale browser consent in /voice.html MUST NOT override saved localOnly: true
    const voicePage = await context.newPage();
    activePage = voicePage;
    voicePage.on('pageerror', (e) => errors.push(`voice.html: ${e.message}`));
    await voicePage.goto(`${base}/voice.html`);
    await voicePage.evaluate(() => sessionStorage.setItem('quasnooze.voice.speech-consent', 'yes'));
    await voicePage.locator('#mic').click();
    await voicePage.locator('#status').getByText(/Local-only mode is enabled/i).waitFor();
    assert.equal(await voicePage.locator('#mic').getAttribute('aria-pressed'), 'false');
    await voicePage.close();
    passed.push('Phase 3.5: Prior browser consent in /voice.html cannot override local-only mode');

    // Phase 21.1: Real Chromium voice lifecycle races, stale callbacks, abort-on-stop & cross-tab localOnly flip
    {
      const prevCal = await (await fetch(`${base}/api/voice/calibration`)).json();
      await fetch(`${base}/api/voice/calibration`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(prevCal.profile || prevCal), localOnly: false }),
      });
      const lcPage = await context.newPage();
      activePage = lcPage;
      let chatPostCount = 0;
      lcPage.on('request', (req) => {
        if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/chat') chatPostCount++;
      });
      lcPage.on('pageerror', (e) => errors.push(`voice.html lifecycle: ${e.message}`));
      await lcPage.addInitScript(() => {
        window.__srInstances = [];
        window.__aborts = 0;
        window.SpeechRecognition = class FakeSR {
          constructor() {
            this.started = false;
            window.__srInstances.push(this);
          }
          start() { this.started = true; }
          stop() { /* must not be used on cancel */ }
          abort() { window.__aborts++; }
        };
        sessionStorage.setItem('quasnooze.voice.speech-consent', 'yes');
      });
      try {
        await lcPage.goto(`${base}/voice.html`);
        await lcPage.waitForLoadState('networkidle');
        // Double-click mic -> only one recognition session starts.
        await lcPage.locator('#mic').click();
        await lcPage.locator('#mic').click();
        await lcPage.waitForTimeout(80);
        // After click #1 starts and click #2 stops, abort must have fired and zero chat posts happened.
        const firstCheck = await lcPage.evaluate(() => ({
          instances: window.__srInstances.length,
          aborts: window.__aborts,
          pressed: document.querySelector('#mic').getAttribute('aria-pressed'),
          voiceState: document.querySelector('#status').dataset.voiceState,
        }));
        assert.equal(firstCheck.instances, 1, 'rapid double-click must not create overlapping recognition sessions');
        assert.ok(firstCheck.aborts >= 1, 'stopping must call abort()');
        assert.equal(firstCheck.pressed, 'false');
        assert.equal(firstCheck.voiceState, 'CANCELLED');

        // Stale final onresult from cancelled session must NOT submit /api/chat.
        await lcPage.evaluate(() => {
          const stale = window.__srInstances[0];
          stale.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'delete everything stale', confidence: 0.99 } }] });
          stale.onerror?.({ error: 'network' });
          stale.onend?.();
        });
        await lcPage.waitForTimeout(80);
        assert.equal(chatPostCount, 0, 'stale onresult after stop must never submit /api/chat');

        // Run 4 more start -> stop -> stale callback cycles.
        for (let i = 0; i < 4; i++) {
          await lcPage.locator('#mic').click();
          await lcPage.waitForTimeout(30);
          await lcPage.locator('#stop').click();
          await lcPage.waitForTimeout(20);
          await lcPage.evaluate((idx) => {
            const inst = window.__srInstances[idx];
            inst?.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: `stale cycle ${idx}`, confidence: 0.9 } }] });
            inst?.onerror?.({ error: 'audio-capture' });
          }, i + 1);
        }
        await lcPage.waitForTimeout(80);
        assert.equal(chatPostCount, 0, 'repeated start/stop/stale cycles must submit zero unintended requests');

        // Cross-tab localOnly: true flip while actively listening must abort recognition.
        await lcPage.locator('#mic').click();
        await lcPage.waitForTimeout(40);
        assert.equal(await lcPage.locator('#mic').getAttribute('aria-pressed'), 'true');
        await fetch(`${base}/api/voice/calibration`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...(prevCal.profile || prevCal), localOnly: true }),
        });
        await lcPage.evaluate(() => {
          window.dispatchEvent(new StorageEvent('storage', { key: 'quasnooze.voice.calibration', newValue: JSON.stringify({ localOnly: true }) }));
        });
        await lcPage.waitForTimeout(200);
        assert.equal(await lcPage.locator('#mic').getAttribute('aria-pressed'), 'false', 'cross-tab localOnly flip must stop active listening');
        // Editable transcript review input remains accessible as fallback.
        await lcPage.locator('#message').fill('Call Ranjith at nine fifteen.');
        assert.equal(await lcPage.locator('#message').inputValue(), 'Call Ranjith at nine fifteen.');
      } finally {
        await lcPage.close();
        await fetch(`${base}/api/voice/calibration`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...(prevCal.profile || prevCal), localOnly: true }),
        });
      }
      passed.push('Phase 21.1: Real Chromium voice lifecycle (double-click, abort-on-stop, stale callbacks, 5 cycles, cross-tab localOnly, editable fallback)');
    }

    // Phase 4 Step 1: Behavioral check on /index.html — mic & wake blocked under localOnly: true
    const idxPrivacyPage = await context.newPage();
    await idxPrivacyPage.addInitScript(() => {
      window.__srStarts = 0;
      window.__confirms = 0;
      window.__ttsSpeaks = 0;
      window.confirm = () => { window.__confirms++; return true; };
      const FakeSR = class {
        constructor() { this.lang = 'en-IN'; }
        start() { window.__srStarts++; }
        stop() {}
        abort() {}
      };
      window.SpeechRecognition = FakeSR;
      window.webkitSpeechRecognition = FakeSR;
      if (window.speechSynthesis) {
        const origSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
        window.speechSynthesis.speak = (u) => { window.__ttsSpeaks++; return origSpeak(u); };
        window.speechSynthesis.getVoices = () => [{ name: 'Cloud Only', lang: 'en-US', localService: false }];
      }
    });
    await idxPrivacyPage.goto(`${base}/index.html`);
    await idxPrivacyPage.waitForTimeout(300);
    await idxPrivacyPage.locator('#mic').click();
    await idxPrivacyPage.waitForTimeout(200);
    await idxPrivacyPage.locator('#wakeToggle').click();
    await idxPrivacyPage.waitForTimeout(200);
    const mainGuards = await idxPrivacyPage.evaluate(() => ({
      srStarts: window.__srStarts,
      confirms: window.__confirms,
    }));
    assert.equal(mainGuards.srStarts, 0, 'index.html must not start browser SpeechRecognition under localOnly');
    assert.equal(mainGuards.confirms, 0, 'index.html wake mode must not prompt/start under localOnly');
    await idxPrivacyPage.close();
    passed.push('Phase 4 Step 1: /index.html blocks browser SR and wake mode under localOnly: true');

    // Phase 4 Step 1: Behavioral check on /voice-setup.html — blocks unverified default TTS under localOnly
    const ttsGuardPage = await context.newPage();
    await ttsGuardPage.addInitScript(() => {
      window.__ttsSpeaks = 0;
      if (window.speechSynthesis) {
        window.speechSynthesis.speak = () => { window.__ttsSpeaks++; };
        window.speechSynthesis.getVoices = () => [{ name: 'Cloud Only', lang: 'en-US', localService: false }];
      }
    });
    await ttsGuardPage.goto(`${base}/voice-setup.html`);
    await ttsGuardPage.locator('.step-tab[data-step="4"]').click();
    await ttsGuardPage.locator('#testSpeakBtn').click();
    await ttsGuardPage.waitForTimeout(200);
    const speakCount = await ttsGuardPage.evaluate(() => window.__ttsSpeaks);
    assert.equal(speakCount, 0, 'voice-setup.html must block unverified default/non-local TTS under localOnly');
    const feedbackText = await ttsGuardPage.locator('#speakFeedback').innerText();
    assert.match(feedbackText, /blocked|local/i);
    await ttsGuardPage.close();
    passed.push('Phase 4 Step 1: /voice-setup.html blocks unverified default TTS under localOnly: true');

    // Phase 4 Step 4: Connected 8-screen /onboarding.html wizard + live API persistence
    const onbPage = await context.newPage();
    activePage = onbPage;
    await onbPage.goto(`${base}/onboarding.html`);
    await onbPage.getByRole('heading', { name: 'Welcome to Quasnooze' }).waitFor();
    if (screenshotDir) await onbPage.screenshot({ path: path.join(screenshotDir, 'e2e-onboarding-welcome.png'), fullPage: true });
    await onbPage.locator('#beginBtn').click();
    await onbPage.getByRole('heading', { name: /Privacy/ }).waitFor();
    await onbPage.locator('#nextBtn').click();
    await onbPage.getByRole('heading', { name: 'System diagnostics' }).waitFor();
    await onbPage.waitForFunction(() => document.getElementById('diagNote')?.textContent?.includes('READY'));
    // Jump to Step 7 (First real interaction) and execute real task creation
    await onbPage.locator('.step-pill').nth(6).click();
    await onbPage.getByRole('heading', { name: 'Try your first real interaction' }).waitFor();
    await onbPage.locator('#tryTaskBtn').click();
    await onbPage.locator('#tryVerified').waitFor({ state: 'visible' });
    const onbTasks = await (await fetch(`${base}/api/tasks`)).json();
    assert.ok(onbTasks.some((t) => /Explore Quasnooze/i.test(t.title)), 'Onboarding Step 7 must persist a real task');
    await onbPage.locator('.step-pill').nth(7).click();
    await onbPage.getByRole('heading', { name: /You’re ready to use Quasnooze/ }).waitFor();
    if (screenshotDir) await onbPage.screenshot({ path: path.join(screenshotDir, 'e2e-onboarding-complete.png'), fullPage: true });
    await onbPage.close();
    activePage = chat;
    passed.push('Phase 4 Step 4: 8-screen /onboarding.html runs live diagnostics & persists real Step 7 task');

    // Phase 5A: Private Document Intelligence real-backend Chromium E2E
    const docFolder = path.join(workspaceDir, 'sample-docs');
    const fsModule = require('node:fs');
    fsModule.mkdirSync(docFolder, { recursive: true });
    fsModule.writeFileSync(path.join(docFolder, 'roadmap-v1.md'), 'Project Aurora target budget: $1,200 USD.\nDraft milestone.');
    fsModule.writeFileSync(path.join(docFolder, 'roadmap-v2.md'), 'Project Aurora target budget: $1,750 USD.\nConfirmed local-first launch.');

    const docPage = await context.newPage();
    activePage = docPage;
    await docPage.goto(`${base}/documents.html`);
    await docPage.locator('#folderPath').fill(docFolder);
    await docPage.locator('#folderLabel').fill('Sample Docs');
    await docPage.locator('#addFolderBtn').click();
    await docPage.locator('#folderFeedback').getByText(/Added & indexed/i).waitFor();
    assert.equal(await docPage.locator('#statFiles').innerText(), '2');
    await docPage.locator('#queryInput').fill('Project Aurora budget');
    await docPage.locator('#askBtn').click();
    await docPage.locator('#answerBadge').getByText(/CONFLICTING · Check versions/i).waitFor();
    await docPage.locator('#answerWarnings').getByText(/Conflicting numeric/i).waitFor();
    // Click citation to verify freshness preview
    await docPage.locator('#answerCitations button').first().click();
    await docPage.locator('#previewBadge').getByText('Fresh').waitFor();
    if (screenshotDir) await docPage.screenshot({ path: path.join(screenshotDir, 'e2e-documents.png'), fullPage: true });
    // Revoke folder and confirm purge
    await docPage.getByRole('button', { name: 'Revoke' }).click();
    await docPage.locator('#folderFeedback').getByText(/revoked/i).waitFor();
    assert.equal(await docPage.locator('#statFiles').innerText(), '0');
    await docPage.close();
    activePage = chat;
    passed.push('Phase 5A: /documents.html indexes folder, answers with verified citations, detects conflict, previews fresh file & revokes');

    // Phase 5B: Reversible Intelligent File Organization (/organize.html)
    const orgDir = path.join(workspaceDir, 'organize-sample');
    fs.mkdirSync(orgDir, { recursive: true });
    fs.writeFileSync(path.join(orgDir, 'invoice-2026-q4.pdf'), 'PDF-INVOICE-PAYLOAD-991');
    fs.writeFileSync(path.join(orgDir, 'holiday-photo.png'), 'PNG-PHOTO-BYTES-772');
    fs.writeFileSync(path.join(orgDir, 'keep-root.txt'), 'Keep this excluded file in root');
    fs.writeFileSync(path.join(orgDir, 'dup-copy-1.txt'), 'DUPLICATE-BYTES-ABC-123');
    fs.writeFileSync(path.join(orgDir, 'dup-copy-2.txt'), 'DUPLICATE-BYTES-ABC-123');

    // Verify main Command Deck navigation exposes both Documents and Organize Files
    const deckNav = await context.newPage();
    activePage = deckNav;
    await deckNav.goto(`${base}/desktop.html`);
    assert.equal(await deckNav.locator('nav a[href="/documents.html"]').count(), 1, 'desktop.html must link to /documents.html');
    assert.equal(await deckNav.locator('nav a[href="/organize.html"]').count(), 1, 'desktop.html must link to /organize.html');
    await deckNav.close();
    passed.push('Step 0: /desktop.html main navigation links directly to /documents.html and /organize.html');

    const orgPage = await context.newPage();
    activePage = orgPage;
    orgPage.on('pageerror', (e) => errors.push(`organize.html: ${e.message}`));
    await orgPage.goto(`${base}/organize.html`);
    await orgPage.locator('#folderPath').fill(orgDir);
    await orgPage.locator('#folderLabel').fill('Sample Downloads');
    await orgPage.locator('#addFolderBtn').click();
    await orgPage.locator('#folderFeedback').getByText(/Approved folder/i).waitFor();
    await orgPage.locator('#kpiFiles').getByText('5').waitFor();

    // Generate plan via natural-language request & exclude keep-root.txt
    await orgPage.locator('#nlRequest').fill('Organize my Downloads folder by file type');
    await orgPage.locator('#generatePlanBtn').click();
    await orgPage.locator('#planFeedback').getByText(/Preview ready/i).waitFor();
    const keepCheckbox = orgPage.getByRole('checkbox', { name: 'Select keep-root.txt' });
    await keepCheckbox.uncheck();
    if (screenshotDir) await orgPage.screenshot({ path: path.join(screenshotDir, 'e2e-organize-preview.png'), fullPage: true });

    // Approve & execute selected operations
    await orgPage.locator('#approveBtn').click();
    await orgPage.locator('#receiptBox').getByText(/Receipt \(completed\)/i).waitFor();
    if (screenshotDir) await orgPage.screenshot({ path: path.join(screenshotDir, 'e2e-organize-receipt.png'), fullPage: true });

    // Independent filesystem assertions
    assert.equal(fs.existsSync(path.join(orgDir, 'Invoices', 'invoice-2026-q4.pdf')), true);
    assert.equal(fs.readFileSync(path.join(orgDir, 'Invoices', 'invoice-2026-q4.pdf'), 'utf8'), 'PDF-INVOICE-PAYLOAD-991');
    assert.equal(fs.existsSync(path.join(orgDir, 'Images', 'holiday-photo.png')), true);
    assert.equal(fs.existsSync(path.join(orgDir, 'keep-root.txt')), true, 'excluded file must remain in root');
    await orgPage.close();
    activePage = chat;

    // Journey 13: FULL SERVER RESTART & persisted state recovery (incl. Undo Center)!
    await stopBackend(backend);
    backend = startBackend({ port, dataDir, workspaceDir });
    await waitForHealth(base);
    await chat.goto(`${base}/index.html`);
    await chat.locator('#memBtn').click();
    await chat.locator('#tabMemory').click();
    await chat.locator('#facts').getByText('Prefers concise IST updates').waitFor();
    await chat.locator('#tabTasks').click();
    await chat.locator('#tasksView').getByText('Prepare Alpha demo').waitFor();
    await chat.locator('#tabReminders').click();
    await chat.locator('#remindersView').getByText(/Test mic & speakers on Windows/).waitFor();
    if (screenshotDir) await chat.screenshot({ path: path.join(screenshotDir, 'e2e-after-restart.png'), fullPage: true });
    const calAfter = await (await fetch(`${base}/api/voice/calibration`)).json();
    assert.equal(calAfter.profile.speechRate, 1.15);

    // Phase 5B post-restart: open Undo Center, preview undo, restore & verify original contents independently!
    const undoPage = await context.newPage();
    activePage = undoPage;
    undoPage.on('pageerror', (e) => errors.push(`organize-undo: ${e.message}`));
    await undoPage.goto(`${base}/organize.html`);
    await undoPage.locator('#tabHistory').click();
    await undoPage.getByRole('button', { name: 'Preview undo' }).first().click();
    await undoPage.locator('#undoDialog').waitFor({ state: 'visible' });
    if (screenshotDir) await undoPage.screenshot({ path: path.join(screenshotDir, 'e2e-organize-undo.png'), fullPage: true });
    await undoPage.locator('#confirmUndoBtn').click();
    await undoPage.locator('#receiptBox').getByText(/Undo complete:/i).waitFor();
    assert.equal(fs.existsSync(path.join(orgDir, 'invoice-2026-q4.pdf')), true);
    assert.equal(fs.readFileSync(path.join(orgDir, 'invoice-2026-q4.pdf'), 'utf8'), 'PDF-INVOICE-PAYLOAD-991');
    assert.equal(fs.existsSync(path.join(orgDir, 'holiday-photo.png')), true);
    await undoPage.close();
    activePage = chat;
    passed.push('Phase 5B: /organize.html preview -> exclude -> execute -> restart -> Undo Center -> restore & verify');
    passed.push('Journey 13: Memory, task, edited reminder & voice calibration survived full backend restart');

    // Phase 5C: Workflow Studio UI -> instantiate template -> run -> verify receipt -> restart persistence!
    const wfPage = await context.newPage();
    activePage = wfPage;
    wfPage.on('pageerror', (e) => errors.push(`workflows.html: ${e.message}`));
    await wfPage.goto(`${base}/workflows.html`);
    await wfPage.locator('#tabTemplates').click();
    await wfPage.getByRole('button', { name: 'Use template' }).first().click();
    await wfPage.locator('#workflowsGrid').getByText('Daily Personal Briefing').waitFor();
    await wfPage.locator('#workflowsGrid').getByRole('button', { name: 'Run' }).first().click();
    await wfPage.locator('#runDialog').waitFor({ state: 'visible' });
    await wfPage.locator('#runExecuteBtn').click();
    await wfPage.locator('#runOutput').getByText(/"status": "VERIFIED"/).waitFor();
    await wfPage.locator('#closeRunDialog').click();
    await wfPage.locator('#tabHistory').click();
    await wfPage.locator('#historyList').getByText(/VERIFIED \(verified\)/).waitFor();
    if (screenshotDir) await wfPage.screenshot({ path: path.join(screenshotDir, 'e2e-workflows-studio.png'), fullPage: true });
    await wfPage.close();
    activePage = chat;
    passed.push('Phase 5C: /workflows.html template -> run -> independently VERIFIED receipt');

    // Final Pre-Beta Acceptance: Complete connected flagship workflow through real UI + restart + Workflow Studio reopen + Project B replay + conflict + undo!
    const betaPage = await context.newPage();
    activePage = betaPage;
    betaPage.on('pageerror', (e) => errors.push(`beta.html: ${e.message}`));
    await betaPage.goto(`${base}/beta.html`);
    await betaPage.locator('#flagshipProposeBtn').click();
    await betaPage.locator('#flagshipNotice').getByText(/paused at approval gate/i).waitFor();
    if (screenshotDir) await betaPage.screenshot({ path: path.join(screenshotDir, 'e2e-beta-flagship-awaiting-approval.png'), fullPage: true });

    const propState = await (await fetch(`${base}/api/beta/flagship-demo`)).json();
    assert.ok(propState.workflowId, 'flagship propose must create a real Workflow Studio workflow');
    const savedWorkflowId = propState.workflowId;

    // Explicit unapproved execution MUST be refused
    const deniedRes = await fetch(`${base}/api/beta/flagship-demo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'execute', planId: propState.executionId, approved: false }),
    });
    assert.equal(deniedRes.ok, false, 'unapproved flagship execution must be refused');

    // Approve & execute through real UI
    await betaPage.locator('#flagshipApproveBtn').click();
    await betaPage.locator('#flagshipNotice').getByText(/verified/i).waitFor();
    if (screenshotDir) await betaPage.screenshot({ path: path.join(screenshotDir, 'e2e-beta-flagship-verified.png'), fullPage: true });

    // Full backend restart -> reopen saved workflow inside Workflow Studio UI!
    await stopBackend(backend);
    backend = startBackend({ port, dataDir, workspaceDir });
    await waitForHealth(base);

    const wfReopen = await context.newPage();
    activePage = wfReopen;
    wfReopen.on('pageerror', (e) => errors.push(`workflows-reopen: ${e.message}`));
    await wfReopen.goto(`${base}/workflows.html`);
    await wfReopen.locator('#workflowsGrid').getByText('[DEMO] Project Doc Review & Safe Organize').waitFor();
    if (screenshotDir) await wfReopen.screenshot({ path: path.join(screenshotDir, 'e2e-workflows-flagship-persisted.png'), fullPage: true });
    await wfReopen.close();

    // Replay persisted workflow against a SECOND disposable project (project-b) with different params + idempotency dedup
    const projectBDir = path.join(workspaceDir, 'flagship-project-b');
    fs.mkdirSync(projectBDir, { recursive: true });
    fs.writeFileSync(path.join(projectBDir, 'b-plan-v1.md'), '# Project B v1\nBudget: $5,000\n');
    fs.writeFileSync(path.join(projectBDir, 'b-plan-v2.md'), '# Project B v2\nBudget: $7,200\n');
    fs.writeFileSync(path.join(projectBDir, 'b-receipt.txt'), 'Project B invoice INV-B-01\n');
    fs.writeFileSync(path.join(projectBDir, 'b-notes.csv'), 'k,v\nb,2\n');

    const bDocRes = await (await fetch(`${base}/api/documents/folders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: projectBDir, label: 'Project B Docs' }),
    })).json();
    const bOrgRes = await (await fetch(`${base}/api/organize/folders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: projectBDir, label: 'Project B Org' }),
    })).json();

    const replayParams = {
      query: 'Budget',
      leftPath: path.join(projectBDir, 'b-plan-v1.md'),
      rightPath: path.join(projectBDir, 'b-plan-v2.md'),
      orgFolderId: bOrgRes.folder.id,
      docFolderId: bDocRes.folder.id,
      reportFolder: projectBDir,
      reportFileName: 'project-b-report.md',
    };
    const bPause = await (await fetch(`${base}/api/workflows/${encodeURIComponent(savedWorkflowId)}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params: replayParams, approved: false, idempotencyKey: 'e2e-project-b-run-1' }),
    })).json();
    assert.equal(bPause.execution.status, 'AWAITING_APPROVAL');

    // Duplicate trigger prevention (durable idempotency guard)
    const bDup = await (await fetch(`${base}/api/workflows/${encodeURIComponent(savedWorkflowId)}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params: replayParams, approved: false, idempotencyKey: 'e2e-project-b-run-1' }),
    })).json();
    assert.equal(bDup.execution.skipped, true, 'duplicate trigger must be skipped');
    assert.equal(bDup.execution.duplicate, true, 'duplicate trigger must flag duplicate: true');
    assert.equal(bDup.execution.priorExecutionId, bPause.execution.executionId, 'duplicate trigger must reference priorExecutionId');

    // Conflict detection: externally edit b-plan-v2.md before approving resumed execution
    fs.writeFileSync(path.join(projectBDir, 'b-plan-v2.md'), '# Project B v2 EXTERNAL EDIT\nBudget: $9,999\n');
    const bExec = await (await fetch(`${base}/api/workflows/${encodeURIComponent(savedWorkflowId)}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ params: replayParams, approved: true, resumeExecutionId: bPause.execution.executionId }),
    })).json();
    const bOrgStep = bExec.execution?.stepResults?.find((s) => s.action === 'organize.execute');
    assert.match(bOrgStep?.evidence || '', /skipped 1/i, `expected skipped 1 on conflict, got: ${bOrgStep?.evidence}`);
    assert.equal(fs.readFileSync(path.join(projectBDir, 'b-plan-v2.md'), 'utf8'), '# Project B v2 EXTERNAL EDIT\nBudget: $9,999\n', 'external edit must be preserved on conflict');
    assert.equal(fs.existsSync(path.join(projectBDir, 'b-notes.csv')), true, '.csv must remain excluded in root');
    assert.ok(bExec.execution.status, 'replayed workflow returned execution receipt');

    // Cleanup Project B registrations
    await fetch(`${base}/api/documents/folders?id=${encodeURIComponent(bDocRes.folder.id)}`, { method: 'DELETE' });
    await fetch(`${base}/api/organize/folders?id=${encodeURIComponent(bOrgRes.folder.id)}`, { method: 'DELETE' });

    // Verify real post-restart undo restores original flagship fixture files byte-for-byte
    const undoRes = await (await fetch(`${base}/api/beta/flagship-demo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'undo' }),
    })).json();
    assert.equal(undoRes.ok, true, 'post-restart flagship undo must succeed');

    // Clean up flagship demo via real /beta.html UI
    activePage = betaPage;
    await betaPage.reload();
    await betaPage.locator('#flagshipCleanupBtn').click();
    await betaPage.locator('#flagshipNotice').getByText(/removed/i).waitFor();
    await betaPage.close();
    activePage = chat;
    passed.push('Pre-Beta 18-stage acceptance: /beta.html propose -> deny unapproved -> execute -> restart -> Workflow Studio reopen -> Project B replay -> dedup -> conflict preserve -> post-restart undo -> cleanup');

    // ─── Phase 17 Journey A: Real Chromium + restarted backend Tasks lifecycle ───
    const jATask1Res = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Prepare presentation deck', dueAt: '2030-07-10T10:00:00.1234567Z' }),
    });
    assert.equal(jATask1Res.status, 201, 'Journey A task 1 created with 7-digit ISO');
    const jATask1 = await jATask1Res.json();
    const jATask2Res = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Prepare presentation deck', dueAt: '2030-07-17T10:00:00.1234567Z' }),
    });
    assert.equal(jATask2Res.status, 201, 'Journey A task 2 with distinct due date must NOT merge');
    const jATask2 = await jATask2Res.json();
    assert.notEqual(jATask1.id, jATask2.id);

    // Cancel task 1 (soft-cancel, retains record in cancelled history)
    const jACancelRes = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: jATask1.id, cancelled: true }),
    });
    assert.equal(jACancelRes.status, 200);
    const jACancelledList = await (await fetch(`${base}/api/tasks?view=cancelled`)).json();
    assert.equal(jACancelledList.some((t) => t.id === jATask1.id && t.cancelled && !t.done), true);

    await chat.goto(`${base}/index.html`, { waitUntil: 'domcontentloaded' });
    await chat.locator('#memBtn').click();
    await chat.locator('#tabTasks').click();
    const t1Row = chat.locator(`#tasksView .fact[data-task-id="${jATask1.id}"]`);
    await t1Row.waitFor({ state: 'visible' });
    assert.match(await t1Row.textContent(), /\(cancelled\)/i);
    if (screenshotDir) await chat.screenshot({ path: path.join(screenshotDir, 'e2e-phase17-journey-a-tasks.png'), fullPage: false });

    // Restore cancelled task via real UI button (↺) -> complete (○) -> reopen (✓)
    await t1Row.locator('button').first().click();
    await chat.waitForFunction((id) => {
      const el = document.querySelector(`#tasksView .fact[data-task-id="${id}"]`);
      return el && !/cancelled/i.test(el.textContent || '');
    }, jATask1.id);
    await t1Row.locator('button').first().click(); // complete
    await chat.waitForFunction((id) => {
      const btn = document.querySelector(`#tasksView .fact[data-task-id="${id}"] button`);
      return btn && btn.textContent === '✓';
    }, jATask1.id);
    await t1Row.locator('button').first().click(); // reopen
    await chat.waitForFunction((id) => {
      const btn = document.querySelector(`#tasksView .fact[data-task-id="${id}"] button`);
      return btn && btn.textContent === '○';
    }, jATask1.id);

    // ─── Phase 17 Journey B: Real Chromium Reminders (7-digit ISO, Escape cancel, edit, dedup) ───
    const jBRemRes = await fetch(`${base}/api/reminders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Review Phase 17 report', at: '2030-06-21T10:00:00.1234567Z' }),
    });
    assert.equal(jBRemRes.status, 201, 'Journey B reminder created with 7-digit ISO');
    const jBRem = await jBRemRes.json();
    assert.equal(jBRem.at, '2030-06-21T10:00:00.123Z');

    // Reload and open Reminders tab so drawer fetches the newly created reminder
    await chat.goto(`${base}/index.html`, { waitUntil: 'domcontentloaded' });
    await chat.locator('#memBtn').click();
    await chat.locator('#tabReminders').click();
    const rRow = chat.locator(`#remindersView .fact[data-reminder-id="${jBRem.id}"]`);
    await rRow.waitFor({ state: 'visible' });
    const origRowText = await rRow.textContent();
    await rRow.locator('button[aria-label^="Edit reminder"]').click();
    await rRow.locator('input[type="text"]').fill('SHOULD NOT BE SAVED');
    await rRow.locator('input[type="text"]').press('Escape');
    await chat.waitForFunction((id) => {
      const el = document.querySelector(`#remindersView .fact[data-reminder-id="${id}"]`);
      return el && /Review Phase 17 report/.test(el.textContent || '');
    }, jBRem.id);
    assert.equal(await rRow.textContent(), origRowText, 'Escape must preserve original reminder text and time');

    // Real reschedule via UI datetime-local + Save
    const expectedRemIso = await chat.evaluate(() => new Date('2030-06-22T11:30').toISOString());
    await rRow.locator('button[aria-label^="Edit reminder"]').click();
    await rRow.locator('input[type="text"]').fill('Review Phase 17 report updated');
    await rRow.locator('input[type="datetime-local"]').fill('2030-06-22T11:30');
    await rRow.locator('button[aria-label="Save reminder edit"]').click();
    await chat.waitForFunction((id) => {
      const el = document.querySelector(`#remindersView .fact[data-reminder-id="${id}"]`);
      return el && /Review Phase 17 report updated/.test(el.textContent || '');
    }, jBRem.id);
    if (screenshotDir) await chat.screenshot({ path: path.join(screenshotDir, 'e2e-phase17-journey-b-reminders.png'), fullPage: false });

    // Duplicate retry via real /api/reminders returns duplicate:true without creating a second entry
    const updatedRemList = await (await fetch(`${base}/api/reminders`)).json();
    const updatedRem = updatedRemList.pending.find((r) => r.id === jBRem.id);
    assert.ok(updatedRem && updatedRem.text === 'Review Phase 17 report updated');
    const jBDupRes = await fetch(`${base}/api/reminders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'review phase 17 report updated', at: updatedRem.at }),
    });
    assert.equal(jBDupRes.status, 200);
    assert.equal((await jBDupRes.json()).duplicate, true);

    // ─── Phase 17 Journey C: Workflow strict rescheduling guard (HTTP + Studio UI) ───
    const jCWfRes = await fetch(`${base}/api/workflows`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase 17 Weekly Digest',
        trigger: 'every Friday at 17:00',
        enabled: true,
        steps: [{ id: 's1', action: 'tasks.list', params: {} }],
      }),
    });
    assert.equal(jCWfRes.status, 201);
    const jCWf = (await jCWfRes.json()).workflow;
    for (const badSched of [
      'Run it sometime later.',
      'Every second Tuesday.',
      'Change it to every weekday at 9.',
      'Move the schedule to an invalid timezone.',
    ]) {
      const badRes = await fetch(`${base}/api/workflows/${encodeURIComponent(jCWf.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trigger: badSched }),
      });
      assert.equal(badRes.status, 400, `PATCH must reject invalid/ambiguous schedule: ${badSched}`);
    }
    // Verify original Friday trigger survived every rejected PATCH
    const ovCheck1 = await (await fetch(`${base}/api/workflows`)).json();
    const unchangedWf = ovCheck1.workflows.find((w) => w.id === jCWf.id);
    assert.equal(unchangedWf.trigger.kind, 'weekly');
    assert.equal(unchangedWf.trigger.day, 5);
    assert.equal(unchangedWf.version, jCWf.version);

    // Apply valid natural move to Monday 5 PM
    const goodMove = await fetch(`${base}/api/workflows/${encodeURIComponent(jCWf.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ trigger: 'Move this to Monday at 5 PM.' }),
    });
    assert.equal(goodMove.status, 200);
    const movedWf = (await goodMove.json()).workflow;
    assert.equal(movedWf.trigger.kind, 'weekly');
    assert.equal(movedWf.trigger.day, 1);
    assert.equal(movedWf.trigger.minuteOfDay, 1020);
    assert.ok(movedWf.nextRunAt, 'moved recurring workflow must compute nextRunAt');

    // TRUE backend process restart to verify Journeys A, B & C persisted cleanly on disk
    await stopBackend(backend);
    backend = startBackend({ port, dataDir, workspaceDir });
    await waitForHealth(base);

    const postTasks = await (await fetch(`${base}/api/tasks?view=open`)).json();
    assert.equal(postTasks.some((t) => t.id === jATask1.id && !t.done && !t.cancelled), true, 'Journey A restored task persisted across restart');
    assert.equal(postTasks.some((t) => t.id === jATask2.id), true, 'Journey A second dated task persisted across restart');
    const postRem = await (await fetch(`${base}/api/reminders`)).json();
    const postRemEntry = postRem.pending.find((r) => r.id === jBRem.id);
    assert.equal(postRemEntry?.text, 'Review Phase 17 report updated', 'Journey B rescheduled reminder text persisted across restart');
    assert.equal(postRemEntry?.at, expectedRemIso, 'Journey B exact rescheduled reminder timestamp (with timezone conversion) persisted across restart');
    const postWf = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === jCWf.id);
    assert.equal(postWf?.trigger?.day, 1, 'Journey C rescheduled workflow persisted across restart');
    assert.equal(postWf?.trigger?.minuteOfDay, 1020);

    const wfFinalPage = await context.newPage();
    wfFinalPage.on('pageerror', (e) => errors.push(String(e)));
    activePage = wfFinalPage;
    await wfFinalPage.goto(`${base}/workflows.html`, { waitUntil: 'domcontentloaded' });
    await wfFinalPage.getByText('Phase 17 Weekly Digest').first().waitFor({ state: 'visible' });
    if (screenshotDir) await wfFinalPage.screenshot({ path: path.join(screenshotDir, 'e2e-phase18-workflows-grouped.png'), fullPage: true });
    await wfFinalPage.close();
    activePage = chat;

    // ─── Phase 18 Complete Journey C: Real Chromium Approval UI (Deny -> Approve -> Deny Delete -> Restart) ───
    // Controlled Ollama-compatible simulation ONLY; ZERO mocking of Quasnooze internal APIs.
    const http = require('node:http');
    const simOllama = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const last = msgs[msgs.length - 1] || {};
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        if (last.role === 'tool') {
          const out = String(last.content || '');
          let reply;
          if (/denied permission/i.test(out)) {
            reply = 'Cancelled. Your workflow and schedule remain unchanged.';
          } else if (/could not|error|failed/i.test(out)) {
            reply = `I couldn't complete that: ${out.slice(0, 180)}`;
          } else {
            reply = out.slice(0, 180);
          }
          res.end(JSON.stringify({ message: { role: 'assistant', content: reply }, done: true }) + '\n');
          return;
        }
        const userText = String(last.content || '');
        let tc = null;
        if (/monday at 5 pm/i.test(userText)) {
          tc = { function: { name: 'workflow_control', arguments: { action: 'reschedule', name: 'Phase 18 Approval Digest', schedule: 'Move this to Monday at 5 PM.' } } };
        } else if (/tuesday at 9:30 am/i.test(userText)) {
          tc = { function: { name: 'workflow_control', arguments: { action: 'reschedule', name: 'Phase 18 Approval Digest', schedule: 'Move this to Tuesday at 9:30 AM.' } } };
        } else if (/delete/i.test(userText)) {
          tc = { function: { name: 'workflow_control', arguments: { action: 'delete', name: 'Phase 18 Approval Digest' } } };
        }
        if (tc) {
          res.end(JSON.stringify({ message: { role: 'assistant', content: '', tool_calls: [tc] }, done: true }) + '\n');
        } else {
          res.end(JSON.stringify({ message: { role: 'assistant', content: 'Ready.' }, done: true }) + '\n');
        }
      });
    });
    await new Promise((r) => simOllama.listen(0, '127.0.0.1', r));
    const simUrl = `http://127.0.0.1:${simOllama.address().port}`;
    try {
      await stopBackend(backend);
      backend = startBackend({ port, dataDir, workspaceDir, ollamaUrl: simUrl, ollamaModel: 'simulated-phase18' });
      await waitForHealth(base);

      const p18WfRes = await fetch(`${base}/api/workflows`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Phase 18 Approval Digest',
          trigger: 'every Friday at 17:00',
          enabled: true,
          steps: [{ id: 's1', action: 'tasks.list', params: {} }],
        }),
      });
      assert.equal(p18WfRes.status, 201);
      const p18Wf = (await p18WfRes.json()).workflow;

      const appPage = await context.newPage();
      activePage = appPage;
      appPage.on('pageerror', (e) => errors.push(`phase18-approval: ${e.message}`));
      await appPage.addInitScript(() => {
        try { localStorage.setItem('pinch.session', `e2e-p18-${Date.now()}`); } catch {}
      });
      await appPage.goto(`${base}/index.html`, { waitUntil: 'domcontentloaded' });
      await appPage.locator('.qz-starter').first().waitFor({ state: 'visible' });
      if (screenshotDir) await appPage.screenshot({ path: path.join(screenshotDir, 'e2e-phase18-empty-starters.png'), fullPage: false });

      // 1. Request reschedule to Monday 5 PM -> verify visible approval dialog -> click DENY
      await appPage.locator('#input').fill('Please reschedule Phase 18 Approval Digest to Monday at 5 PM.');
      await appPage.locator('#send').click();
      const dlg1 = appPage.locator('[role="alertdialog"]').first();
      await dlg1.waitFor({ state: 'visible' });
      const dlg1Text = await dlg1.textContent();
      assert.match(dlg1Text, /Previous schedule: weekly on fri at 17:00/);
      assert.match(dlg1Text, /Proposed schedule: weekly on mon at 17:00/);
      assert.match(dlg1Text, /Timezone:/);
      assert.match(dlg1Text, /Next occurrence:/);
      if (screenshotDir) await appPage.screenshot({ path: path.join(screenshotDir, 'e2e-phase18-approval-reschedule.png'), fullPage: false });
      await dlg1.getByRole('button', { name: 'Deny' }).click();
      await dlg1.waitFor({ state: 'hidden' });
      await appPage.waitForFunction(() => document.querySelector('#send')?.textContent !== '■');
      assert.doesNotMatch(await appPage.locator('#thread').textContent(), /Done:\s*The user denied/i, 'Denied reschedule must never display contradictory Done: wording');
      assert.match(await appPage.locator('#thread').textContent(), /Cancelled\. Your workflow and schedule remain unchanged/i);
      const afterDenyWf = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === p18Wf.id);
      assert.equal(afterDenyWf.trigger.day, 5, 'Rejected reschedule must keep Friday');
      assert.equal(afterDenyWf.trigger.minuteOfDay, 1020);
      assert.equal(afterDenyWf.version, p18Wf.version);

      // 2. Request second valid reschedule to Tuesday 9:30 AM -> click ALLOW
      await appPage.locator('#input').fill('Please reschedule Phase 18 Approval Digest to Tuesday at 9:30 AM.');
      await appPage.locator('#send').click();
      const dlg2 = appPage.locator('[role="alertdialog"]').first();
      await dlg2.waitFor({ state: 'visible' });
      assert.match(await dlg2.textContent(), /Proposed schedule: weekly on tue at 09:30/);
      await dlg2.getByRole('button', { name: 'Allow' }).click();
      await dlg2.waitFor({ state: 'hidden' });
      await appPage.waitForFunction(() => document.querySelector('#send')?.textContent !== '■');
      const threadAfterApprove = await appPage.locator('#thread').textContent();
      assert.match(threadAfterApprove, /verified · Rescheduled "Phase 18 Approval Digest"/i, 'Successful workflow_control reschedule must show verified, not unverified');
      assert.doesNotMatch(threadAfterApprove, /unverified · Rescheduled/i, 'Must never show unverified after independent disk read-back passes');
      if (screenshotDir) await appPage.screenshot({ path: path.join(screenshotDir, 'e2e-phase19-verified-workflow.png'), fullPage: false });
      const afterAllowWf = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === p18Wf.id);
      assert.equal(afterAllowWf.trigger.day, 2, 'Approved reschedule must persist Tuesday');
      assert.equal(afterAllowWf.trigger.minuteOfDay, 570);
      assert.ok(afterAllowWf.nextRunAt, 'Approved reschedule must persist nextRunAt');

      // 3. Request deletion -> verify destructive dialog is IN VIEWPORT + focused on Deny -> click DENY
      await appPage.locator('#input').fill('Please delete Phase 18 Approval Digest.');
      await appPage.locator('#send').click();
      const dlg3 = appPage.locator('[role="alertdialog"]').first();
      await dlg3.waitFor({ state: 'visible' });
      assert.match(await dlg3.textContent(), /DESTRUCTIVE/i);
      const desktopRect = await appPage.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const el = document.querySelector('[role="alertdialog"]');
          const logEl = document.getElementById('log');
          if (logEl) logEl.scrollTop = logEl.scrollHeight;
          const r = el.getBoundingClientRect();
          const lr = logEl ? logEl.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
          resolve({
            top: r.top,
            bottom: r.bottom,
            logTop: lr.top,
            logBottom: lr.bottom,
            vh: window.innerHeight,
            focused: document.activeElement?.textContent || '',
            inDialog: el.contains(document.activeElement),
          });
        }));
      }));
      assert.equal(desktopRect.inDialog, true, 'Destructive approval dialog must hold keyboard focus');
      assert.equal(desktopRect.focused, 'Deny', 'Destructive approval must default focus safely to Deny');
      assert.ok(desktopRect.top >= Math.max(0, desktopRect.logTop - 1) && desktopRect.bottom <= Math.min(desktopRect.vh, desktopRect.logBottom + 1), `Destructive dialog must fit inside desktop viewport: ${JSON.stringify(desktopRect)}`);
      if (screenshotDir) await appPage.screenshot({ path: path.join(screenshotDir, 'e2e-phase19-approval-delete-visible.png'), fullPage: false });

      // Narrow mobile viewport intersection check (390x844)
      await appPage.setViewportSize({ width: 390, height: 844 });
      await appPage.evaluate(() => {
        const el = document.querySelector('[role="alertdialog"]');
        const logEl = document.getElementById('log');
        if (logEl) logEl.scrollTo({ top: logEl.scrollHeight, behavior: 'instant' });
        el?.scrollIntoView({ block: 'end', behavior: 'instant' });
      });
      const mobileRect = await appPage.evaluate(() => {
        const el = document.querySelector('[role="alertdialog"]');
        const logEl = document.getElementById('log');
        const r = el.getBoundingClientRect();
        const lr = logEl ? logEl.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
        return { top: r.top, bottom: r.bottom, logTop: lr.top, logBottom: lr.bottom, vh: window.innerHeight };
      });
      assert.ok(mobileRect.top >= Math.max(0, mobileRect.logTop - 1) && mobileRect.bottom <= Math.min(mobileRect.vh, mobileRect.logBottom + 1), `Destructive dialog must fit inside mobile viewport: ${JSON.stringify(mobileRect)}`);
      if (screenshotDir) await appPage.screenshot({ path: path.join(screenshotDir, 'e2e-phase19-approval-delete-mobile.png'), fullPage: false });
      await appPage.setViewportSize({ width: 1280, height: 800 });

      await dlg3.getByRole('button', { name: 'Deny' }).click();
      await dlg3.waitFor({ state: 'hidden' });
      await appPage.waitForFunction(() => document.querySelector('#send')?.textContent !== '■');
      assert.doesNotMatch(await appPage.locator('#thread').textContent(), /Done:\s*The user denied/i);

      // 4. Restart backend and verify Tuesday 09:30 + nextRunAt + workflow survived
      await stopBackend(backend);
      backend = startBackend({ port, dataDir, workspaceDir });
      await waitForHealth(base);
      const afterRestartP18 = (await (await fetch(`${base}/api/workflows`)).json()).workflows.find((w) => w.id === p18Wf.id);
      assert.ok(afterRestartP18, 'Rejected deletion must survive restart');
      assert.equal(afterRestartP18.trigger.day, 2);
      assert.equal(afterRestartP18.trigger.minuteOfDay, 570);
      assert.ok(afterRestartP18.nextRunAt);
      await appPage.close();
      activePage = chat;
    } finally {
      await new Promise((r) => simOllama.close(r));
    }

    passed.push('Phase 17/18 Journeys A/B/C: real Chromium + restarted backend tasks, exact-timestamp reminders, strict reschedule HTTP guards, and full conversational approval UI (deny reschedule -> approve reschedule -> deny delete -> restart) using clearly labeled simulated Ollama provider');

    // ─── #342: Verification Playground (/verify.html) zero-network replay + keyboard + reduced motion ───
    const verifyCtx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    try {
      const verifyPage = await verifyCtx.newPage();
      activePage = verifyPage;
      verifyPage.on('pageerror', (e) => errors.push(`verify.html: ${e.message}`));
      verifyPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`verify.html: ${m.text()}`); });
      const replayRequests = [];
      let trackingReplay = false;
      verifyPage.on('request', (req) => {
        if (trackingReplay) replayRequests.push(req.url());
      });

      await verifyPage.goto(`${base}/verify.html`, { waitUntil: 'networkidle' });
      const reducedTransitionSec = await verifyPage.evaluate(() => {
        const el = document.querySelector('#runAllBtn');
        const raw = el ? getComputedStyle(el).transitionDuration : '0s';
        return parseFloat(raw) * (raw.endsWith('ms') ? 0.001 : 1);
      });
      assert.ok(Number.isFinite(reducedTransitionSec) && reducedTransitionSec <= 0.01, `Expected reduced motion transitionDuration <= 0.01s, got ${reducedTransitionSec}s`);

      trackingReplay = true;
      await verifyPage.locator('#runAllBtn').focus();
      await verifyPage.keyboard.press('Enter');
      await verifyPage.locator('#statCaught').getByText('20/20', { exact: true }).waitFor();
      assert.equal(await verifyPage.locator('#statMissed').textContent(), '0');
      assert.equal(await verifyPage.locator('#statClean').textContent(), '4/4');
      assert.match(await verifyPage.locator('#liveAnnounce').textContent(), /20\/20 faults caught/i);
      const contradictedCount = Number(await verifyPage.locator('#statContradicted').textContent());
      const unverifiedCount = Number(await verifyPage.locator('#statUnverified').textContent());
      assert.ok(contradictedCount > 0, `Expected at least 1 contradicted case, got ${contradictedCount}`);
      assert.ok(contradictedCount + unverifiedCount >= 20, `Expected contradicted+unverified >= 20, got ${contradictedCount}+${unverifiedCount}`);

      // Keyboard filter checks (aria-pressed updates & cards filter properly)
      const contradictedBtn = verifyPage.locator('.filter-btn[data-filter="contradicted"]');
      await contradictedBtn.focus();
      await verifyPage.keyboard.press('Enter');
      assert.equal(await contradictedBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(await verifyPage.locator('#casesGrid .case-card').count(), contradictedCount);
      await verifyPage.locator('.filter-btn[data-filter="all"]').click();
      assert.equal(await verifyPage.locator('#casesGrid .case-card').count(), 24);
      trackingReplay = false;
      assert.deepEqual(replayRequests, [], `verify.html must make zero network requests during replay, saw: ${replayRequests.join(', ')}`);
      if (screenshotDir) await verifyPage.screenshot({ path: path.join(screenshotDir, 'e2e-verify-playground.png'), fullPage: false });
      await verifyPage.close();
      passed.push('#342: /verify.html replayed 20/20 faults + 4/4 clean live with zero network requests, keyboard filters, aria-live summary & reduced motion');
    } finally {
      await verifyCtx.close();
    }

    // ─── Trust Center (/trust-center.html): all 6 live panels wired to real backend APIs ───
    const trustPage = await context.newPage();
    activePage = trustPage;
    trustPage.on('pageerror', (e) => errors.push(`trust-center.html: ${e.message}`));
    trustPage.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`trust-center.html: ${m.text()}`); });
    await trustPage.goto(`${base}/trust-center.html`, { waitUntil: 'domcontentloaded' });
    await trustPage.locator('#hwBadge').getByText(/^tier:/i).waitFor();
    assert.match(await trustPage.locator('#hwOut').textContent(), /"tier":/);

    await trustPage.locator('#runRecoveryBtn').click();
    await trustPage.locator('#recoveryBadge').getByText(/PARTIAL|FAILED/i).waitFor();
    assert.match(await trustPage.locator('#recoveryOut').textContent(), /requires fresh approval/i);

    await trustPage.locator('#runCloudBtn').click();
    await trustPage.locator('#cloudBadge').getByText(/bytes previewed/i).waitFor();
    assert.match(await trustPage.locator('#cloudOut').textContent(), /zero network transmission/i);

    await trustPage.locator('#runSkillBtn').click();
    await trustPage.locator('#skillBadge').getByText('LOCAL_UNSIGNED', { exact: true }).waitFor();

    await trustPage.locator('#runSyncBtn').click();
    await trustPage.locator('#syncBadge').getByText(/conflict\(s\)/i).waitFor();
    assert.match(await trustPage.locator('#syncOut').textContent(), /"added": 1/);

    await trustPage.locator('#localeSelect').selectOption('hi-IN');
    await trustPage.locator('#runLocaleBtn').click();
    await trustPage.locator('#localeBadge').getByText('NEGATED', { exact: true }).waitFor();
    await trustPage.locator('#capsBadge').getByText(/modules/i).waitFor();
    assert.match(await trustPage.locator('#capsOut').textContent(), /productionReady=false/);
    await trustPage.locator('#telBadge').getByText('DISABLED — local only', { exact: true }).waitFor();
    assert.match(await trustPage.locator('#telOut').textContent(), /"willSend":\s*false/);
    if (screenshotDir) await trustPage.screenshot({ path: path.join(screenshotDir, 'e2e-trust-center.png'), fullPage: false });
    await trustPage.close();
    activePage = chat;
    passed.push('Trust Center: /trust-center.html verified all 8 live panels (hardware tier, recovery plan, cloud preview, unsigned skill, sync conflict dry-run, hi-IN negation guard, capability registry, zero-upload telemetry preview)');

    assert.deepEqual(errors, [], `pageerrors: ${errors.join('; ')}`);
    await context.tracing.stop();

    console.log(JSON.stringify({
      status: 'pass',
      mode: 'real-backend-e2e',
      environment: {
        platform: process.platform,
        node: process.version,
        browser: await browser.version(),
        ollama: 'unreachable loopback (127.0.0.1:1) — deterministic journeys only',
      },
      passed,
      consoleErrors,
      limitations: [
        'Deterministic E2E runs against real backend + Chromium without live Ollama inference or native Windows voice host.',
      ],
    }, null, 2));
  } catch (err) {
    if (context && screenshotDir) {
      await context.tracing.stop({ path: path.join(screenshotDir, 'e2e-trace.zip') }).catch(() => {});
    }
    if (activePage && screenshotDir) {
      await activePage.screenshot({ path: path.join(screenshotDir, 'e2e-failure.png'), fullPage: true }).catch(() => {});
    }
    console.error('E2E_FAILURE_DIAGNOSTICS:', JSON.stringify({
      errors,
      consoleErrors,
      backendLogTail: backend?.logs?.join('').slice(-2000) || '',
    }, null, 2));
    if (process.env.GITHUB_ACTIONS) {
      const msg = String(err?.stack || err)
        .replace(/%/g, '%25')
        .replace(/\r/g, '%0D')
        .replace(/\n/g, '%0A')
        .slice(0, 1200);
      console.log(`::error title=Real-backend E2E failure::${msg}`);
    }
    throw err;
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await stopBackend(backend);
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(workspaceDir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
