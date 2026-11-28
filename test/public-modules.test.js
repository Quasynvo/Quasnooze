/**
 * Every module a served page loads must be fetchable from that page's origin.
 *
 * This exists because a contributor's patch did this:
 *
 *     public/cosmic.js:  import { voiceEventBus } from '../src/voice/event-bus.js';
 *
 * `serveStatic` confines reads to `config.publicDir`, so that URL is a 404. The
 * file passed `node --check`, the suite passed (nothing in it loaded the page),
 * and `desktop-http.test.js` passed too — it only asserts that `/cosmic.js`
 * *itself* returns 200. In a browser, a single unresolvable specifier fails the
 * whole module graph, so `<script type="module" src="/cosmic.js">` never
 * evaluates: no send button, no approvals, no state, on every page that loads it.
 *
 * So the assertion here is the one a browser makes: resolve the graph, and ask
 * the real server for every module in it. Two properties, because both are ways
 * this breaks silently:
 *
 *   1. A specifier must not escape `public/`. Importing from `src/` is the
 *      boundary between the served renderer and the gateway, not just a bad path.
 *   2. A module must be served with a JavaScript content type. Browsers enforce
 *      MIME on modules; `application/octet-stream` is a script that does not run.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, resolve, sep } from "node:path";

const data = mkdtempSync(join(tmpdir(), "pinch-public-modules-"));
process.env.PINCH_DATA = data;
process.env.PINCH_WORKSPACE = data;
process.env.LLM_PROVIDER = "mock";
process.env.PINCH_KEY = "public-modules-key";
const { createQuasnoozeServer } = await import("../src/server.js");
const { ensureData } = await import("../src/store.js");
ensureData();
const server = createQuasnoozeServer();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const headers = { "x-quasnooze-key": "public-modules-key" };
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(data, { recursive: true, force: true });
});

const ROOT = resolve(import.meta.dirname, "..");
const PUBLIC = join(ROOT, "public");
const PAGES = ["index.html", "cosmic.html", "desktop.html", "visualizer.html", "voice.html"];

/**
 * Module specifiers in a script body, with the line they appear on.
 *
 * Hand-scanned rather than regexed, because a regex cannot tell code from a
 * string: `const note = "import('./x.js')"` is not a module graph edge, and a
 * doc comment that mentions a path is not either. This walks comments and string
 * literals as opaque runs and only reads `import`/`export` where JavaScript
 * would. A computed specifier (`import('./' + name)`) is reported as `null`
 * rather than guessed at — an edge that cannot be resolved is worth surfacing,
 * not inventing.
 */
export function specifiers(source) {
  const end = source.length;
  const found = [];
  const lineAt = (index) => {
    let line = 1;
    for (let i = 0; i < index; i++) if (source[i] === "\n") line++;
    return line;
  };

  /** Skip whitespace and comments. */
  const trivia = (index) => {
    let i = index;
    for (;;) {
      while (i < end && /\s/.test(source[i])) i++;
      if (source[i] === "/" && source[i + 1] === "/") {
        while (i < end && source[i] !== "\n") i++;
        continue;
      }
      if (source[i] === "/" && source[i + 1] === "*") {
        const close = source.indexOf("*/", i + 2);
        i = close === -1 ? end : close + 2;
        continue;
      }
      return i;
    }
  };

  /** Read a quoted literal at `index`: `{ value, next }`, or null if computed. */
  const readLiteral = (index) => {
    const quote = source[index];
    if (quote !== '"' && quote !== "'" && quote !== "`") return null;
    let i = index + 1, value = "";
    while (i < end) {
      const c = source[i];
      if (c === "\\") { value += source[i + 1] ?? ""; i += 2; continue; }
      if (c === quote) return { value, next: i + 1 };
      if (c === "\n") return null;
      if (quote === "`" && c === "$" && source[i + 1] === "{") return null;
      value += c;
      i++;
    }
    return null;
  };

  const isWord = (index, text) =>
    source.startsWith(text, index) &&
    !/[\w$]/.test(source[index - 1] ?? "") &&
    !/[\w$]/.test(source[index + text.length] ?? "");

  let i = 0;
  while (i < end) {
    const c = source[i];
    if (c === "/" && (source[i + 1] === "/" || source[i + 1] === "*")) { i = trivia(i); continue; }
    if (c === '"' || c === "'" || c === "`") {
      const literal = readLiteral(i);
      i = literal ? literal.next : i + 1;
      continue;
    }
    if (isWord(i, "import")) {
      // `import.meta` is a property of the module record, not a graph edge.
      if (source.slice(i + 6, i + 10) === ".met") { i += 6; continue; }
      const after = trivia(i + 6);
      if (source[after] === "(") {
        const argument = readLiteral(trivia(after + 1));
        found.push({ spec: argument ? argument.value : null, line: lineAt(i) });
        i = after + 1;
        continue;
      }
      const literal = readLiteral(after);
      if (literal) { found.push({ spec: literal.value, line: lineAt(i) }); i = after + 1; continue; }
      // `import x from './y.js'` — the specifier follows the `from` clause.
      const from = source.indexOf("from", after);
      const specifier = from === -1 ? null : readLiteral(trivia(from + 4));
      if (specifier) found.push({ spec: specifier.value, line: lineAt(i) });
      i = from === -1 ? after : from + 4;
      continue;
    }
    if (isWord(i, "export")) {
      const after = trivia(i + 6);
      const semicolon = source.indexOf(";", after);
      const clause = source.slice(after, semicolon === -1 ? end : semicolon);
      const from = clause.match(/\bfrom\b/);
      if (from) {
        const specifier = readLiteral(trivia(after + from.index + 4));
        if (specifier) found.push({ spec: specifier.value, line: lineAt(i) });
      }
      i = after;
      continue;
    }
    i++;
  }
  return found;
}

/**
 * Where the server would find a specifier written by `fromUrl`.
 *
 * `{ url }` on success, `{ problem }` when a browser could not load it. The
 * climbing check is the one that matters: `normalize()` silently absorbs a `..`
 * above the root, so `../src/voice/event-bus.js` from `/cosmic.js` would look
 * like the perfectly ordinary `/src/voice/event-bus.js` and then fail as a
 * confusing "does not exist". Counting the segments is what makes the message
 * name the actual mistake — reaching into the gateway from the served renderer.
 */
export function resolveSpecifier(spec, fromUrl) {
  if (spec.startsWith("/")) return { url: normalize(spec) };
  if (spec.startsWith("./") || spec.startsWith("../")) {
    const segments = dirname(fromUrl).split("/").filter(Boolean);
    for (const part of spec.split("/")) {
      if (part === "" || part === ".") continue;
      if (part === "..") {
        if (!segments.length) return { problem: `"${spec}" climbs above public/` };
        segments.pop();
        continue;
      }
      segments.push(part);
    }
    return { url: "/" + segments.join("/") };
  }
  // Bare specifier: the pages load no import map, so a browser cannot resolve it.
  return { problem: `uses the bare specifier "${spec}", and the pages load no import map` };
}

/** Walk a page's module graph. Returns every URL reached and every problem found. */
export function crawl({ root, pages }) {
  const seen = new Set();
  const problems = [];
  const visit = (url, from) => {
    if (seen.has(url)) return;
    seen.add(url);
    const file = join(root, url);
    // The same containment rule as serveStatic, stated here so the crawl reports
    // the escape rather than reporting a confusing 404 for a sibling directory.
    if (!file.startsWith(root + sep)) {
      problems.push(`${from} imports ${url}, which is outside public/ — the static server will not serve it`);
      return;
    }
    if (!existsSync(file)) {
      problems.push(`${from} imports ${url}, which does not exist`);
      return;
    }
    if (!url.endsWith(".js")) return;
    for (const { spec, line } of specifiers(readFileSync(file, "utf8"))) {
      if (spec === null) {
        problems.push(`${url}:${line} computes its specifier, so the graph cannot be resolved statically`);
        continue;
      }
      const resolved = resolveSpecifier(spec, url);
      if (resolved.problem) {
        problems.push(`${url}:${line} ${resolved.problem}`);
        continue;
      }
      visit(resolved.url, `${url}:${line}`);
    }
  };
  for (const page of pages) {
    const html = readFileSync(join(root, page), "utf8");
    for (const match of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      const resolved = resolveSpecifier(match[1], "/" + page);
      if (resolved.problem) problems.push(`${page} (script src) ${resolved.problem}`);
      else visit(resolved.url, page);
    }
    // An inline module can import too — that is how the panel loads every audio
    // module, so a broken specifier there is just as fatal as a static one.
    for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']module["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      for (const { spec, line } of specifiers(match[1])) {
        if (spec === null) {
          problems.push(`${page} (inline module):${line} computes its specifier, so the graph cannot be resolved statically`);
          continue;
        }
        const resolved = resolveSpecifier(spec, "/" + page);
        if (resolved.problem) problems.push(`${page} (inline module):${line} ${resolved.problem}`);
        else visit(resolved.url, `${page} (inline module):${line}`);
      }
    }
  }
  return { urls: [...seen].sort(), problems };
}

test("every module the served pages load resolves through the static server", async () => {
  const { urls, problems } = crawl({ root: PUBLIC, pages: PAGES });
  assert.deepEqual(problems, [], "the module graph has specifiers a browser cannot resolve");
  // A crawl that walked nothing would pass vacuously; this pins that it walked.
  assert.ok(urls.includes("/cosmic.js"), "the crawl did not reach the conversation UI");
  assert.ok(urls.includes("/audio-input.js"), "the crawl did not follow the panel's dynamic imports");
  for (const url of urls) {
    const response = await fetch(base + url, { headers });
    assert.equal(response.status, 200, `${url} is loaded by a page but the server answers ${response.status}`);
    await response.arrayBuffer();
    if (url.endsWith(".js")) {
      const type = response.headers.get("content-type") || "";
      assert.match(type, /text\/javascript/, `${url} is served as "${type}"; browsers refuse to run a module with that type`);
    }
  }
});

test("a specifier that escapes public/ is reported, not silently followed", () => {
  // The exact shape of the patch this test was written for.
  const root = mkdtempSync(join(tmpdir(), "pinch-public-escape-"));
  try {
    mkdirSync(join(root, "public"), { recursive: true });
    mkdirSync(join(root, "src", "voice"), { recursive: true });
    writeFileSync(join(root, "public", "cosmic.js"), 'import { voiceEventBus } from "../src/voice/event-bus.js";\n');
    writeFileSync(join(root, "public", "index.html"), '<script type="module" src="/cosmic.js"></script>\n');
    writeFileSync(join(root, "src", "voice", "event-bus.js"), "export const voiceEventBus = {};\n");
    const { problems } = crawl({ root: join(root, "public"), pages: ["index.html"] });
    assert.equal(problems.length, 1, `expected one problem, got: ${problems.join("; ")}`);
    assert.match(problems[0], /climbs above public\//);
    assert.match(problems[0], /cosmic\.js:1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the static server itself refuses the gateway, so the crawl's rule matches reality", async () => {
  // Belt and braces: the crawl models serveStatic. If the server ever started
  // serving ../src, this is the test that would notice the model was wrong.
  for (const path of ["/src/voice/event-bus.js", "/src/server.js", "/../src/voice.js"]) {
    const response = await fetch(base + path, { headers, redirect: "manual" });
    const body = await response.text();
    assert.ok(response.status === 404 || response.status === 403, `${path} answered ${response.status}`);
    assert.doesNotMatch(body, /import |export /, `${path} answered with source code`);
  }
});

test("a specifier inside a comment or a string is not treated as an import", () => {
  // The panel's headers and docs talk about paths; that must not become an
  // assertion about a file that was never loaded.
  const source = [
    "/* import { x } from '../src/not-real.js'; */",
    "const note = \"import('./also-not-real.js')\";",
    "// import './commented.js';",
    "import { real } from './real.js';",
    "export { y } from './reexported.js';",
    "const here = import.meta.url;",
    "await import('./dynamic.js');",
  ].join("\n");
  assert.deepEqual(
    specifiers(source).map((entry) => entry.spec),
    ["./real.js", "./reexported.js", "./dynamic.js"],
  );
});
