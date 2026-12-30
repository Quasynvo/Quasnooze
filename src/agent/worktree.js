/** Consent-based Git worktree preparation; no shell, network, hooks or cleanup. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, createHash } from 'node:crypto';
import { lstatSync, statSync, realpathSync, opendirSync, mkdirSync } from 'node:fs';
import { resolve, join, relative, isAbsolute, delimiter } from 'node:path';
import { config } from '../config.js';
import { resolveInWorkspace } from '../tools.js';

const exec = promisify(execFile);
const offers = new WeakMap();
const sessions = new Map();
const createdWorktrees = new WeakSet();
const devNull = process.platform === 'win32' ? 'NUL' : '/dev/null';
const LIMIT = 1024 * 1024;
const MAX_CHANGES = 200;
const digest = (s) => createHash('sha256').update(s).digest('hex');
const inside = (root, path) => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`); };

function safePath(path) {
  if (typeof path !== 'string' || !path.trim() || path.length > 1000 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path)) throw new Error('Invalid repository path.');
  // Always enforce the configured workspace, even when called from a scoped turn.
  const abs = isAbsolute(path) ? resolve(path) : resolve(config.workspaceRoots[0], path);
  if (!config.workspaceRoots.some(root => inside(resolve(root), abs))) throw new Error('Repository is outside the allowed workspace.');
  resolveInWorkspace(abs);
  try {
    if (realpathSync(abs) !== abs) throw new Error('symlink');
    if (!lstatSync(abs).isDirectory()) throw new Error('not-directory');
  } catch (error) {
    if (error.message === 'symlink') throw new Error('Symlinked repository paths are refused.');
    throw new Error('Repository path is not an accessible directory.');
  }
  return abs;
}

function safeEnv() {
  // Explicit allowlist: inherited GIT_* variables can redirect config, index,
  // object directories, hooks and Git executables. Do not inherit them.
  const safePathEntries = String(process.env.PATH || '').split(delimiter).filter((p) => {
    if (!p || !isAbsolute(p)) return false;
    try {
      const real = realpathSync(p);
      const info = statSync(real);
      // Never search the selected workspace, relative directories or directories
      // writable by other users for the executable used in preflight.
      return info.isDirectory() && (process.platform === 'win32' || !(info.mode & 0o022)) &&
        !config.workspaceRoots.some(root => inside(realpathSync(root), real));
    } catch { return false; }
  });
  const env = { PATH: safePathEntries.join(delimiter), HOME: process.env.HOME || '',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_SYSTEM: devNull,
    GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' };
  if (process.platform === 'win32' && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return env;
}

async function git(cwd, args, signal) {
  if (signal?.aborted) throw new Error('Cancelled before Git operation.');
  const env = safeEnv();
  if (!env.PATH) throw new Error('Git is unavailable in trusted PATH directories.');
  try {
    const { stdout } = await exec('git', ['-c', `core.hooksPath=${devNull}`, '-c', 'core.fsmonitor=false', '-c', `core.attributesFile=${devNull}`, ...args], {
      cwd, env, timeout: 10000, maxBuffer: LIMIT, encoding: 'utf8', signal,
      windowsHide: true,
    });
    return stdout;
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw new Error('Git operation cancelled. Inspect the repository and worktree manually; no cleanup was attempted.');
    if (error?.code === 'ENOENT') throw new Error('Git is unavailable. Install Git before preparing a worktree.');
    const failure = new Error('Git inspection or worktree creation failed. Inspect Git status and worktrees manually; no cleanup was attempted.');
    failure.exitCode = typeof error?.code === 'number' ? error.code : null;
    throw failure;
  }
}

function limitedNames(path, max) {
  const dir = opendirSync(path);
  const names = [];
  try {
    for (;;) {
      const entry = dir.readSync();
      if (!entry) break;
      if (names.length >= max) throw new Error('metadata limit');
      names.push(entry.name);
    }
    return names;
  } finally { dir.closeSync(); }
}

function requirePlainMetadata(root) {
  const dotGit = join(root, '.git');
  try {
    if (!lstatSync(dotGit).isDirectory() || realpathSync(dotGit) !== dotGit) throw new Error('bad git directory');
    const cfg = join(dotGit, 'config');
    if (!lstatSync(cfg).isFile() || realpathSync(cfg) !== cfg) throw new Error('bad config');
    const hooks = join(dotGit, 'hooks');
    if (!lstatSync(hooks).isDirectory() || realpathSync(hooks) !== hooks) throw new Error('bad hooks');
    if (limitedNames(hooks, 256).some(name => !name.endsWith('.sample'))) throw new Error('active hooks');
    for (const name of ['HEAD', 'index', 'packed-refs']) {
      const file = join(dotGit, name);
      try {
        if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw new Error('unsafe metadata');
      } catch (e) { if (e.code !== 'ENOENT' || name === 'HEAD') throw e; }
    }
    for (const name of ['objects', 'refs']) {
      const dir = join(dotGit, name);
      if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) throw new Error('unsafe metadata');
    }
    // Object alternates can redirect reads outside this repository. Promisor
    // packs can initiate a network fetch merely by inspecting a missing object.
    const alternates = join(dotGit, 'objects', 'info', 'alternates');
    try { lstatSync(alternates); throw new Error('object alternates'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    const pack = join(dotGit, 'objects', 'pack');
    try {
      if (!lstatSync(pack).isDirectory() || realpathSync(pack) !== pack || limitedNames(pack, 1024).some(name => name.endsWith('.promisor'))) throw new Error('unsafe or partial object pack');
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const info = join(dotGit, 'info');
    if (!lstatSync(info).isDirectory() || realpathSync(info) !== info) throw new Error('bad info');
    for (const name of ['exclude', 'attributes']) {
      try {
        const file = join(info, name);
        if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw new Error('unsafe metadata');
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  } catch {
    throw new Error('Refused: linked or symlinked Git metadata, active hooks, or unexpected Git configuration. Inspect the repository manually.');
  }
}

async function inspectState(root, signal) {
  requirePlainMetadata(root);
  const local = await git(root, ['config', '--local', '--no-includes', '--null', '--list'], signal);
  const keys = local.split('\0').filter(Boolean).map(item => item.split('\n', 1)[0].toLowerCase());
  if (keys.some(key => /^(include\.|includeif\.|filter\.|submodule\.|core\.(hookspath|fsmonitor|attributesfile|excludesfile|worktree|sparsecheckout|sshcommand|gitproxy)|diff\.external|merge\..*\.driver|remote\..*\.(promisor|partialclonefilter)|extensions\.(worktreeconfig|partialclone))/.test(key))) {
    throw new Error('Refused: Git includes, hooks, filters, submodules or unsupported worktree configuration require manual review.');
  }
  // A tracked gitlink or a .gitmodules file means checkout may need separate
  // ownership and network decisions. Never initialise/update submodules here.
  try { lstatSync(join(root, '.gitmodules')); throw new Error('submodules'); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Refused: submodules are not supported.'); }
  const baseSha = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'], signal)).trim();
  if (!/^[a-f0-9]{40,64}$/i.test(baseSha)) throw new Error('Cannot determine a pinned base commit.');
  const tree = await git(root, ['ls-tree', '-r', '-z', '--full-tree', baseSha], signal);
  if (tree.split('\0').some(row => /^160000\s/.test(row) || /\t\.gitmodules$/.test(row))) throw new Error('Refused: submodules are not supported.');
  const status = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'], signal);
  const worktrees = await git(root, ['worktree', 'list', '--porcelain', '-z'], signal);
  const statusRows = status.split('\0').filter(Boolean);
  if (statusRows.length > MAX_CHANGES * 2) throw new Error('Too many working tree changes to review safely.');
  const changes = [];
  for (let i = 0; i < statusRows.length; i++) {
    const row = statusRows[i];
    if (!/^(?:[ MADRCU?!]{2}) /.test(row)) throw new Error('Unrecognized Git status; inspect it manually.');
    changes.push({ kind: row.startsWith('??') ? 'untracked' : 'tracked', path: row.slice(3).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '?').slice(0, 240) });
    if (/[RC]/.test(row.slice(0, 2))) i++;
    if (changes.length > MAX_CHANGES) throw new Error('Too many working tree changes to review safely.');
  }
  const existing = worktrees.split('\0').filter(line => line.startsWith('worktree ')).map(line => line.slice(9).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '?').slice(0, 500));
  if (existing.length > 100) throw new Error('Too many existing worktrees to review safely.');
  return { baseSha, changes, existing, stamp: digest([baseSha, local, status, worktrees, tree].join('\0')) };
}

async function requireIgnored(root, candidate, signal) {
  const rel = relative(root, candidate).split('\\').join('/');
  if (!/^\.quasnooze-worktrees\/[a-f0-9]{24}$/.test(rel)) throw new Error('Invalid generated worktree destination.');
  try { await git(root, ['check-ignore', '-q', '--no-index', '--', `${rel}/`], signal); }
  catch (error) {
    if (error.exitCode === 1) throw new Error('Refused: .quasnooze-worktrees/ is not ignored. Add it to .git/info/exclude or .gitignore yourself.');
    throw error;
  }
}

/** An offer is process-local and immutable; branch/path are generated, never supplied by a model. */
export async function inspectCodingRepo(path, { enabled = false, signal } = {}) {
  if (!enabled) throw new Error('Coding worktree mode is disabled.');
  const selected = safePath(path);
  // Rev-parse is read-only and runs with hooks, global/system config and prompts disabled.
  const root = (await git(selected, ['rev-parse', '--show-toplevel'], signal)).trim();
  const canonicalRoot = safePath(root);
  requirePlainMetadata(canonicalRoot);
  const state = await inspectState(canonicalRoot, signal);
  const id = randomBytes(12).toString('hex');
  const branch = `quasnooze/worktree-${id}`;
  const pathOut = join(canonicalRoot, '.quasnooze-worktrees', id);
  // Require the owner to have ignored the worktree directory already; never
  // edit .gitignore or .git/info/exclude on their behalf.
  await requireIgnored(canonicalRoot, pathOut, signal);
  const offer = Object.freeze({ root: canonicalRoot, path: pathOut, branch, baseSha: state.baseSha,
    changes: Object.freeze(state.changes.map(Object.freeze)), existing: Object.freeze(state.existing) });
  offers.set(offer, { stamp: state.stamp, used: false });
  return offer;
}

export async function createCodingWorktree(offer, { approved = false, autonomy = 'interactive', signal } = {}) {
  const record = offers.get(offer);
  if (!record || record.used) throw new Error('Invalid or already used worktree offer.');
  if (autonomy !== 'interactive') throw new Error('Unattended worktree creation is refused.');
  if (approved !== true) throw new Error('Separate approval is required for worktree creation.');
  if (signal?.aborted) throw new Error('Cancelled before worktree creation.');
  record.used = true; // Single use, including failure; never retry after a partial Git operation.
  const root = safePath(offer.root);
  const state = await inspectState(root, signal);
  if (state.stamp !== record.stamp) throw new Error('Repository changed after review; inspect it and approve a new offer.');
  await requireIgnored(root, offer.path, signal);
  const parent = join(root, '.quasnooze-worktrees');
  try { mkdirSync(parent, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw new Error('Could not prepare the worktree directory; no cleanup was attempted.'); }
  if (!lstatSync(parent).isDirectory() || realpathSync(parent) !== parent) throw new Error('Refused: worktree directory is symlinked or unsafe.');
  try { lstatSync(offer.path); throw new Error('exists'); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Refused: worktree destination already exists.'); }
  await git(root, ['worktree', 'add', '-b', offer.branch, '--no-track', offer.path, offer.baseSha], signal);
  if (safePath(offer.path) !== offer.path) throw new Error('Created worktree path changed; inspect it manually.');
  const created = Object.freeze({ path: offer.path, root, branch: offer.branch, baseSha: offer.baseSha });
  createdWorktrees.add(created);
  return created;
}

export function codingSession(sessionId) { return sessions.get(sessionId) || null; }
export function bindCodingSession(sessionId, worktree) {
  if (typeof sessionId !== 'string' || !sessionId || !createdWorktrees.has(worktree)) throw new Error('A session and created worktree are required.');
  sessions.set(sessionId, worktree);
}
export function releaseCodingSession(sessionId) { return sessions.delete(sessionId); }
