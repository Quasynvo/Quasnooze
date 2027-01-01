import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  TRACKER_CODES,
  mintWriteApproval,
} from "../src/tracker/adapter.js";
import {
  createGitHubTrackerAdapter,
  createGitLabTrackerAdapter,
  createTrackerAdapter,
  normalizeRemoteSetup,
} from "../src/tracker/remote.js";
import { createGitHubAdapter } from "../src/tracker/github.js";
import { createGitLabAdapter } from "../src/tracker/gitlab.js";
import {
  createTrackerRegistry,
  suggestRemoteHosts,
} from "../src/tracker/setup.js";

const GH_TOKEN = "ghp_fakeTokenValue123456";
const GL_TOKEN = "glpat_fakeTokenValue123456";

function response(payload, { status = 200, headers = {}, url } = {}) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => headers[name.toLowerCase()] ?? headers[name] ?? null },
    text: async () => text,
    ...(url ? { url } : {}),
  };
}

function issue(number, title = `Issue ${number}`) {
  return { id: 9000 + number, number, title, state: "open", body: `Body ${number}`, labels: [] };
}

function gitlabIssue(iid, title = `Issue ${iid}`) {
  return { id: 9000 + iid, iid, title, state: "opened", description: `Body ${iid}`, labels: [] };
}

function approvalFor(adapter, preview, {
  tool = "tracker_draft",
  operation = "draft",
  sessionId = "session",
    origin = adapter.origin,
    repo = adapter.repo,
    target = preview.target ?? "",
  } = {}) {
  return mintWriteApproval({
    tool,
    sessionId,
    origin,
    repo,
    operation,
    previewSha256: preview.sha256,
    target,
  });
}

test("#189: disabled and insecure setup fails closed with zero egress", () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; throw new Error("must not connect"); };
  const base = { host: "https://api.github.com", repo: "org/repo", fetchImpl };
  assert.throws(() => createGitHubTrackerAdapter(base), (error) => error.code === TRACKER_CODES.DISABLED);
  assert.throws(() => createGitHubTrackerAdapter({ ...base, enabled: false }), (error) => error.code === TRACKER_CODES.DISABLED);
  assert.throws(
    () => createGitHubTrackerAdapter({ ...base, enabled: true, host: "http://api.github.com" }),
    (error) => error.code === TRACKER_CODES.UNSAFE_PATH,
  );
  assert.throws(
    () => createGitLabTrackerAdapter({ enabled: true, host: "https://user:pass@gitlab.example", repo: "org/repo", fetchImpl }),
    (error) => error.code === TRACKER_CODES.UNSAFE_PATH,
  );
  assert.throws(
    () => createGitHubTrackerAdapter({ ...base, enabled: true, repo: "https://evil.example/org/repo" }),
    (error) => error.code === TRACKER_CODES.UNSAFE_PATH,
  );
  assert.equal(calls, 0);

  // Loopback HTTP is a test-only explicit exception, not a production fallback.
  const loopback = createGitHubTrackerAdapter({
    enabled: true,
    host: "http://127.0.0.1:8765",
    repo: "org/repo",
    allowLoopbackForTests: true,
    fetchImpl,
  });
  assert.equal(loopback.origin, "http://127.0.0.1:8765");
  assert.equal(calls, 0);
  assert.equal(createGitHubAdapter, createGitHubTrackerAdapter);
  assert.equal(createGitLabAdapter, createGitLabTrackerAdapter);
  assert.equal(typeof createTrackerAdapter, "function");
  assert.deepEqual(suggestRemoteHosts("github"), ["https://api.github.com"]);
});

test("#189: canonical repo mapping and bounded GitHub/GitLab pagination use fake fixtures", async () => {
  const githubCalls = [];
  const github = createGitHubTrackerAdapter({
    enabled: true,
    host: "https://api.github.com",
    repo: "https://github.com/Quasynvo/Quasnooze.git",
    token: GH_TOKEN,
    pageSize: 2,
    maxPages: 2,
    maxItems: 3,
    fetchImpl: async (url, init) => {
      githubCalls.push({ url, init });
      const page = Number(new URL(url).searchParams.get("page"));
      if (page === 1) return response([issue(1), { ...issue(2), pull_request: {} }]);
      if (page === 2) return response([issue(3), issue(4)]);
      throw new Error("pagination exceeded its bound");
    },
  });
  assert.equal(github.repo, "Quasynvo/Quasnooze");
  const board = await github.list();
  assert.deepEqual(board.map((ticket) => ticket.id), ["1", "3", "4"]);
  assert.equal(board[0].id, "1", "the public issue number, not GitHub's global id, is canonical");
  assert.equal(board.total, 3);
  assert.equal(board.tickets.length, 3);
  assert.equal(board.truncated, true);
  assert.equal(githubCalls.length, 2);
  assert.ok(githubCalls.every((call) => call.init.redirect === "manual"));
  assert.ok(githubCalls.every((call) => new URL(call.url).origin === "https://api.github.com"));
  assert.ok(githubCalls.every((call) => call.init.headers.Authorization === `Bearer ${GH_TOKEN}`));

  const gitlabCalls = [];
  const gitlab = createGitLabTrackerAdapter({
    enabled: true,
    host: "https://gitlab.example.com",
    repo: "group/subgroup/project",
    token: GL_TOKEN,
    pageSize: 1,
    fetchImpl: async (url, init) => {
      gitlabCalls.push({ url, init });
      return response([]);
    },
  });
  await gitlab.list();
  assert.equal(gitlab.repo, "group/subgroup/project");
  assert.match(gitlabCalls[0].url, /^https:\/\/gitlab\.example\.com\/api\/v4\/projects\/group%2Fsubgroup%2Fproject\/issues\?/);
  assert.equal(gitlabCalls[0].init.headers["PRIVATE-TOKEN"], GL_TOKEN);
  assert.throws(
    () => normalizeRemoteSetup({ provider: "github", host: "https://api.github.com", repo: "one/two/three" }),
    (error) => error.code === TRACKER_CODES.INVALID,
  );

  const gitlabPages = [];
  const pagedGitlab = createGitLabTrackerAdapter({
    enabled: true,
    host: "https://gitlab.example.com",
    repo: "group/project",
    pageSize: 2,
    maxPages: 2,
    maxItems: 3,
    fetchImpl: async (url) => {
      gitlabPages.push(url);
      const page = Number(new URL(url).searchParams.get("page"));
      if (page === 1) return response([gitlabIssue(1), gitlabIssue(2)]);
      if (page === 2) return response([gitlabIssue(3), gitlabIssue(4)]);
      throw new Error("GitLab pagination exceeded its bound");
    },
  });
  const gitlabBoard = await pagedGitlab.list();
  assert.deepEqual(gitlabBoard.map((ticket) => ticket.id), ["1", "2", "3"]);
  assert.equal(gitlabBoard.truncated, true);
  assert.equal(gitlabPages.length, 2);
});

test("#189: transport errors, redirects, response bounds, and credentials never leak", async () => {
  const make = (fetchImpl, extra = {}) => createGitHubTrackerAdapter({
    enabled: true,
    host: "https://api.github.com",
    repo: "org/repo",
    token: GH_TOKEN,
    fetchImpl,
    ...extra,
  });

  await assert.rejects(
    () => make(async () => response({ message: GH_TOKEN }, { status: 500 })).list(),
    (error) => error.code === TRACKER_CODES.INVALID && !error.message.includes(GH_TOKEN),
  );
  await assert.rejects(
    () => make(async () => { throw new Error(`transport ${GH_TOKEN}`); }).list(),
    (error) => error.code === TRACKER_CODES.INVALID && !error.message.includes(GH_TOKEN),
  );

  let redirectCalls = 0;
  await assert.rejects(
    () => make(async () => {
      redirectCalls += 1;
      return response("", { status: 302, headers: { location: "https://evil.example/steal" } });
    }).read("1"),
    (error) => error.code === TRACKER_CODES.UNSAFE_PATH,
  );
  assert.equal(redirectCalls, 1, "a redirect is never followed");

  await assert.rejects(
    () => make(async () => response([issue(1)], { url: "https://evil.example/issues" })).list(),
    (error) => error.code === TRACKER_CODES.UNSAFE_PATH,
  );
  await assert.rejects(
    () => make(async () => response([issue(1)], { url: "https://api.github.com/repos/other/repo/issues" })).list(),
    (error) => error.code === TRACKER_CODES.UNSAFE_PATH,
  );

  let invalidIdCalls = 0;
  const invalidIds = make(async () => { invalidIdCalls += 1; return response([]); });
  await assert.rejects(() => invalidIds.read("not-a-number"), (error) => error.code === TRACKER_CODES.UNSAFE_PATH);
  await assert.rejects(() => invalidIds.comment({ id: "1-2", body: "no request" }), (error) => error.code === TRACKER_CODES.UNSAFE_PATH);
  assert.equal(invalidIdCalls, 0, "invalid remote ids never reach the transport");

  let bodyRead = false;
  await assert.rejects(
    () => make(async () => ({
      status: 200,
      ok: true,
      headers: { get: (name) => name.toLowerCase() === "content-length" ? "999999" : null },
      text: async () => { bodyRead = true; return "[]"; },
    })).list(),
    (error) => error.code === TRACKER_CODES.INVALID,
  );
  assert.equal(bodyRead, false, "an oversized declared body is refused before reading");

  const encoder = new TextEncoder();
  await assert.rejects(
    () => make(async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("x".repeat(12)));
          controller.enqueue(encoder.encode("y".repeat(12)));
          controller.close();
        },
      }),
    }), { maxResponseBytes: 16 }).list(),
    (error) => error.code === TRACKER_CODES.INVALID && /exceeded/.test(error.message),
  );

  await assert.rejects(
    () => make(async () => response([{ ...issue(1), title: GH_TOKEN }])).list(),
    (error) => error.code === TRACKER_CODES.INVALID && !error.message.includes(GH_TOKEN),
  );
  await assert.rejects(() => make(async () => response("not json")).list(), (error) => error.code === TRACKER_CODES.INVALID);
  await assert.rejects(
    () => make(async () => response([{ ...issue(1), title: "bad\u0085title" }])).list(),
    (error) => error.code === TRACKER_CODES.INVALID,
  );
});

test("#189: create previews and every write require fresh origin-session approval", async () => {
  const calls = [];
  const github = createGitHubTrackerAdapter({
    enabled: true,
    host: "https://api.github.com",
    repo: "org/repo",
    token: GH_TOKEN,
    sessionId: "session",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (init.method === "POST") return response({ number: 99, title: "Created", state: "open", body: "ok", labels: ["bug"] }, { status: 201 });
      return response([]);
    },
  });
  const input = { title: "New ticket", body: "Details", labels: ["bug"] };
  await assert.rejects(
    () => github.draft({ ...input, id: "local-slug", previewOnly: true }),
    (error) => error.code === TRACKER_CODES.UNSAFE_PATH,
  );
  assert.equal(calls.length, 0, "invalid remote draft ids make no request");
  const preview = await github.draft({ ...input, previewOnly: true });
  assert.equal(preview.writesPerformed, 0);
  assert.equal(calls.length, 0);

  await assert.rejects(() => github.draft({ ...input, approval: null }), (error) => error.code === TRACKER_CODES.NO_APPROVAL);
  await assert.rejects(() => github.draft({ ...input, approved: false }), (error) => error.code === TRACKER_CODES.NO_APPROVAL);
  const unattendedApproval = approvalFor(github, preview);
  await assert.rejects(
    () => github.draft({ ...input, preview, approval: unattendedApproval, unattended: true }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  assert.equal(calls.length, 0, "denial and unattended mode make zero write requests");
  const malformedUnattended = approvalFor(github, preview);
  await assert.rejects(
    () => github.draft({ ...input, preview, approval: malformedUnattended, unattended: 1 }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  const malformedDenial = approvalFor(github, preview);
  await assert.rejects(
    () => github.draft({ ...input, preview, approval: malformedDenial, approved: 0 }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  assert.equal(calls.length, 0, "non-boolean flags fail closed too");

  const wrongSession = approvalFor(github, preview, { sessionId: "other-session" });
  await assert.rejects(
    () => github.draft({ ...input, preview, approval: wrongSession }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  const wrongOrigin = approvalFor(github, preview, { origin: "https://evil.example" });
  await assert.rejects(
    () => github.draft({ ...input, preview, approval: wrongOrigin }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  const wrongOperation = approvalFor(github, preview, { operation: "comment" });
  await assert.rejects(
    () => github.draft({ ...input, preview, approval: wrongOperation }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  assert.equal(calls.length, 0, "mismatched approvals make zero requests");

  const approval = approvalFor(github, preview);
  const created = await github.draft({ ...input, preview, approval });
  assert.equal(created.id, "99");
  assert.equal(created.writesPerformed, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), { title: input.title, body: input.body, labels: input.labels });

  await assert.rejects(
    () => github.draft({ ...input, preview, approval }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  assert.equal(calls.length, 1, "a consumed approval cannot be replayed");

  // The hash-bound form is equivalent to passing the preview object itself.
  const secondInput = { title: "Second ticket", body: "Second body", labels: [] };
  const secondPreview = await github.previewDraft(secondInput);
  const secondApproval = approvalFor(github, secondPreview);
  await github.draft({ ...secondInput, approval: secondApproval });
  assert.equal(calls.length, 2);
});

test("#189: GitLab create, comment, and label changes are individual previewed writes", async () => {
  const calls = [];
  const gitlab = createGitLabTrackerAdapter({
    enabled: true,
    host: "https://gitlab.example.com",
    repo: "group/project",
    token: GL_TOKEN,
    sessionId: "session",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (init.method === "POST" && url.endsWith("/notes")) return response({ id: 555, body: "A note" }, { status: 201 });
      if (init.method === "POST") return response(gitlabIssue(12, "Created"), { status: 201 });
      if (init.method === "PUT") return response(gitlabIssue(12, "Labelled"));
      return response([]);
    },
  });

  const draftInput = { title: "Created", body: "Description", labels: ["bug"] };
  const draftPreview = await gitlab.draft({ ...draftInput, previewOnly: true });
  await gitlab.draft({
    ...draftInput,
    preview: draftPreview,
    approval: approvalFor(gitlab, draftPreview),
  });
  assert.match(calls[0].url, /\/api\/v4\/projects\/group%2Fproject\/issues$/);
  assert.deepEqual(JSON.parse(calls[0].init.body), { title: "Created", description: "Description", labels: "bug" });

  const commentPreview = await gitlab.comment({ id: "12", body: "A note", previewOnly: true });
  assert.equal(commentPreview.writesPerformed, 0);
  const wrongTargetApproval = approvalFor(gitlab, commentPreview, { tool: "tracker_comment", operation: "comment" });
  await assert.rejects(
    () => gitlab.comment({ id: "13", body: "A note", preview: commentPreview, approval: wrongTargetApproval }),
    (error) => error.code === TRACKER_CODES.NO_APPROVAL,
  );
  assert.equal(calls.length, 1, "an approval for one issue cannot be used for another");
  await gitlab.comment({
    id: "12",
    body: "A note",
    preview: commentPreview,
    approval: approvalFor(gitlab, commentPreview, { tool: "tracker_comment", operation: "comment" }),
  });
  assert.match(calls[1].url, /\/issues\/12\/notes$/);
  assert.equal(calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].init.body), { body: "A note" });

  const labelPreview = await gitlab.setLabels({ id: "12", labels: ["bug", "triage"], previewOnly: true });
  await gitlab.setLabels({
    id: "12",
    labels: ["bug", "triage"],
    preview: labelPreview,
    approval: approvalFor(gitlab, labelPreview, { tool: "tracker_set_labels", operation: "setLabels" }),
  });
  assert.match(calls[2].url, /\/issues\/12$/);
  assert.equal(calls[2].init.method, "PUT");
  assert.deepEqual(JSON.parse(calls[2].init.body), { labels: "bug,triage" });
  assert.equal(calls.length, 3, "each operation sends exactly one request");

  const beforeDenied = calls.length;
  await assert.rejects(() => gitlab.comment({ id: "12", body: "denied" }), (error) => error.code === TRACKER_CODES.NO_APPROVAL);
  await assert.rejects(() => gitlab.setLabels({ id: "12", labels: ["denied"] }), (error) => error.code === TRACKER_CODES.NO_APPROVAL);
  assert.equal(calls.length, beforeDenied);
});

test("#189: registry setup stores no credential and never falls back to local storage", async () => {
  const state = mkdtempSync(join(tmpdir(), "tracker-remote-state-"));
  const repo = mkdtempSync(join(tmpdir(), "tracker-remote-repo-"));
  const file = join(state, "tracker-config.json");
  const calls = [];
  const env = { QUASNOOZE_TRACKER: "on", QUASNOOZE_GITHUB_TOKEN: GH_TOKEN };
  const registry = createTrackerRegistry({
    dataDir: state,
    env,
    file,
    sessionId: "session",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response([issue(1)]);
    },
  });
  try {
    assert.throws(
      () => registry.configureRemote({ repoDir: repo, provider: "github", host: "https://api.github.com", repo: "org/repo" }),
      (error) => error.code === TRACKER_CODES.NO_APPROVAL,
    );
    assert.equal(existsSync(file), false);

    const wrongRepoApproval = mintWriteApproval({
      tool: "tracker_setup",
      sessionId: "session",
      origin: "https://api.github.com",
      repo: "other/repository",
    });
    assert.throws(
      () => registry.configureRemote({
        repoDir: repo,
        provider: "github",
        host: "https://api.github.com",
        repo: "org/repo",
        approval: wrongRepoApproval,
        sessionId: "session",
      }),
      (error) => error.code === TRACKER_CODES.NO_APPROVAL,
    );
    assert.equal(existsSync(file), false, "a same-origin approval for another repo writes no config");

    const setupApproval = mintWriteApproval({
      tool: "tracker_setup",
      sessionId: "session",
      origin: "https://api.github.com",
      repo: "org/repo",
    });
    registry.configure({
      repoDir: repo,
      provider: "github",
      host: "https://api.github.com",
      repo: "org/repo",
      approval: setupApproval,
      sessionId: "session",
    });
    const stored = readFileSync(file, "utf8");
    assert.equal(stored.includes(GH_TOKEN), false);
    assert.equal("token" in registry.entryFor(repo), false);
    assert.equal(registry.entryFor(repo).kind, "github");

    await assert.rejects(() => registry.adapterFor(repo), (error) => error.code === TRACKER_CODES.UNCONFIGURED);
    assert.equal(calls.length, 0, "ordinary local-tool adapter lookup cannot trigger remote egress");
    const adapter = await registry.remoteAdapterFor(repo);
    assert.equal(adapter.kind, "github");
    assert.equal((await adapter.list()).length, 1);
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${GH_TOKEN}`);
    assert.equal(new URL(calls[0].url).origin, "https://api.github.com");
  } finally {
    rmSync(state, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  }
});
