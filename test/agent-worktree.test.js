/** Tests written before the coding-worktree implementation (issue #148). */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, chmodSync, renameSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';

// Windows may hand out a short 8.3 temp path; use the long one the code resolves to.
const sandbox = realpathSync.native(mkdtempSync(join(tmpdir(), 'quasnooze-worktree-')));
const repo = join(sandbox, 'repo');
mkdirSync(repo);
process.env.QUASNOOZE_WORKSPACE = sandbox;
process.env.QUASNOOZE_DATA = join(sandbox, 'data');
process.env.QUASNOOZE_CODING_MODE = 'on';
process.env.QUASNOOZE_AUTO_APPROVE = 'true';
process.env.QUASNOOZE_FAST_PATH = 'off';
process.env.LLM_PROVIDER = 'mock';
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } }).trim();
git('init', '-q');
git('config', 'user.email', 'fixture@example.invalid');
git('config', 'user.name', 'Fixture');
writeFileSync(join(repo, 'tracked.txt'), 'base\n');
git('add', 'tracked.txt');
git('commit', '-qm', 'fixture');
writeFileSync(join(repo, '.git', 'info', 'exclude'), '.quasnooze-worktrees/\n');
writeFileSync(join(repo, 'tracked.txt'), 'dirty\n');
writeFileSync(join(repo, 'untracked.txt'), 'leave me\n');
after(() => rmSync(sandbox, { recursive: true, force: true }));

const { inspectCodingRepo, createCodingWorktree } = await import('../src/agent/worktree.js');
const { withWorkspaceRoots, TOOL_MAP } = await import('../src/tools.js');

test('inspection is explicitly enabled and refuses traversal, symlinks and forged offers', async () => {
  await assert.rejects(inspectCodingRepo(repo, { enabled: false }), /disabled/i);
  await assert.rejects(inspectCodingRepo(join(sandbox, '..'), { enabled: true }), /workspace/i);
  symlinkSync(repo, join(sandbox, 'linked-repo'), 'dir');
  await assert.rejects(inspectCodingRepo(join(sandbox, 'linked-repo'), { enabled: true }), /symlink/i);
  await assert.rejects(createCodingWorktree({ branch: '$(touch injected)' }, { approved: true }), /offer/i);
});

test('consent creates an isolated checkout pinned to HEAD without changing dirty or untracked files', async () => {
  const head = git('rev-parse', 'HEAD');
  const branch = git('branch', '--show-current');
  const offer = await inspectCodingRepo(repo, { enabled: true });
  assert.equal(offer.baseSha, head);
  assert.ok(offer.changes.some(c => c.kind === 'untracked'));
  assert.ok(offer.changes.some(c => c.kind === 'tracked'));
  assert.match(offer.branch, /^quasnooze\/worktree-[a-f0-9]+$/);
  await assert.rejects(createCodingWorktree(offer, { approved: false }), /approval/i);
  await assert.rejects(createCodingWorktree(offer, { approved: true, autonomy: 'unattended' }), /unattended/i);
  const created = await createCodingWorktree(offer, { approved: true, autonomy: 'interactive' });
  assert.equal(readFileSync(join(created.path, 'tracked.txt'), 'utf8'), 'base\n');
  await withWorkspaceRoots([created.path], () => TOOL_MAP.get('write_file').run({ path: 'tracked.txt', content: 'new checkout\n' }));
  assert.equal(readFileSync(join(repo, 'tracked.txt'), 'utf8'), 'dirty\n');
  assert.equal(readFileSync(join(repo, 'untracked.txt'), 'utf8'), 'leave me\n');
  assert.equal(git('branch', '--show-current'), branch);
  assert.equal(git('rev-parse', 'HEAD'), head);
  await assert.rejects(withWorkspaceRoots([created.path], () => TOOL_MAP.get('write_file').run({ path: '../tracked.txt', content: 'escape' })), /workspace/i);
  await assert.rejects(withWorkspaceRoots([created.path], () => TOOL_MAP.get('write_file').run({ path: '.git', content: 'broken' })), /Git metadata/);
  const undo = await withWorkspaceRoots([created.path], () => TOOL_MAP.get('undo_last').run({}, {}));
  assert.equal(undo.ok, false);
  await assert.rejects(createCodingWorktree(offer, { approved: true }), /already used/i);
});

function fixture(name) {
  const path = join(sandbox, name);
  mkdirSync(path);
  const run = (...args) => execFileSync('git', args, { cwd: path, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } }).trim();
  run('init', '-q');
  run('config', 'user.email', 'fixture@example.invalid');
  run('config', 'user.name', 'Fixture');
  writeFileSync(join(path, 'base.txt'), 'base');
  run('add', 'base.txt');
  run('commit', '-qm', 'fixture');
  writeFileSync(join(path, '.git', 'info', 'exclude'), '.quasnooze-worktrees/\n');
  return { path, run };
}

test('configuration, hooks and submodules are refused without executing repository code', async () => {
  const { path, run } = fixture('dangerous-repo');
  const marker = join(sandbox, 'hook-ran');
  const hook = join(path, '.git', 'hooks', 'post-checkout');
  writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /hooks/i);
  assert.throws(() => readFileSync(marker));
  rmSync(hook);
  run('config', 'filter.bad.smudge', 'touch injected');
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /filter/i);
  run('config', '--unset', 'filter.bad.smudge');
  writeFileSync(join(path, '.gitmodules'), '[submodule "x"]\n');
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /submodules/i);
  rmSync(join(path, '.gitmodules'));
  run('config', 'include.path', '../somewhere');
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /includes/i);
  run('config', '--unset', 'include.path');
  run('config', 'remote.origin.promisor', 'true');
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /unsupported worktree configuration/i);
  run('config', '--unset', 'remote.origin.promisor');
  const alternates = join(path, '.git', 'objects', 'info', 'alternates');
  writeFileSync(alternates, '/outside/objects\n');
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /metadata/i);
  rmSync(alternates);
  const index = join(path, '.git', 'index');
  renameSync(index, `${index}.saved`);
  // Create the target first: Windows refuses file symlinks to a missing target.
  writeFileSync(join(sandbox, 'outside-index'), 'outside index\n');
  symlinkSync(join(sandbox, 'outside-index'), index);
  try { await assert.rejects(inspectCodingRepo(path, { enabled: true }), /metadata/i); }
  finally { rmSync(index); renameSync(`${index}.saved`, index); }
});

test('ignored destination, cancellation, changed state and unsafe worktree parent fail closed', async () => {
  const { path } = fixture('drift-repo');
  writeFileSync(join(path, '.git', 'info', 'exclude'), '');
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /not ignored/i);
  writeFileSync(join(path, '.git', 'info', 'exclude'), '.quasnooze-worktrees/\n');
  const staleIgnore = await inspectCodingRepo(path, { enabled: true });
  writeFileSync(join(path, '.git', 'info', 'exclude'), '');
  await assert.rejects(createCodingWorktree(staleIgnore, { approved: true }), /not ignored/i);
  writeFileSync(join(path, '.git', 'info', 'exclude'), '.quasnooze-worktrees/\n');
  const offer = await inspectCodingRepo(path, { enabled: true });
  const signal = AbortSignal.abort();
  await assert.rejects(createCodingWorktree(offer, { approved: true, signal }), /cancel/i);
  writeFileSync(join(path, 'new-untracked.txt'), 'changed after review');
  await assert.rejects(createCodingWorktree(offer, { approved: true }), /changed after review/i);
  assert.throws(() => readFileSync(join(path, '.quasnooze-worktrees', 'not-created')));
  const offer2 = await inspectCodingRepo(path, { enabled: true });
  symlinkSync(sandbox, join(path, '.quasnooze-worktrees'), 'dir');
  await assert.rejects(createCodingWorktree(offer2, { approved: true }), /symlinked|unsafe|changed after review/i);
  assert.throws(() => readFileSync(join(sandbox, offer2.path.split('/').at(-1), 'base.txt')));
});

test('git is required and no caller-supplied branch can be injected', async () => {
  const { bindCodingSession } = await import('../src/agent/worktree.js');
  assert.throws(() => bindCodingSession('forged', { path: repo }), /created worktree/i);
  const offer = await inspectCodingRepo(repo, { enabled: true });
  assert.throws(() => { offer.branch = 'x; touch injected'; }, TypeError);
  const child = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { inspectCodingRepo } from ${JSON.stringify(new URL('../src/agent/worktree.js', import.meta.url).href)};
    try { await inspectCodingRepo(${JSON.stringify(repo)}, { enabled: true }); process.exit(2); }
    catch (e) { if (!/Git is unavailable/.test(e.message)) { console.error(e.message); process.exit(3); } }
  `], { env: { ...process.env, PATH: '' }, encoding: 'utf8' });
  assert.equal(child, '');
  const marker = join(sandbox, 'fake-git-ran');
  const maliciousGit = join(repo, 'git');
  writeFileSync(maliciousGit, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  chmodSync(maliciousGit, 0o755);
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { inspectCodingRepo } from ${JSON.stringify(new URL('../src/agent/worktree.js', import.meta.url).href)};
      try { await inspectCodingRepo(${JSON.stringify(repo)}, { enabled: true }); process.exit(2); }
      catch (e) { if (!/Git is unavailable/.test(e.message)) process.exit(3); }
    `], { env: { ...process.env, PATH: repo }, encoding: 'utf8' });
    assert.throws(() => readFileSync(marker));
  } finally { rmSync(maliciousGit, { force: true }); }
});

test('agent asks separately before creating and before writes even with auto-approval enabled', async () => {
  const { path } = fixture('agent-repo');
  writeFileSync(join(path, 'base.txt'), 'dirty original');
  const { runAgent, answerApproval } = await import('../src/agent.js');
  const { brain } = await import('../src/brain.js');
  const sessionId = 'coding-session';
  const before = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: path, encoding: 'utf8' });
  let approvalCount = 0;
  const denied = await runAgent({ sessionId, text: `/coding prepare ${path}`, onEvent(e) {
    if (e.type === 'approval') { approvalCount++; answerApproval(e.id, false); }
  } });
  assert.match(denied.text, /denied/i);
  assert.equal(approvalCount, 1);
  assert.equal(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: path, encoding: 'utf8' }), before);
  let offer;
  const created = await runAgent({ sessionId, text: `/coding prepare ${path}`, onEvent(e) {
    if (e.type === 'coding_preview') offer = e.offer;
    if (e.type === 'approval') { approvalCount++; answerApproval(e.id, true); }
  } });
  assert.match(created.text, /created/i);
  assert.ok(offer.path.startsWith(path));
  const originalChat = brain.chat;
  let calls = 0;
  brain.chat = async () => ++calls === 1
    ? { content: '', toolCalls: [{ id: 'c1', name: 'write_file', arguments: { path: 'base.txt', content: 'new worktree' } }] }
    : { content: 'Done.', toolCalls: [] };
  try {
    const deniedWrite = await runAgent({ sessionId, text: 'Write the changed file now', onEvent(e) {
      if (e.type === 'approval') { approvalCount++; answerApproval(e.id, false); }
    } });
    assert.equal(deniedWrite.trace[0].denied, true);
    assert.equal(approvalCount, 3, 'file write must still require its own approval');
    assert.equal(readFileSync(join(offer.path, 'base.txt'), 'utf8'), 'base');
    assert.equal(readFileSync(join(path, 'base.txt'), 'utf8'), 'dirty original');
    calls = 0;
    const allowedWrite = await runAgent({ sessionId, text: 'Write the changed file now', onEvent(e) {
      if (e.type === 'approval') { approvalCount++; answerApproval(e.id, true); }
    } });
    assert.equal(allowedWrite.trace[0].ok, true);
    assert.equal(readFileSync(join(offer.path, 'base.txt'), 'utf8'), 'new worktree');
    assert.equal(readFileSync(join(path, 'base.txt'), 'utf8'), 'dirty original');
    calls = 0;
    brain.chat = async () => ++calls === 1
      ? { content: '', toolCalls: [{ id: 'c2', name: 'shell', arguments: { command: 'touch SHOULD_NOT_RUN' } }] }
      : { content: 'Denied.', toolCalls: [] };
    const deniedShell = await runAgent({ sessionId, text: 'Run a shell command', onEvent(e) {
      if (e.type === 'approval') { approvalCount++; answerApproval(e.id, false); }
    } });
    assert.equal(deniedShell.trace[0].denied, true);
    assert.equal(approvalCount, 5, 'shell must have a separate approval even with auto-approval');
    assert.throws(() => readFileSync(join(offer.path, 'SHOULD_NOT_RUN')));
  } finally { brain.chat = originalChat; }
  const released = await runAgent({ sessionId, text: '/coding off' });
  assert.match(released.text, /not deleted/i);
  assert.equal(readFileSync(join(offer.path, 'base.txt'), 'utf8'), 'new worktree');
  const unattended = await runAgent({ sessionId: 'unattended', text: `/coding prepare ${path}`, autonomy: 'unattended' });
  assert.match(unattended.text, /interactive/i);
});

test('a changed HEAD or a tracked submodule invalidates the offer', async () => {
  const { path, run } = fixture('head-repo');
  const offer = await inspectCodingRepo(path, { enabled: true });
  writeFileSync(join(path, 'base.txt'), 'new commit');
  run('add', 'base.txt');
  run('commit', '-qm', 'new base');
  await assert.rejects(createCodingWorktree(offer, { approved: true }), /changed after review/i);
  const head = run('rev-parse', 'HEAD');
  run('update-index', '--add', '--cacheinfo', `160000,${head},submodule`);
  run('commit', '-qm', 'gitlink fixture');
  await assert.rejects(inspectCodingRepo(path, { enabled: true }), /submodules/i);
});

test('asynchronous workspace scopes stay isolated across concurrent turns', async () => {
  const first = join(sandbox, 'scope-one');
  const second = join(sandbox, 'scope-two');
  mkdirSync(first); mkdirSync(second);
  await Promise.all([first, second].map((dir, i) => withWorkspaceRoots([dir], async () => {
    await new Promise(resolve => setImmediate(resolve));
    await TOOL_MAP.get('write_file').run({ path: 'scoped.txt', content: String(i) });
  })));
  assert.equal(readFileSync(join(first, 'scoped.txt'), 'utf8'), '0');
  assert.equal(readFileSync(join(second, 'scoped.txt'), 'utf8'), '1');
});

test('kill switch and harness policy can stop worktree creation even after a review', async () => {
  const { path } = fixture('policy-repo');
  const { runAgent, answerApproval } = await import('../src/agent.js');
  const { createHarnessPipeline } = await import('../src/harness/events.js');
  const { armKillswitch, disarmKillswitch } = await import('../src/control/killswitch.js');
  const before = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: path, encoding: 'utf8' });
  const harness = createHarnessPipeline({ policyChecks: { beforeTool: [event => event.tool.name === 'coding_worktree_create' ? { decision: 'deny', reason: 'test-policy' } : null] } });
  let prompt = false;
  const blocked = await runAgent({ sessionId: 'policy-session', text: `/coding prepare ${path}`, harness, onEvent(e) { if (e.type === 'approval') { prompt = true; answerApproval(e.id, true); } } });
  assert.match(blocked.text, /test-policy/);
  assert.equal(prompt, false);
  try {
    const frozen = await runAgent({ sessionId: 'frozen-session', text: `/coding prepare ${path}`, onEvent(e) {
      if (e.type === 'approval') { armKillswitch({ reason: 'fixture' }); answerApproval(e.id, true); }
    } });
    assert.match(frozen.text, /kill switch/i);
  } finally { disarmKillswitch(); }
  assert.equal(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: path, encoding: 'utf8' }), before);
});

test('terminal previews the offer and can deny its approval while the turn waits', async () => {
  const { path } = fixture('cli-repo');
  const script = new URL('../src/cli.js', import.meta.url);
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(script), 'ask', `/coding prepare ${path}`], {
      env: { ...process.env, QUASNOOZE_TOOLS_DIR: '' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let text = '', errors = '', answered = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error('terminal approval did not finish')); }, 10000);
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (!answered && text.includes('allow? [y/N]')) { answered = true; child.stdin.write('n\n'); }
    });
    child.stderr.on('data', chunk => { errors += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`terminal exited ${code}: ${errors}`));
      else resolve(text);
    });
  });
  assert.match(output, /coding worktree review/);
  assert.match(output, /creation was denied/i);
  assert.throws(() => readFileSync(join(path, '.quasnooze-worktrees')));
});

test('releasing a session during an in-flight turn cannot bypass its approval', async () => {
  const { path } = fixture('race-repo');
  const { runAgent, answerApproval } = await import('../src/agent.js');
  const { brain } = await import('../src/brain.js');
  let offer;
  await runAgent({ sessionId: 'race-session', text: `/coding prepare ${path}`, onEvent(e) {
    if (e.type === 'coding_preview') offer = e.offer;
    if (e.type === 'approval') answerApproval(e.id, true);
  } });
  assert.ok(offer);
  const original = brain.chat;
  let calls = 0, asked = false;
  brain.chat = async () => {
    if (++calls === 1) {
      const released = await runAgent({ sessionId: 'race-session', text: '/coding off' });
      assert.match(released.text, /released/i);
      return { content: '', toolCalls: [{ id: 'race', name: 'write_file', arguments: { path: 'base.txt', content: 'unapproved' } }] };
    }
    return { content: 'Denied.', toolCalls: [] };
  };
  try {
    const result = await runAgent({ sessionId: 'race-session', text: 'Write the changed file', onEvent(e) {
      if (e.type === 'approval') { asked = true; answerApproval(e.id, false); }
    } });
    assert.equal(asked, true);
    assert.equal(result.trace[0].denied, true);
    assert.equal(readFileSync(join(offer.path, 'base.txt'), 'utf8'), 'base');
    assert.equal(readFileSync(join(path, 'base.txt'), 'utf8'), 'base');
  } finally { brain.chat = original; }
});
