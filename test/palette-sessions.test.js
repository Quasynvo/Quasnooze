/**
 * Command palette saved conversations, authenticated history search, and
 * scripted-demo isolation (issue #424).
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Script, createContext } from "node:vm";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function waitFor(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try {
      if ((await fetch(url)).status < 500) return;
    } catch {
      /* server starting */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} never came up`);
}

function createFakeDom({
  pathname = "/desktop.html",
  search = "",
  preview = false,
  keyInStorage = "",
} = {}) {
  const byId = new Map();
  const docListeners = new Map();
  let activeElement = null;

  function makeNode(tag) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const children = [];
    let idVal = "";
    let textVal = "";

    const node = {
      tagName: tag.toUpperCase(),
      type: "",
      value: "",
      placeholder: "",
      href: "",
      open: false,
      style: {},
      children,
      classList: {
        add: (...names) => names.forEach((n) => classes.add(n)),
        remove: (...names) => names.forEach((n) => classes.delete(n)),
        toggle: (n, force) => {
          if (force === undefined) {
            if (classes.has(n)) classes.delete(n);
            else classes.add(n);
          } else if (force) classes.add(n);
          else classes.delete(n);
        },
        contains: (n) => classes.has(n),
      },
      get className() { return [...classes].join(" "); },
      set className(v) {
        classes.clear();
        String(v || "").split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
      },
      get id() { return idVal; },
      set id(v) {
        idVal = String(v || "");
        if (idVal) byId.set(idVal, node);
      },
      get textContent() {
        if (children.length) return children.map((c) => c.textContent).join("");
        return textVal;
      },
      set textContent(v) {
        textVal = String(v ?? "");
      },
      get firstChild() { return children[0] || null; },
      setAttribute: (k, v) => {
        attrs.set(k, String(v));
        if (k === "id") node.id = v;
      },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      appendChild: (child) => {
        child.parentNode = node;
        children.push(child);
        return child;
      },
      append: (...nodes) => {
        for (const n of nodes) node.appendChild(n);
      },
      insertBefore: (child) => node.appendChild(child),
      removeChild: (child) => {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent: (ev) => {
        const evt = {
          target: node,
          preventDefault() {},
          stopPropagation() {},
          ...ev,
        };
        for (const fn of listeners.get(evt.type) || []) fn(evt);
      },
      focus: () => { activeElement = node; },
      scrollIntoView: () => {},
      showModal: () => { node.open = true; },
      close: () => {
        node.open = false;
        node.dispatchEvent({ type: "close" });
      },
      click: () => node.dispatchEvent({ type: "click" }),
      querySelector: (sel) => {
        if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
        if (sel.startsWith(".")) {
          const cls = sel.slice(1);
          const stack = [...children];
          while (stack.length) {
            const cur = stack.shift();
            if (cur.classList.contains(cls)) return cur;
            stack.push(...cur.children);
          }
        }
        return null;
      },
      querySelectorAll: (sel) => {
        const found = [];
        const stack = [...children];
        while (stack.length) {
          const cur = stack.shift();
          if (sel === '[role="option"]' && cur.getAttribute("role") === "option") found.push(cur);
          stack.push(...cur.children);
        }
        return found;
      },
    };
    return node;
  }

  const docEl = makeNode("html");
  if (preview) docEl.setAttribute("data-preview", "true");
  const body = makeNode("body");
  const triggerBtn = makeNode("button");
  triggerBtn.id = "triggerBtn";
  body.appendChild(triggerBtn);
  activeElement = triggerBtn;

  const storage = new Map();
  if (keyInStorage) storage.set("pinch.key", keyInStorage);

  const win = {
    location: { pathname, search, href: pathname + search },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    setTimeout,
  };

  const doc = {
    readyState: "complete",
    hidden: false,
    documentElement: docEl,
    body,
    get activeElement() { return activeElement; },
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => {
      if (sel === "main" || sel === "footer") return null;
      if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
      return null;
    },
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    contains: (el) => Boolean(el),
    dispatchKeydown: (key, extra = {}) => {
      const evt = { key, ctrlKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of docListeners.get("keydown") || []) fn(evt);
    },
  };

  return { win, doc, byId, triggerBtn };
}

function loadAppShell(dom, fetchImpl, extraGlobals = {}) {
  const src = readFileSync(join(root, "public", "app-shell.js"), "utf8");
  const sandbox = {
    window: dom.win,
    document: dom.doc,
    URLSearchParams,
    AbortController,
    Event: function Event(type) { this.type = type; },
    fetch: fetchImpl,
    crypto: globalThis.crypto,
    TextDecoder,
    Response,
    Headers,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  };
  sandbox.globalThis = sandbox;
  createContext(sandbox);
  new Script(src, { filename: "public/app-shell.js" }).runInContext(sandbox);
  return sandbox;
}

test("API: /api/sessions enforces auth, redacts secrets, skips tool traces, and handles special chars & missing sessions", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "qz-palette-api-"));
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise((r) => probe.close(r));

  const sessionsDir = join(dataDir, "sessions");
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(join(sessionsDir, "ops-notes.json"), JSON.stringify({
    id: "ops-notes",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    messages: [
      { role: "user", content: "Check <script>alert(1)</script> deploy & status with Bearer topsecret-tok123", at: "2026-01-02T00:00:00.000Z" },
      { role: "tool", content: "TOOL_TRACE_SECRET sk-proj-hidden999999", at: "2026-01-02T00:00:01.000Z" },
      { role: "assistant", content: "Deployment verified using sk-1234567890abcdef and api_key=supersecret42", trace: [{ tool: "bash", output: "secret-trace-only" }], at: "2026-01-02T00:00:02.000Z" },
    ],
  }));

  const proc = spawn(process.execPath, [join(root, "src/index.js")], {
    cwd: root,
    env: {
      ...process.env,
      PINCH_DATA: dataDir,
      PINCH_PORT: String(port),
      PINCH_HOST: "127.0.0.1",
      PINCH_WORKSPACE: dataDir,
      PINCH_KEY: "palette-owner-key",
      LLM_PROVIDER: "mock",
      PINCH_GUARD: "off",
    },
    stdio: "ignore",
  });

  try {
    await waitFor(`http://127.0.0.1:${port}/api/health`);
    const base = `http://127.0.0.1:${port}`;
    const auth = { "x-quasnooze-key": "palette-owner-key" };

    // Unauthenticated callers cannot list or search saved conversations.
    assert.equal((await fetch(`${base}/api/sessions`)).status, 401);
    assert.equal((await fetch(`${base}/api/sessions?q=deploy`)).status, 401);

    // Authenticated list returns redacted preview without secrets or tool traces.
    const listRes = await fetch(`${base}/api/sessions`, { headers: auth });
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "ops-notes");
    assert.doesNotMatch(list[0].preview, /topsecret-tok123/);
    assert.match(list[0].preview, /\[REDACTED\]/);
    assert.match(list[0].preview, /<script>alert\(1\)<\/script>/);

    // Authenticated history search (?q=) redacts secrets, ignores tool role & trace field.
    const searchRes = await fetch(`${base}/api/sessions?q=Deployment`, { headers: auth });
    assert.equal(searchRes.status, 200);
    const hits = await searchRes.json();
    assert.equal(hits.length, 1);
    assert.equal(hits[0].sessionId, "ops-notes");
    assert.doesNotMatch(hits[0].snippet, /sk-1234567890abcdef|supersecret42|secret-trace-only/);
    assert.match(hits[0].snippet, /\[REDACTED\]/);

    // Tool-only content is never matched.
    const toolRes = await fetch(`${base}/api/sessions?q=TOOL_TRACE_SECRET`, { headers: auth });
    assert.deepEqual(await toolRes.json(), []);

    // Empty / non-matching queries return empty arrays.
    assert.deepEqual(await (await fetch(`${base}/api/sessions?q=%20%20`, { headers: auth })).json(), []);
    assert.deepEqual(await (await fetch(`${base}/api/sessions?q=zz-not-found-zz`, { headers: auth })).json(), []);

    // Missing session returns empty messages cleanly; malformed encoding returns 400.
    const missing = await (await fetch(`${base}/api/session/missing-session-id`, { headers: auth })).json();
    assert.equal(missing.id, "missing-session-id");
    assert.deepEqual(missing.messages, []);
    assert.equal((await fetch(`${base}/api/session/%ZZ`, { headers: auth })).status, 400);
  } finally {
    proc.kill("SIGKILL");
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Palette: finds and opens saved conversations with keyboard, auth headers, and safe text rendering", async () => {
  const dom = createFakeDom({ pathname: "/desktop.html", keyInStorage: "secret-panel-key" });
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, headers: init.headers || {} });
    if (url === "/api/sessions") {
      return new Response(JSON.stringify([
        { id: "conv & 1", preview: "<img onerror=alert(1)> Budget plan", updatedAt: "2026-01-02T00:00:00Z" },
      ]), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("/api/sessions?q=")) {
      const q = new URL("http://localhost" + url).searchParams.get("q") || "";
      const hits = q.toLowerCase().includes("budget")
        ? [{ sessionId: "conv & 1", role: "assistant", snippet: "Q4 budget <script>x</script> ready", ts: "2026-01-02T00:00:00Z" }]
        : [];
      return new Response(JSON.stringify(hits), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("[]", { status: 404 });
  };

  loadAppShell(dom, mockFetch);

  dom.doc.dispatchKeydown("k", { ctrlKey: true });
  const dlg = dom.byId.get("qzPalette");
  assert.equal(dlg.open, true);
  await new Promise((r) => setTimeout(r, 20));

  // Auth header was sent to /api/sessions.
  assert.equal(calls[0].url, "/api/sessions");
  assert.equal(calls[0].headers["x-quasnooze-key"], "secret-panel-key");

  const input = dom.byId.get("qzPaletteInput");
  const list = dom.byId.get("qzPaletteList");
  const status = dom.byId.get("qzPaletteStatus");

  // Empty results announce 0 matching results.
  input.value = "zz-none-zz";
  input.dispatchEvent({ type: "input" });
  await new Promise((r) => setTimeout(r, 120));
  assert.match(status.textContent, /0 matching results/);

  // Filter for special-character saved conversation and open with Enter.
  input.value = "Budget";
  input.dispatchEvent({ type: "input" });
  await new Promise((r) => setTimeout(r, 130));
  const options = list.querySelectorAll('[role="option"]');
  assert.equal(options.length, 1);
  assert.match(options[0].textContent, /Q4 budget <script>x<\/script> ready/);
  assert.match(options[0].textContent, /Conversation · conv & 1/);

  dlg.dispatchEvent({ type: "keydown", key: "Enter" });
  assert.equal(dlg.open, false);
  assert.equal(dom.win.location.href, "/index.html?session=conv%20%26%201");
  assert.equal(dom.doc.activeElement, dom.triggerBtn);
});

test("Palette: scripted public demo and offline/unauthorized responses never leak or fail", async () => {
  // 1. Scripted public demo (data-preview="true") makes zero session API calls.
  const demoDom = createFakeDom({ pathname: "/cosmic.html", preview: true });
  let demoFetches = 0;
  loadAppShell(demoDom, async () => {
    demoFetches += 1;
    return new Response("[]", { status: 200 });
  });
  demoDom.doc.dispatchKeydown("k", { ctrlKey: true });
  const demoInput = demoDom.byId.get("qzPaletteInput");
  demoInput.value = "Voice";
  demoInput.dispatchEvent({ type: "input" });
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(demoFetches, 0, "scripted public demo must never fetch /api/sessions");
  assert.match(demoDom.byId.get("qzPaletteStatus").textContent, /1 result/);

  // 2. Offline / failed API fetch keeps static pages and actions operable.
  const offlineDom = createFakeDom({ pathname: "/index.html" });
  let openedDirect = null;
  loadAppShell(
    offlineDom,
    async () => { throw new Error("network down"); },
    { QuasnoozeOpenSession: (id) => { openedDirect = id; } },
  );
  offlineDom.doc.dispatchKeydown("k", { ctrlKey: true });
  await new Promise((r) => setTimeout(r, 20));
  const offlineInput = offlineDom.byId.get("qzPaletteInput");
  offlineInput.value = "theme";
  offlineInput.dispatchEvent({ type: "input" });
  await new Promise((r) => setTimeout(r, 120));
  assert.match(offlineDom.byId.get("qzPaletteStatus").textContent, /1 result/);
  assert.equal(openedDirect, null);
  offlineDom.doc.dispatchKeydown("k", { ctrlKey: true });
  offlineDom.byId.get("qzPalette").dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(offlineDom.byId.get("qzPalette").open, false);
});
