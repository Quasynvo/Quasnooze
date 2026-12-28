import test from "node:test";
import assert from "node:assert/strict";

import { TRACKER_CODES, mintWriteApproval } from "../src/tracker/adapter.js";
import { createGitHubTrackerAdapter, createGitLabTrackerAdapter } from "../src/tracker/remote.js";

test("#189: disabled or insecure setup fails closed with zero egress", async () => {
  assert.throws(
    () => createGitHubTrackerAdapter({ enabled: false, host: "https://api.github.com", repo: "org/repo" }),
    (err) => err.code === TRACKER_CODES.DISABLED,
  );
  assert.throws(
    () => createGitHubTrackerAdapter({ enabled: true, host: "http://api.github.com", repo: "org/repo" }),
    (err) => err.code === TRACKER_CODES.UNSAFE_PATH,
  );
  assert.throws(
    () => createGitLabTrackerAdapter({ enabled: true, host: "https://user:pass@gitlab.example", repo: "org/repo" }),
    (err) => err.code === TRACKER_CODES.UNSAFE_PATH,
  );
});

test("#189: GitHub and GitLab adapters bound pagination, block redirects, redact tokens, and gate writes", async () => {
  const token = "ghp_secretTokenValue123456";
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, redirect: init.redirect, hasAuth: Boolean(init.headers.Authorization || init.headers["PRIVATE-TOKEN"]) });
    if (url.includes("/issues/redirect")) {
      return { status: 302, ok: false, headers: { get: () => "https://evil.example/steal" }, text: async () => "" };
    }
    if (init.method === "POST") {
      return { status: 201, ok: true, headers: { get: () => null }, text: async () => JSON.stringify({ number: 99, title: "Drafted", state: "open", body: "ok", labels: ["needs-triage"] }) };
    }
    if (url.includes("page=1") && url.includes("github")) {
      return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify([{ number: 7, title: "GH issue", state: "open", body: "hi", labels: [{ name: "bug" }] }]) };
    }
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify([{ iid: 12, title: "GL issue", state: "opened", description: "desc", labels: ["triage"] }]) };
  };

  const gh = createGitHubTrackerAdapter({
    enabled: true,
    host: "https://api.github.com",
    repo: "Quasynvo/Quasnooze",
    token,
    fetchImpl: fakeFetch,
  });
  assert.doesNotMatch(gh.describe(), new RegExp(token));

  const ghList = await gh.list();
  assert.equal(ghList.length, 1);
  assert.equal(ghList[0].id, "7");
  assert.equal(calls[0].redirect, "manual");

  await assert.rejects(() => gh.read("redirect"), (err) => err.code === TRACKER_CODES.UNSAFE_PATH);

  // Preview + denial + unattended execute zero POST requests
  const writesBefore = calls.filter((c) => c.method === "POST").length;
  const preview = await gh.draft({ title: "New ticket", previewOnly: true });
  assert.equal(preview.writesPerformed, 0);
  await assert.rejects(() => gh.draft({ title: "Unapproved" }), (err) => err.code === TRACKER_CODES.NO_APPROVAL);
  await assert.rejects(() => gh.draft({ title: "Unattended", unattended: true, approval: mintWriteApproval({ tool: "tracker_draft" }) }), (err) => err.code === TRACKER_CODES.NO_APPROVAL);
  assert.equal(calls.filter((c) => c.method === "POST").length, writesBefore);

  // Approved write executes exactly once
  const created = await gh.draft({ title: "Drafted", body: "details", labels: ["needs-triage"], approval: mintWriteApproval({ tool: "tracker_draft" }) });
  assert.equal(created.id, "99");
  assert.equal(calls.filter((c) => c.method === "POST").length, writesBefore + 1);

  const gl = createGitLabTrackerAdapter({
    enabled: true,
    host: "https://gitlab.example.com",
    repo: "group/project",
    token: "glpat_1234567890",
    fetchImpl: fakeFetch,
  });
  const glList = await gl.list();
  assert.equal(glList[0].id, "12");
  assert.equal(glList[0].source, "gitlab");
});
