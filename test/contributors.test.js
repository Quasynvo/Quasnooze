import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  aggregatePrAuthors,
  aggregateGithubContributors,
  fetchPrAuthors,
  fetchGithubContributors,
} from "../site/contributor-data.js";
import {
  aggregateAuthors,
  contributorGridSize,
  renderContributorsBlock,
  spliceBlock,
} from "../scripts/contributors.js";
import { checkWorkflows } from "../scripts/roadmap-bots.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

const pull = (login, over = {}) => ({
  user: {
    login,
    type: "User",
    html_url: `https://github.com/${login}`,
    avatar_url: "https://avatars.githubusercontent.com/u/1?v=4",
    ...over,
  },
});

test("aggregatePrAuthors counts PRs per author and sorts by count, then name", () => {
  const authors = aggregatePrAuthors([
    pull("bob"), pull("alice"), pull("alice"), pull("bob"), pull("bob"), pull("carol"),
  ]);
  assert.deepEqual(authors.map((a) => [a.login, a.prs]), [["bob", 3], ["alice", 2], ["carol", 1]]);
  assert.equal(authors[0].profile, "https://github.com/bob");
  assert.match(authors[0].avatar, /^https:\/\/github\.com\/bob\.png\?size=112$/);
});

test("aggregatePrAuthors normalises bots and skips unusable logins", () => {
  const authors = aggregatePrAuthors([
    pull("dependabot[bot]", { type: "Bot", avatar_url: "https://avatars.githubusercontent.com/u/9?v=4" }),
    pull("app/renovate[bot]", { type: "Bot" }),
    pull("bad login!"),
    pull(""),
    { user: null },
  ]);
  assert.deepEqual(authors.map((a) => a.login), ["dependabot", "renovate"]);
  assert.equal(authors[0].display, "Dependabot");
  assert.equal(authors[0].isBot, true);
  assert.match(authors[0].avatar, /avatars\.githubusercontent\.com\/u\/9\?v=4&size=112/);
  assert.equal(aggregateAuthors, aggregatePrAuthors, "scripts/contributors.js keeps its export");
});

test("aggregatePrAuthors never trusts a non-GitHub profile or avatar URL", () => {
  const [author] = aggregatePrAuthors([
    pull("alice", { html_url: "javascript:alert(1)", avatar_url: "https://evil.example/a.png" }),
  ]);
  assert.equal(author.profile, "https://github.com/alice");
  assert.equal(author.avatar, "https://github.com/alice.png?size=112");
});

test("aggregateGithubContributors dedupes case-insensitively and sums contributions", () => {
  const authors = aggregateGithubContributors([
    { login: "Alice", contributions: 3 },
    { login: "alice", contributions: 2 },
    { login: "bob", contributions: 4 },
    { login: "bad login", contributions: 99 },
  ]);
  assert.deepEqual(authors.map((a) => [a.login, a.contributions]), [["bob", 4], ["Alice", 5]].sort((x, y) => y[1] - x[1]));
});

const fakeFetch = (pages) => async (url) => {
  const page = Number(new URL(url).searchParams.get("page"));
  return { ok: true, json: async () => pages[page - 1] || [] };
};

test("fetchPrAuthors paginates until a short page and aggregates authors", async () => {
  const page1 = Array.from({ length: 100 }, () => pull("alice"));
  const { pulls, authors } = await fetchPrAuthors({ fetchImpl: fakeFetch([page1, [pull("bob")]]) });
  assert.equal(pulls.length, 101);
  assert.deepEqual(authors.map((a) => [a.login, a.prs]), [["alice", 100], ["bob", 1]]);
});

test("fetchGithubContributors paginates the contributors endpoint", async () => {
  const authors = await fetchGithubContributors({
    fetchImpl: fakeFetch([[{ login: "alice", contributions: 2 }]]),
  });
  assert.deepEqual(authors.map((a) => a.login), ["alice"]);
});

test("renderContributorsBlock emits the animated picture, reduced-motion PNG and static table", () => {
  const block = renderContributorsBlock(
    [
      { login: "alice", display: "alice", profile: "https://github.com/alice", avatar: "https://github.com/alice.png?size=112", prs: 2 },
      { login: "bob", display: "bob", profile: "https://github.com/bob", avatar: "https://github.com/bob.png?size=112", prs: 1 },
    ],
    3,
  );
  assert.match(block, /<kbd>2<\/kbd>/);
  assert.match(block, /2 PR authors · 3 pull requests opened/);
  assert.match(block, /<picture>/);
  assert.match(block, /media="\(prefers-reduced-motion: reduce\)" srcset="assets\/contributors\.png"/);
  assert.match(block, /srcset="assets\/contributors\.gif"/);
  assert.match(block, /<details>/);
  assert.match(block, /alice — 2 PRs/);
});

test("contributorGridSize stays in sync with the Python GIF renderer constants", () => {
  const py = read("scripts/render_contributors.py");
  const constant = (name) => Number(py.match(new RegExp(`^${name} = (\\d+)`, "m"))[1]);
  const columns = constant("COLUMNS");
  const avatarPx = constant("AVATAR_PX");
  const gapPx = constant("GAP_PX");
  const paddingPx = constant("PADDING_PX");
  for (const count of [1, 6, 7, 22]) {
    const rows = Math.max(1, Math.ceil(count / columns));
    assert.deepEqual(contributorGridSize(count), {
      width: columns * avatarPx + (columns - 1) * gapPx + 2 * paddingPx,
      height: rows * avatarPx + (rows - 1) * gapPx + 2 * paddingPx,
    });
  }
});

test("spliceBlock replaces the generated block, inserts before Contributing, and dedupes", () => {
  const block = renderContributorsBlock([{ login: "alice", display: "alice", profile: "https://github.com/alice", avatar: "https://github.com/alice.png?size=112", prs: 1 }], 1);
  const inserted = spliceBlock("# T\n\n---\n\n## Contributing\n\nx\n", block);
  assert.ok(inserted.indexOf("contributors:start") < inserted.indexOf("## Contributing"));

  const doubled = spliceBlock(`${inserted}\n${block}\n`, block);
  assert.equal(doubled.split("contributors:start").length - 1, 1);
});

test("committed manifest, README block and animated assets agree (no hand edits)", () => {
  const manifest = JSON.parse(read("site/data/contributors.json"));
  assert.ok(manifest.authors.length > 0);
  const readme = read("README.md");
  const start = readme.indexOf("contributors:start");
  const end = readme.indexOf("contributors:end");
  assert.ok(start !== -1 && end > start, "README must carry the generated contributors block");
  const block = readme.slice(start, end);
  assert.match(block, new RegExp(`<kbd>${manifest.authors.length}</kbd>`));
  assert.match(block, new RegExp(`${manifest.totalPrs} pull requests opened`));
  assert.match(block, /assets\/contributors\.gif/);
  assert.match(block, /assets\/contributors\.png/);
  for (const author of manifest.authors) {
    assert.ok(block.includes(`alt="${author.display}"`), `README block missing ${author.display}`);
  }

  const gif = readFileSync(join(root, "assets/contributors.gif"));
  assert.equal(gif.subarray(0, 6).toString(), "GIF89a");
  const png = readFileSync(join(root, "assets/contributors.png"));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // GIF canvas must match the JS grid size for the committed author count.
  const { width, height } = contributorGridSize(manifest.authors.length);
  assert.equal(gif.readUInt16LE(6), width);
  assert.equal(gif.readUInt16LE(8), height);
  assert.equal(png.readUInt32BE(16), width);
  assert.equal(png.readUInt32BE(20), height);
});

test("site-data carries the PR-author manifest for the Community page", () => {
  const data = JSON.parse(read("site/data/site-data.json"));
  const manifest = JSON.parse(read("site/data/contributors.json"));
  assert.equal(data.community.prAuthors.count, manifest.authors.length);
  assert.equal(data.community.prAuthors.totalPrs, manifest.totalPrs);
});

test("contributor generator and browser helper target the current repository", async () => {
  const { CONTRIBUTOR_REPO, CONTRIBUTOR_API } = await import("../site/contributor-data.js");
  assert.equal(CONTRIBUTOR_REPO, "RANJITHROSAN17/Quasnooze");
  assert.equal(CONTRIBUTOR_API, "https://api.github.com/repos/RANJITHROSAN17/Quasnooze");
  assert.ok(read("scripts/contributors.js").includes('const REPO = "RANJITHROSAN17/Quasnooze";'));
  const manifest = JSON.parse(read("site/data/contributors.json"));
  assert.equal(manifest.repo, CONTRIBUTOR_REPO);
});

test("contributors refresh workflow is scheduled, SHA-pinned and read-only at the top level", () => {
  const path = join(root, ".github/workflows/contributors-refresh.yml");
  assert.ok(existsSync(path));
  const yml = readFileSync(path, "utf8");
  assert.match(yml, /schedule:/);
  assert.match(yml, /cron:/);
  // New PR authors must appear without waiting for the daily run: regenerate
  // on every PR close (merged or not) and auto-merge the refresh PR.
  assert.match(yml, /pull_request:\s*\n\s+types: \[closed\]/);
  assert.match(yml, /pr merge .*--auto/);
  assert.match(yml, /scripts\/contributors\.js|npm run contributors/);
  assert.match(yml, /render_contributors\.py/);
  // Unique branch per run avoids date-name push collisions; fork PRs have a
  // read-only token so they must not attempt to push a refresh branch.
  assert.match(yml, /contributors\/refresh-\$\{GITHUB_RUN_ID\}/);
  assert.match(yml, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  const { errors } = checkWorkflows(root);
  assert.deepEqual(errors, []);
});

test("Community page hydrates contributors with reduced-motion-safe animation hooks", () => {
  const subpage = read("site/subpage.js");
  assert.match(subpage, /contributor-data\.js/);
  assert.match(subpage, /fetchGithubContributors/);
  const css = read("site/style.css");
  assert.match(css, /@keyframes contributor-arrive/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /body\.reduce-motion \.contributor-chip/);
});

test("avatar fetch stays behind the URL allowlist with timeout and size cap", () => {
  const py = read("scripts/render_contributors.py");
  // fetch_avatar must never become an open proxy: the URL is
  // allowlist-validated before the request (https + GitHub hosts), the
  // post-redirect URL is re-validated, and the download is time-boxed and
  // size-capped with no credentials attached. Pin all of it.
  assert.match(py, /ALLOWED_AVATAR_HOSTS = \{[^}]*"github\.com"[^}]*"avatars\.githubusercontent\.com"/);
  assert.match(py, /checked_avatar_url\(url\)/);
  assert.match(py, /checked_avatar_url\(response\.geturl\(\)\)/);
  assert.match(py, /urllib\.request\.urlopen\(/);
  assert.match(py, /timeout=25/);
  assert.match(py, /MAX_AVATAR_BYTES/);
  // The renderer is stdlib-only by design (no Pillow/requests to keep
  // patched); pin that too so a dependency cannot creep back in.
  assert.doesNotMatch(py, /from PIL import|import requests/);
});
