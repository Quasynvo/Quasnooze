/* Local theme, navigation, command palette and resumable streams. */
(function () {
  "use strict";

  var THEME_KEY = "quasnooze-theme";
  var MOTION_KEY = "quasnooze-motion";

  var PRIMARY_NAV = [
    { href: "/desktop.html", label: "Home", hint: "Command Deck" },
    { href: "/index.html", label: "Assistant", hint: "Chat & History" },
    { href: "/cosmic.html", label: "Voice", hint: "Voice Conversation" },
    { href: "/voice-setup.html", label: "Calibration", hint: "Mic & Wake Word" },
    { href: "/documents.html", label: "Documents", hint: "Indexed Search" },
    { href: "/organize.html", label: "Organize", hint: "File Organizer" },
    { href: "/workflows.html", label: "Workflows", hint: "Routines & Schedules" }
  ];

  var SECONDARY_NAV = [
    { href: "/index.html?drawer=tasks", label: "Tasks & Reminders", hint: "Drawer · Tasks" },
    { href: "/index.html?drawer=memory", label: "Memory", hint: "Drawer · Saved Facts" },
    { href: "/desktop.html#activity", label: "Activity & Recovery", hint: "Recent Actions" },
    { href: "/beta.html", label: "Beta & Feedback", hint: "Readiness, Demo & Feedback" },
    { href: "/desktop.html?settings=model", label: "Settings", hint: "Local Model" },
    { href: "/onboarding.html", label: "Setup Guide", hint: "First-Run" }
  ];

  var ALL_NAV = PRIMARY_NAV.concat(SECONDARY_NAV);

  function safeGet(key) {
    try { return window.localStorage.getItem(key); } catch { return null; }
  }
  function safeSet(key, val) {
    try { window.localStorage.setItem(key, val); } catch { /* ignore storage errors */ }
  }

  function applyTheme(theme) {
    var mode = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", mode);
    var btn = document.getElementById("qzThemeBtn");
    if (btn) {
      btn.textContent = mode === "light" ? "Dark" : "Light";
      btn.setAttribute("aria-pressed", String(mode === "light"));
      btn.setAttribute("aria-label", mode === "light" ? "Switch to dark theme" : "Switch to light theme");
    }
  }

  function applyMotion(motion) {
    var reduced = motion === "reduced";
    document.documentElement.setAttribute("data-motion", reduced ? "reduced" : "auto");
    var btn = document.getElementById("qzMotionBtn");
    if (btn) {
      btn.textContent = reduced ? "Motion: Off" : "Motion: On";
      btn.setAttribute("aria-pressed", String(reduced));
      btn.setAttribute("aria-label", reduced ? "Enable interface motion" : "Reduce interface motion");
    }
  }

  // Apply persisted preferences immediately to prevent flash.
  applyTheme(safeGet(THEME_KEY) || "dark");
  applyMotion(safeGet(MOTION_KEY) || "auto");

  // Pause background decorative animations whenever tab is hidden.
  document.addEventListener("visibilitychange", function () {
    document.documentElement.setAttribute("data-page-hidden", document.hidden ? "true" : "false");
  });

  function currentPath() {
    var p = window.location.pathname || "/";
    if (p === "/") return "/desktop.html";
    return p;
  }

  function toggleTheme() {
    var cur = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
    var next = cur === "light" ? "dark" : "light";
    safeSet(THEME_KEY, next);
    applyTheme(next);
  }

  function toggleMotion() {
    var cur = document.documentElement.getAttribute("data-motion") === "reduced" ? "reduced" : "auto";
    var next = cur === "reduced" ? "auto" : "reduced";
    safeSet(MOTION_KEY, next);
    applyMotion(next);
  }

  function findMainTarget() {
    var target =
      document.querySelector("main") ||
      document.querySelector('[role="main"]') ||
      document.querySelector("#app") ||
      document.querySelector(".shell");
    if (!target) return null;
    if (!target.id) target.id = "qz-main";
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    return target;
  }

  function ensureSkipLink() {
    if (document.querySelector(".qz-skip-link")) return;
    var main = findMainTarget();
    if (!main) return;
    var skip = document.createElement("a");
    skip.className = "qz-skip-link";
    skip.href = "#" + main.id;
    skip.textContent = "Skip to main content";
    skip.addEventListener("click", function () {
      window.setTimeout(function () { main.focus(); }, 0);
    });
    document.body.insertBefore(skip, document.body.firstChild);
  }

  function safeSessionGet(key) {
    try { return window.sessionStorage ? window.sessionStorage.getItem(key) : null; } catch { return null; }
  }

  function isPreviewOrDemo() {
    if (document.documentElement.getAttribute("data-preview") === "true") return true;
    try {
      var params = new URLSearchParams(window.location.search || "");
      if (params.get("demo") === "1") return true;
    } catch { /* ignore */ }
    return false;
  }

  function getPanelAuthKey() {
    try {
      var q = new URLSearchParams(window.location.search || "").get("key");
      if (q) return q;
    } catch { /* ignore */ }
    return safeSessionGet("pinch.desktop.key") || safeGet("pinch.key") || "";
  }

  function buildAuthHeaders() {
    var key = getPanelAuthKey();
    return key ? { "x-quasnooze-key": key } : {};
  }

  function stripUntrustedText(value, maxLen) {
    var clean = String(value == null ? "" : value)
      .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (maxLen && clean.length > maxLen) {
      return clean.slice(0, maxLen - 1) + "…";
    }
    return clean;
  }

  function openSavedSession(sessionId) {
    if (typeof globalThis.QuasnoozeOpenSession === "function") {
      globalThis.QuasnoozeOpenSession(sessionId);
      return;
    }
    window.location.href = "/index.html?session=" + encodeURIComponent(sessionId);
  }

  var paletteLastFocus = null;
  var paletteActiveIndex = 0;
  var paletteShown = [];
  var paletteSavedSessions = [];
  var paletteSearchHits = [];
  var paletteActiveQuery = "";
  var paletteFetchController = null;
  var paletteSearchController = null;
  var paletteSearchTimer = null;

  function updatePaletteHighlight(listEl) {
    var items = listEl.querySelectorAll('[role="option"]');
    for (var i = 0; i < items.length; i++) {
      var active = i === paletteActiveIndex;
      items[i].setAttribute("aria-selected", active ? "true" : "false");
      items[i].classList.toggle("is-active", active);
      if (active && typeof items[i].scrollIntoView === "function") {
        items[i].scrollIntoView({ block: "nearest" });
      }
    }
  }

  function restorePaletteFocus() {
    var target = paletteLastFocus;
    paletteLastFocus = null;
    if (target && typeof target.focus === "function" && document.contains(target)) {
      target.focus();
    }
  }

  function closePalette(dlg) {
    if (dlg && dlg.open) dlg.close();
    restorePaletteFocus();
  }

  function buildPalette() {
    var existing = document.getElementById("qzPalette");
    if (existing) return existing;

    var dlg = document.createElement("dialog");
    dlg.id = "qzPalette";
    dlg.className = "qz-palette";
    dlg.setAttribute("aria-labelledby", "qzPaletteTitle");

    var head = document.createElement("div");
    head.className = "qz-palette-head";
    var title = document.createElement("h2");
    title.id = "qzPaletteTitle";
    title.className = "qz-palette-title";
    title.textContent = "Quick Jump (Ctrl+K)";
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "qz-shell-btn";
    closeBtn.textContent = "Esc";
    closeBtn.setAttribute("aria-label", "Close quick navigation");
    closeBtn.addEventListener("click", function () { closePalette(dlg); });
    head.append(title, closeBtn);

    var input = document.createElement("input");
    input.type = "search";
    input.id = "qzPaletteInput";
    input.className = "qz-palette-input";
    input.placeholder = isPreviewOrDemo()
      ? "Jump to page or toggle theme / motion..."
      : "Jump to page, saved conversation, or theme / motion...";
    input.setAttribute("aria-label", "Filter pages, conversations, and actions");
    input.setAttribute("aria-controls", "qzPaletteList");
    input.setAttribute("autocomplete", "off");

    var status = document.createElement("div");
    status.id = "qzPaletteStatus";
    status.className = "qz-palette-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    var list = document.createElement("ul");
    list.id = "qzPaletteList";
    list.className = "qz-palette-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Matching pages, conversations, and actions");

    var staticActions = ALL_NAV.map(function (it) {
      return {
        label: it.label,
        hint: it.hint,
        searchText: (it.label + " " + it.hint).toLowerCase(),
        run: function () {
          closePalette(dlg);
          window.location.href = it.href;
        }
      };
    }).concat([
      {
        label: "Toggle Light / Dark Theme",
        hint: "Appearance",
        searchText: "toggle light / dark theme appearance",
        run: function () { toggleTheme(); closePalette(dlg); }
      },
      {
        label: "Toggle Reduce Motion",
        hint: "Accessibility",
        searchText: "toggle reduce motion accessibility",
        run: function () { toggleMotion(); closePalette(dlg); }
      }
    ]);

    function buildConversationItems(q) {
      if (isPreviewOrDemo()) return [];
      var items = [];
      var seen = new Set();

      if (q) {
        for (var i = 0; i < paletteSearchHits.length; i++) {
          var hit = paletteSearchHits[i];
          if (!hit || typeof hit.sessionId !== "string" || !hit.sessionId || seen.has(hit.sessionId)) continue;
          seen.add(hit.sessionId);
          var snippet = stripUntrustedText(hit.snippet, 90);
          var safeId = stripUntrustedText(hit.sessionId, 48);
          items.push({
            label: snippet || safeId,
            hint: "Conversation · " + safeId,
            searchText: (snippet + " " + safeId).toLowerCase(),
            run: (function (sid) {
              return function () {
                closePalette(dlg);
                openSavedSession(sid);
              };
            })(hit.sessionId)
          });
        }
      }

      for (var j = 0; j < paletteSavedSessions.length; j++) {
        var s = paletteSavedSessions[j];
        if (!s || typeof s.id !== "string" || !s.id || seen.has(s.id)) continue;
        var preview = stripUntrustedText(s.preview, 80);
        var sidLabel = stripUntrustedText(s.id, 48);
        var haystack = (preview + " " + sidLabel).toLowerCase();
        if (q && haystack.indexOf(q) < 0) continue;
        seen.add(s.id);
        items.push({
          label: preview && preview !== "—" ? preview : sidLabel,
          hint: "Conversation · " + sidLabel,
          searchText: haystack,
          run: (function (sid) {
            return function () {
              closePalette(dlg);
              openSavedSession(sid);
            };
          })(s.id)
        });
        if (!q && items.length >= 8) break;
      }

      return items;
    }

    function render(filterText, preserveIndex) {
      var q = String(filterText || "").trim().toLowerCase();
      paletteActiveQuery = q;
      while (list.firstChild) list.removeChild(list.firstChild);
      var matchedStatic = staticActions.filter(function (a) {
        return !q || a.searchText.indexOf(q) >= 0;
      });
      var matchedSessions = buildConversationItems(q);
      paletteShown = matchedStatic.concat(matchedSessions);

      if (!preserveIndex || paletteActiveIndex >= paletteShown.length) {
        paletteActiveIndex = 0;
      }

      if (!paletteShown.length) {
        status.textContent = "0 matching results.";
        var empty = document.createElement("li");
        empty.className = "qz-palette-empty";
        empty.textContent = isPreviewOrDemo()
          ? "No matching pages or actions."
          : "No matching pages, conversations, or actions.";
        list.appendChild(empty);
        return;
      }

      status.textContent = paletteShown.length + (paletteShown.length === 1 ? " result." : " results. Use Arrow keys and Enter.");
      paletteShown.forEach(function (a, idx) {
        var li = document.createElement("li");
        li.setAttribute("role", "none");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "qz-palette-item";
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", idx === paletteActiveIndex ? "true" : "false");
        if (idx === paletteActiveIndex) btn.classList.add("is-active");
        var lbl = document.createElement("span");
        lbl.textContent = a.label;
        var hnt = document.createElement("span");
        hnt.className = "qz-palette-hint";
        hnt.textContent = a.hint;
        btn.append(lbl, hnt);
        btn.addEventListener("mouseenter", function () {
          paletteActiveIndex = idx;
          updatePaletteHighlight(list);
        });
        btn.addEventListener("click", a.run);
        li.appendChild(btn);
        list.appendChild(li);
      });
    }

    function scheduleHistorySearch(rawQuery) {
      if (paletteSearchTimer) {
        clearTimeout(paletteSearchTimer);
        paletteSearchTimer = null;
      }
      if (paletteSearchController) {
        paletteSearchController.abort();
        paletteSearchController = null;
      }
      var q = String(rawQuery || "").trim();
      if (!q || isPreviewOrDemo() || typeof globalThis.fetch !== "function") {
        paletteSearchHits = [];
        return;
      }
      var expected = q.toLowerCase();
      paletteSearchTimer = setTimeout(function () {
        paletteSearchTimer = null;
        if (paletteActiveQuery !== expected) return;
        var ctrl = typeof AbortController === "function" ? new AbortController() : null;
        paletteSearchController = ctrl;
        globalThis.fetch("/api/sessions?q=" + encodeURIComponent(q) + "&limit=8", {
          headers: buildAuthHeaders(),
          signal: ctrl ? ctrl.signal : undefined
        })
          .then(function (res) { return res && res.ok ? res.json() : []; })
          .then(function (hits) {
            if (paletteActiveQuery !== expected || !dlg.open) return;
            paletteSearchHits = Array.isArray(hits) ? hits : [];
            render(input.value, true);
          })
          .catch(function () { /* ignore aborted or offline errors */ });
      }, 90);
    }

    input.addEventListener("input", function () {
      paletteSearchHits = [];
      render(input.value, false);
      scheduleHistorySearch(input.value);
    });

    dlg._qzRefreshSessions = function () {
      if (paletteFetchController) {
        paletteFetchController.abort();
        paletteFetchController = null;
      }
      paletteSavedSessions = [];
      paletteSearchHits = [];
      if (isPreviewOrDemo() || typeof globalThis.fetch !== "function") return;
      var ctrl = typeof AbortController === "function" ? new AbortController() : null;
      paletteFetchController = ctrl;
      globalThis.fetch("/api/sessions", {
        headers: buildAuthHeaders(),
        signal: ctrl ? ctrl.signal : undefined
      })
        .then(function (res) { return res && res.ok ? res.json() : []; })
        .then(function (rows) {
          if (!dlg.open) return;
          paletteSavedSessions = Array.isArray(rows) ? rows : [];
          render(input.value, true);
        })
        .catch(function () { /* ignore aborted or offline errors */ });
    };

    dlg.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") {
        if (!paletteShown.length) return;
        e.preventDefault();
        paletteActiveIndex = (paletteActiveIndex + 1) % paletteShown.length;
        updatePaletteHighlight(list);
      } else if (e.key === "ArrowUp") {
        if (!paletteShown.length) return;
        e.preventDefault();
        paletteActiveIndex = (paletteActiveIndex - 1 + paletteShown.length) % paletteShown.length;
        updatePaletteHighlight(list);
      } else if (e.key === "Enter" && document.activeElement === input) {
        if (!paletteShown.length) return;
        e.preventDefault();
        paletteShown[paletteActiveIndex].run();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePalette(dlg);
      }
    });

    dlg.addEventListener("close", function () {
      if (paletteSearchTimer) {
        clearTimeout(paletteSearchTimer);
        paletteSearchTimer = null;
      }
      if (paletteFetchController) {
        paletteFetchController.abort();
        paletteFetchController = null;
      }
      if (paletteSearchController) {
        paletteSearchController.abort();
        paletteSearchController = null;
      }
      restorePaletteFocus();
    });

    dlg.addEventListener("click", function (e) {
      if (e.target === dlg) closePalette(dlg);
    });

    render("", false);
    dlg.append(head, input, status, list);
    document.body.appendChild(dlg);
    return dlg;
  }

  function openPalette() {
    var existing = document.getElementById("qzPalette");
    if (existing && existing.open) {
      var existingInput = existing.querySelector(".qz-palette-input");
      if (existingInput) existingInput.focus();
      return;
    }
    paletteLastFocus = document.activeElement;
    var dlg = buildPalette();
    if (typeof dlg.showModal === "function" && !dlg.open) {
      dlg.showModal();
      var inp = dlg.querySelector(".qz-palette-input");
      if (inp) {
        inp.value = "";
        inp.dispatchEvent(new Event("input"));
        inp.focus();
      }
      if (typeof dlg._qzRefreshSessions === "function") {
        dlg._qzRefreshSessions();
      }
    }
  }

  function createToolButton(id, text, onClick, className) {
    var btn = document.createElement("button");
    btn.type = "button";
    if (id) btn.id = id;
    btn.className = className || "qz-shell-btn";
    btn.textContent = text;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function mountDeckMenu() {
    const deckMenu = document.getElementById("deckMenu");
    if (!deckMenu) return;
    function setDeckMenu(open) {
      deckMenu.setAttribute('aria-expanded', String(open));
    }
    deckMenu.addEventListener('click', () => setDeckMenu(deckMenu.getAttribute('aria-expanded') !== 'true'));
    document.addEventListener('click', event => {
      if (!deckMenu.contains(event.target)) setDeckMenu(false);
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && deckMenu.getAttribute('aria-expanded') === 'true' && !document.querySelector('dialog[open]')) {
        setDeckMenu(false);
        deckMenu.focus();
      }
    });
    window.matchMedia?.('(max-width:850px)').addEventListener('change', () => setDeckMenu(false));
  }

  function mountShellBar() {
    var path = currentPath();
    var pageSlug = (path.split("/").pop() || "desktop").replace(/\.html$/i, "");
    document.documentElement.setAttribute("data-qz-page", pageSlug);

    // Do not inject shell chrome inside the standalone visualizer canvas embed.
    if (path === "/visualizer.html") return;

    // Preserve Command Deck's dedicated sidebar & natural Tab order tested by check-desktop-accessibility.cjs.
    if (path === "/desktop.html") {
      mountDeckMenu();
      ensureSkipLink();
      var footer = document.querySelector("footer");
      if (footer && !document.getElementById("qzDeckTools")) {
        var tools = document.createElement("span");
        tools.id = "qzDeckTools";
        tools.className = "qz-shell-tools";
        var palBtn = createToolButton("qzPaletteBtn", "Ctrl+K", openPalette);
        var thBtn = createToolButton("qzThemeBtn", "Light", toggleTheme);
        var moBtn = createToolButton("qzMotionBtn", "Motion: On", toggleMotion);
        tools.append(palBtn, thBtn, moBtn);
        footer.appendChild(tools);
        applyTheme(safeGet(THEME_KEY) || "dark");
        applyMotion(safeGet(MOTION_KEY) || "auto");
      }
      return;
    }

    if (document.getElementById("qzShellBar")) return;

    var bar = document.createElement("header");
    bar.id = "qzShellBar";
    bar.className = "qz-shell-bar";
    bar.setAttribute("aria-label", "Application bar");

    var menuToggle = createToolButton("qzNavToggle", "Menu", function () {
      more.open = false;
      var open = bar.classList.toggle("is-nav-open");
      menuToggle.setAttribute("aria-expanded", String(open));
    }, "qz-shell-btn qz-nav-toggle");
    menuToggle.setAttribute("aria-expanded", "false");
    menuToggle.setAttribute("aria-controls", "qzShellNav");

    var nav = document.createElement("nav");
    nav.id = "qzShellNav";
    nav.className = "qz-shell-nav";
    nav.setAttribute("aria-label", "Quasnooze pages");

    var search = window.location.search || "";
    PRIMARY_NAV.forEach(function (it) {
      var a = document.createElement("a");
      a.className = "qz-shell-link";
      a.href = it.href;
      a.textContent = it.label;
      var isCurrent = path === it.href && !/drawer=/.test(search);
      if (isCurrent) a.setAttribute("aria-current", "page");
      nav.appendChild(a);
    });

    // Secondary group link menu via accessible <details>
    var more = document.createElement("details");
    more.className = "qz-shell-more";
    var moreSum = document.createElement("summary");
    moreSum.className = "qz-shell-btn";
    moreSum.textContent = "More";
    var moreMenu = document.createElement("div");
    moreMenu.className = "qz-shell-more-menu";
    SECONDARY_NAV.forEach(function (it) {
      var a = document.createElement("a");
      a.className = "qz-shell-link";
      a.href = it.href;
      a.textContent = it.label;
      if (path + search === it.href) a.setAttribute("aria-current", "page");
      moreMenu.appendChild(a);
    });
    more.append(moreSum, moreMenu);
    nav.appendChild(more);

    function dismissNavigation() {
      more.open = false;
      bar.classList.remove("is-nav-open");
      menuToggle.setAttribute("aria-expanded", "false");
    }
    document.addEventListener("click", function (event) {
      if (!bar.contains(event.target) || event.target.closest("a")) dismissNavigation();
      else if (!more.contains(event.target)) more.open = false;
    });
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (more.open) {
        more.open = false;
        moreSum.focus();
      } else if (bar.classList.contains("is-nav-open")) {
        dismissNavigation();
        menuToggle.focus();
      }
    });
    window.matchMedia?.("(max-width: 1020px)").addEventListener("change", dismissNavigation);

    var controls = document.createElement("div");
    controls.className = "qz-shell-tools";
    var pBtn = createToolButton("qzPaletteBtn", "Search (Ctrl+K)", openPalette);
    var tBtn = createToolButton("qzThemeBtn", "Light", toggleTheme);
    var mBtn = createToolButton("qzMotionBtn", "Motion: On", toggleMotion);
    controls.append(pBtn, tBtn, mBtn);

    bar.append(menuToggle, nav, controls);

    document.body.insertBefore(bar, document.body.firstChild);
    document.body.classList.remove("qz-shell-reserve");
    document.body.classList.add("qz-has-shell");
    ensureSkipLink();
    applyTheme(safeGet(THEME_KEY) || "dark");
    applyMotion(safeGet(MOTION_KEY) || "auto");
  }

  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openPalette();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountShellBar);
  } else {
    mountShellBar();
  }

  /* ── resumable SSE stream helper (issue #321) ─────────────────────────── */
  function createIdempotencyKey() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    var bytes = new Uint8Array(16);
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
      globalThis.crypto.getRandomValues(bytes);
    } else {
      throw new Error("Secure randomness unavailable for Idempotency-Key");
    }
    var hex = "";
    for (var i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return "qz-" + hex;
  }

  function parseSseFrame(frame) {
    var lines = String(frame || "").split(/\r?\n/);
    var id = null;
    var event = "message";
    var dataLines = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line || line.charAt(0) === ":") continue;
      if (line.indexOf("id:") === 0) {
        id = line.slice(3).trim() || null;
      } else if (line.indexOf("event:") === 0) {
        event = line.slice(6).trim() || "message";
      } else if (line.indexOf("data:") === 0) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (!dataLines.length) return null;
    var data;
    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      return null;
    }
    return { id: id, event: event, data: data };
  }

  function reconnectDelayMs(attempt, opts) {
    var baseMs = (opts && opts.baseMs) || 250;
    var maxMs = (opts && opts.maxMs) || 4000;
    var exp = Math.max(0, Number(attempt) || 0);
    return Math.min(maxMs, baseMs * Math.pow(2, exp));
  }

  async function streamWithReconnect(opts) {
    var url = opts.url || "/api/chat";
    var resumeUrl = opts.resumeUrl || "/api/chat/stream";
    var sessionId = opts.sessionId || "web-main";
    var baseHeaders = opts.headers || {};
    var signal = opts.signal;
    var onFrame = opts.onFrame || function () {};
    var onTurnId = opts.onTurnId || function () {};
    var onReconnect = opts.onReconnect || function () {};
    var onEvicted = opts.onEvicted || function () {};
    var fetchImpl = opts.fetchImpl || globalThis.fetch;
    var sleepImpl = opts.sleepImpl || function (ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    };
    var maxRetries = typeof opts.maxRetries === "number" ? opts.maxRetries : 5;

    var idempotencyKey = opts.idempotencyKey || createIdempotencyKey();
    var turnId = null;
    var lastEventId = null;
    var seenIds = new Set();
    var terminal = false;
    var attempt = 0;

    function buildHeaders(includeContentType) {
      var h = Object.assign({}, baseHeaders);
      if (!includeContentType) delete h["content-type"];
      h["Idempotency-Key"] = idempotencyKey;
      if (lastEventId) h["Last-Event-ID"] = lastEventId;
      return h;
    }

    while (!terminal) {
      if (signal && signal.aborted) {
        var abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      var isResume = attempt > 0 && Boolean(turnId);
      var reqUrl = isResume
        ? resumeUrl + "?turnId=" + encodeURIComponent(turnId) + "&sessionId=" + encodeURIComponent(sessionId) + (lastEventId ? "&lastEventId=" + encodeURIComponent(lastEventId) : "")
        : url;

      try {
        var res = await fetchImpl(reqUrl, isResume
          ? { method: "GET", headers: buildHeaders(false), signal: signal }
          : { method: "POST", headers: buildHeaders(true), body: JSON.stringify(opts.body || {}), signal: signal });

        var headerTurnId = res.headers && typeof res.headers.get === "function" ? res.headers.get("x-turn-id") : null;
        if (headerTurnId && !turnId) {
          turnId = headerTurnId;
          onTurnId(turnId);
        }

        if (res.status === 410) {
          onEvicted({ reason: "already evicted", turnId: turnId, lastEventId: lastEventId });
          return { turnId: turnId, lastEventId: lastEventId, evicted: true };
        }
        if (!res.ok || !res.body) {
          var httpErr = new Error("HTTP " + res.status);
          httpErr.status = res.status;
          httpErr.noRetry = res.status >= 400 && res.status < 500;
          throw httpErr;
        }

        if (attempt > 0) {
          onReconnect({ attempt: attempt, turnId: turnId, lastEventId: lastEventId });
        }

        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buffer = "";
        while (true) {
          var chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          var frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() || "";

          for (var i = 0; i < frames.length; i++) {
            var parsed = parseSseFrame(frames[i]);
            if (!parsed) continue;
            if (parsed.id) {
              if (!turnId) {
                var colon = parsed.id.indexOf(":");
                if (colon > 0) {
                  turnId = parsed.id.slice(0, colon);
                  onTurnId(turnId);
                }
              }
              if (seenIds.has(parsed.id)) continue;
              seenIds.add(parsed.id);
              lastEventId = parsed.id;
            }
            if (parsed.event === "evicted") {
              onEvicted(parsed.data);
              continue;
            }
            onFrame(parsed);
            if (parsed.event === "final" || parsed.event === "error") {
              terminal = true;
            }
          }
        }
        if (terminal) return { turnId: turnId, lastEventId: lastEventId, evicted: false };
        // Stream ended cleanly before `final`/`error` — treat as dropped connection.
        throw new Error("stream closed before completion");
      } catch (err) {
        if ((signal && signal.aborted) || (err && err.name === "AbortError")) throw err;
        if (err && err.noRetry) throw err;
        attempt += 1;
        if (attempt > maxRetries) throw err;
        await sleepImpl(reconnectDelayMs(attempt - 1, opts));
      }
    }
    return { turnId: turnId, lastEventId: lastEventId, evicted: false };
  }

  globalThis.QuasnoozeStream = {
    createIdempotencyKey: createIdempotencyKey,
    parseSseFrame: parseSseFrame,
    reconnectDelayMs: reconnectDelayMs,
    streamWithReconnect: streamWithReconnect,
  };

  globalThis.QuasnoozePalette = {
    openPalette: openPalette,
    closePalette: closePalette,
    buildPalette: buildPalette,
    isPreviewOrDemo: isPreviewOrDemo,
  };
})();
