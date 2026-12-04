import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * The contributor queue bot's whole safety argument is "a human reviews roadmap.json in a PR".
 * That only holds if a half-specified entry fails here, in CI, instead of becoming an issue a
 * newcomer cannot start. These tests pin the four guards that matter.
 */

const SCRIPT = resolve("scripts/validate-roadmap.js");
const MANIFEST = resolve(".github/roadmap.json");

const item = (over = {}) => ({
  id: "x-1",
  title: "t",
  status: "ready",
  difficulty: "easy",
  labels: ["good first issue"],
  files: ["README.md"],
  verify: "node --test",
  body: "## Context\nc\n## Acceptance criteria\n- [ ] a\n## How to verify\n```bash\nnode --test\n```\n## Time estimate\n~1h",
  ...over,
});

function run(manifestPath) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, manifestPath], { encoding: "utf8" });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function fixture(doc) {
  const dir = mkdtempSync(join(tmpdir(), "roadmap-"));
  const path = join(dir, "roadmap.json");
  writeFileSync(path, JSON.stringify(doc));
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the committed manifest is valid", () => {
  const { code, out } = run(MANIFEST);
  assert.equal(code, 0, out);
  assert.match(out, /OK/);
});

test("a filing candidate with no acceptance criteria is refused", () => {
  const { path, cleanup } = fixture({
    meta: { open_easy_cap: 3 },
    items: [item({ body: "## Context\nonly context" })],
  });
  try {
    const { code, out } = run(path);
    assert.equal(code, 1);
    assert.match(out, /acceptance criteria/i);
  } finally {
    cleanup();
  }
});

test("a filing candidate with no verification command is refused", () => {
  const { path, cleanup } = fixture({
    meta: { open_easy_cap: 3 },
    items: [item({ verify: undefined })],
  });
  try {
    const { code, out } = run(path);
    assert.equal(code, 1);
    assert.match(out, /verify/i);
  } finally {
    cleanup();
  }
});

test("more than the easy cap is refused, so the queue cannot become a graveyard", () => {
  const items = Array.from({ length: 4 }, (_, i) => item({ id: `e-${i}` }));
  const { path, cleanup } = fixture({ meta: { open_easy_cap: 3 }, items });
  try {
    const { code, out } = run(path);
    assert.equal(code, 1);
    assert.match(out, /cap 3/);
  } finally {
    cleanup();
  }
});

test("backlog entries are exempt from the completeness gate", () => {
  const { path, cleanup } = fixture({
    meta: { open_easy_cap: 3 },
    items: [item({ status: "backlog", body: "rough idea", files: undefined, verify: undefined })],
  });
  try {
    const { code, out } = run(path);
    assert.equal(code, 0, out);
  } finally {
    cleanup();
  }
});

/**
 * Rule 4 of docs/contributing-queue.md: the bot may close only issues it created, and the
 * closing comment must name a release. `PINCH_RELEASE` was set nowhere — no workflow, no
 * .env.example, no script — so the comment always read "Shipped in the next release", a name
 * no reader can open. These two tests pin the repair: a release comes from the reviewed
 * manifest, and when it is missing the bot refuses instead of inventing one.
 */

const WORKFLOW = resolve(".github/workflows/contributor-queue.yml");

test("the closing comment reads its release from the manifest, never from an unset env var", async () => {
  const { readFileSync } = await import("node:fs");
  const yml = readFileSync(WORKFLOW, "utf8");

  // Comments may name the old variable - that history is worth keeping. Executable lines may not.
  const code = yml.split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(code, /PINCH_RELEASE/, "PINCH_RELEASE is set nowhere; reading it is how the release name became fiction");
  assert.doesNotMatch(code, /the next release/, "the fabricated fallback name is back");
  assert.match(code, /jq -r '\.meta\.latest_release \/\/ empty' \.github\/roadmap\.json/);
});

test("an unset latest_release makes the bot refuse to close, not guess", async () => {
  const { readFileSync } = await import("node:fs");
  const yml = readFileSync(WORKFLOW, "utf8");

  // The guard must sit between the author check and the close, and must skip this issue only.
  const authorCheck = yml.indexOf("refusing to close #$NUM (author:");
  const guard = yml.indexOf('if [ -z "$RELEASE" ]');
  const comment = yml.indexOf('gh issue comment "$NUM"');
  assert.ok(authorCheck > 0 && guard > authorCheck && comment > guard, "the release guard must run after the author check and before the comment");
  assert.match(yml.slice(guard, comment), /::warning::not closing #\$NUM/);
  assert.match(yml.slice(guard, comment), /\bcontinue\b/, "without continue the loop closes an unnamed release anyway");
});

test("the committed manifest declares latest_release, so the field cannot go missing", async () => {
  const { readFileSync } = await import("node:fs");
  const doc = JSON.parse(readFileSync(MANIFEST, "utf8"));
  assert.ok("latest_release" in doc.meta, "meta.latest_release must exist, empty until a release is cut");
});


test("every workflow action stays SHA-pinned and top-level permissions stay read-only for OpenSSF Scorecard", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { checkWorkflows } = await import("../scripts/roadmap-bots.js");
  const { files, errors } = checkWorkflows();
  assert.ok(files >= 7);
  assert.deepEqual(errors, []);

  const tempRepo = mkdtempSync(join(tmpdir(), "quasnooze-wf-check-"));
  try {
    mkdirSync(join(tempRepo, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(tempRepo, ".github/workflows/bad.yml"),
      [
        "name: Bad",
        "on: [push]",
        "permissions:",
        "  contents: read",
        "  issues: write",
        "jobs:",
        "  run:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      ].join("\n"),
    );
    const bad = checkWorkflows(tempRepo);
    assert.equal(bad.errors.length, 1);
    assert.match(bad.errors[0], /top-level permissions must be read-only/);
  } finally {
    rmSync(tempRepo, { recursive: true, force: true });
  }
});

test("roadmap status, issue classifier, and PR context helpers stay deterministic and drift-free", async () => {
  const {
    loadRoadmap,
    detectFileDrift,
    renderStatusMarkdown,
    classifyIssue,
    renderPrContext,
    STATUS_MARKER,
  } = await import("../scripts/roadmap-bots.js");
  const rm = loadRoadmap();
  assert.deepEqual(detectFileDrift(rm), []);

  const md = renderStatusMarkdown(rm, [
    { number: 42, state: "OPEN", body: "hello\n<!-- roadmap:pinch-004-session-history-search -->" },
  ]);
  assert.ok(md.startsWith(STATUS_MARKER));
  assert.match(md, /#42/);

  const labels = classifyIssue("Telegram voice note fails on reconnect", "Whisper transcription error");
  assert.ok(labels.includes("area/channels"));
  assert.ok(labels.includes("area/voice"));
  assert.ok(labels.includes("type/bug"));

  // Match against whatever is still open rather than a hard-coded id: this test
  // is about the file→task lookup, and pinning it to one task meant the
  // assertion silently depended on that task never shipping.
  const openTask = rm.items.find(
    (i) => i.status !== "shipped" && (i.files || []).includes("src/store.js"),
  );
  assert.ok(openTask, "the roadmap should still have an open task touching src/store.js");
  const ctx = renderPrContext(rm, ["src/store.js"], "Implements session search");
  assert.match(ctx, new RegExp(openTask.id));
  assert.match(ctx, /Closes #<issue-number>/);
});

test("contributor-queue checks --state all so closed issues are never re-filed as duplicates", async () => {
  const { readFileSync } = await import("node:fs");
  const yml = readFileSync(WORKFLOW, "utf8");
  assert.match(yml, /gh api --paginate --slurp/);
  assert.match(yml, /issues\?state=all&per_page=100/);
  assert.match(yml, /issues:[ \t]*\r?\n\s*types:\s*\[closed\]/);
});

test('auto_file must be a literal boolean, never an ambiguous string', () => {
  const {path,cleanup}=fixture({items:[item({auto_file:'false'})]});
  try {const result=run(path);assert.equal(result.code,1);assert.match(result.out,/auto_file must be a boolean/);}
  finally {cleanup();}
});
test('status dashboard distinguishes manually gated work from auto-filing candidates', async () => {
  const {renderStatusMarkdown}=await import('../scripts/roadmap-bots.js');
  const output=renderStatusMarkdown({items:[item({id:'gated',auto_file:false})]},[]);
  assert.match(output,/Maintainer approval required/);
});
test('medium candidates use the reviewed total cap, not easy-cap plus one',()=>{
 const {path,cleanup}=fixture({meta:{open_easy_cap:3,open_curated_cap:10},items:Array.from({length:10},(_,i)=>item({id:`medium-${i}`,difficulty:'medium'}))});
 try {assert.equal(run(path).code,0);} finally {cleanup();}
});
test('a cap beyond the authorized ceiling is rejected',()=>{
 const {path,cleanup}=fixture({meta:{open_easy_cap:3,open_curated_cap:21},items:[]});
 try {const result=run(path);assert.equal(result.code,1);assert.match(result.out,/1 to 20/);} finally {cleanup();}
});
test('both automated issue publishers share a serialization group',async()=>{
 const {readFileSync}=await import('node:fs');
 for (const name of ['growth','contributor-queue']) assert.match(readFileSync(`.github/workflows/${name}.yml`,'utf8'),/group: contributor-issue-publishing/);
});

test('dependency references are validated, and a date is refused rather than ignored', () => {
  for (const [items, pattern] of [
    // Ordering is dependency. A date the queue does not read is a schedule that
    // lies to whoever reads the manifest, so the validator refuses it outright.
    [[item({not_before:'2026-11-10'})], /not_before is not supported/],
    [[item({depends_on:['missing']})], /unknown dependency/],
    [[item({depends_on:'other'})], /depends_on/],
    [[item({id:'a',depends_on:['b']}),item({id:'b',depends_on:['a']})], /dependency cycle/],
  ]) {
    const {path, cleanup}=fixture({meta:{open_easy_cap:3},items});
    try { const result=run(path); assert.equal(result.code,1); assert.match(result.out,pattern); }
    finally { cleanup(); }
  }
  const {path,cleanup}=fixture({meta:{open_easy_cap:3},items:[item({id:'a',depends_on:['b']}),item({id:'b',status:'shipped'})]});
  try { const result=run(path); assert.equal(result.code,0,result.out); } finally { cleanup(); }
});

test("scanners workflow uses hash-pinned pip requirements and a committed OSV lockfile", async () => {
  const { readFileSync } = await import("node:fs");
  const yml = readFileSync(".github/workflows/scanners.yml", "utf8");
  const executable = yml
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");

  assert.doesNotMatch(executable, /\bnpm\s+install\b/, "CI scanner must not run unpinned npm install");
  // --no-deps: the semgrep closure overrides two upstream pins with patched
  // versions (mcp, wcmatch); hashes still gate every artifact.
  assert.match(executable, /pip install --no-deps --require-hashes -r \.github\/scanners\/semgrep-requirements\.txt/);
  assert.match(executable, /pip install --require-hashes -r \.github\/scanners\/zizmor-requirements\.txt/);
  assert.match(executable, /--lockfile \.github\/scanners\/package-lock\.json/);

  for (const reqFile of [
    ".github/scanners/semgrep-requirements.txt",
    ".github/scanners/zizmor-requirements.txt",
  ]) {
    const content = readFileSync(reqFile, "utf8");
    const packages = content
      .split("\n")
      .filter((line) => line.trim() && !line.trim().startsWith("#") && !line.startsWith(" "));
    assert.ok(packages.length >= 1, `${reqFile} must pin at least one package`);
    for (const pkg of packages) {
      assert.match(pkg, /==\S+\s+\\$/, `${reqFile}: ${pkg} must be exact-pinned with hash continuation`);
    }
    assert.match(content, /--hash=sha256:[0-9a-f]{64}/, `${reqFile} must contain sha256 hashes`);
  }
});

test("OSV scanner lockfile stays aligned with package.json optionalDependencies", async () => {
  const { readFileSync } = await import("node:fs");
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync(".github/scanners/package-lock.json", "utf8"));
  assert.deepEqual(lock.packages?.[""]?.optionalDependencies ?? {}, pkg.optionalDependencies ?? {});
  for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
    assert.ok(lock.packages?.[`node_modules/${name}`]?.version, `missing resolved version for ${name}`);
  }
});

test("CodeQL config documents reviewed C# P/Invoke exclusions", async () => {
  const { readFileSync } = await import("node:fs");
  const workflow = readFileSync(".github/workflows/codeql.yml", "utf8");
  const config = readFileSync(".github/codeql/codeql-config.yml", "utf8");
  assert.match(workflow, /config-file: \.\/\.github\/codeql\/codeql-config\.yml/);
  assert.match(config, /cs\/unmanaged-code/);
  assert.match(config, /cs\/calls-to-unmanaged-code/);
});
