/* Quasnooze Shared App Shell — Phase 7
 * Zero external deps, zero innerHTML (strict createElement + textContent).
 * Provides:
 *   - Local-only Dark / Light theme toggle (persisted in localStorage)
 *   - Local-only Reduce Motion toggle + automatic hidden-tab animation pause
 *   - Shared navigation landmark with aria-current="page" on sub-pages
 *   - Accessible Ctrl+K / Cmd+K Command Palette dialog
 */
(function () {
  "use strict";

  var THEME_KEY = "quasnooze-theme";
  var MOTION_KEY = "quasnooze-motion";

  var NAV_ITEMS = [
    { href: "/desktop.html", label: "Home", hint: "Command Deck" },
    { href: "/index.html", label: "Assistant", hint: "Chat & History" },
    { href: "/cosmic.html", label: "Voice", hint: "Voice Conversation" },
    { href: "/voice-setup.html", label: "Calibration", hint: "Mic & Wake Word" },
    { href: "/documents.html", label: "Documents", hint: "Indexed Search" },
    { href: "/organize.html", label: "Organize", hint: "Reversible Moves" },
    { href: "/workflows.html", label: "Workflows", hint: "Routines & Schedules" },
    { href: "/onboarding.html", label: "Setup", hint: "First-Run Guide" }
  ];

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
    }
  }

  function applyMotion(motion) {
    var reduced = motion === "reduced";
    document.documentElement.setAttribute("data-motion", reduced ? "reduced" : "auto");
    var btn = document.getElementById("qzMotionBtn");
    if (btn) {
      btn.textContent = reduced ? "Motion: Off" : "Motion: On";
      btn.setAttribute("aria-pressed", String(reduced));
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

  function buildPalette() {
    var existing = document.getElementById("qzPalette");
    if (existing) return existing;

    var dlg = document.createElement("dialog");
    dlg.id = "qzPalette";
    dlg.className = "qz-palette";
    dlg.setAttribute("aria-label", "Quick navigation and actions");

    var head = document.createElement("div");
    head.className = "qz-palette-head";
    var title = document.createElement("h2");
    title.className = "qz-palette-title";
    title.textContent = "Quick Jump (Ctrl+K)";
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "qz-shell-btn";
    closeBtn.textContent = "Esc";
    closeBtn.setAttribute("aria-label", "Close quick navigation");
    closeBtn.addEventListener("click", function () { dlg.close(); });
    head.append(title, closeBtn);

    var input = document.createElement("input");
    input.type = "search";
    input.className = "qz-palette-input";
    input.placeholder = "Jump to page or toggle theme / motion...";
    input.setAttribute("aria-label", "Filter pages and actions");

    var list = document.createElement("ul");
    list.className = "qz-palette-list";

    var actions = NAV_ITEMS.map(function (it) {
      return {
        label: it.label,
        hint: it.hint,
        run: function () { window.location.href = it.href; }
      };
    }).concat([
      { label: "Toggle Light / Dark Theme", hint: "Appearance", run: function () { toggleTheme(); dlg.close(); } },
      { label: "Toggle Reduce Motion", hint: "Accessibility", run: function () { toggleMotion(); dlg.close(); } }
    ]);

    function render(filterText) {
      var q = String(filterText || "").trim().toLowerCase();
      while (list.firstChild) list.removeChild(list.firstChild);
      var shown = actions.filter(function (a) {
        return !q || a.label.toLowerCase().indexOf(q) >= 0 || a.hint.toLowerCase().indexOf(q) >= 0;
      });
      if (!shown.length) {
        var empty = document.createElement("li");
        empty.className = "qz-palette-hint";
        empty.textContent = "No matching pages or actions.";
        list.appendChild(empty);
        return;
      }
      shown.forEach(function (a) {
        var li = document.createElement("li");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "qz-palette-item";
        var lbl = document.createElement("span");
        lbl.textContent = a.label;
        var hnt = document.createElement("span");
        hnt.className = "qz-palette-hint";
        hnt.textContent = a.hint;
        btn.append(lbl, hnt);
        btn.addEventListener("click", a.run);
        li.appendChild(btn);
        list.appendChild(li);
      });
    }

    input.addEventListener("input", function () { render(input.value); });
    render("");
    dlg.append(head, input, list);
    document.body.appendChild(dlg);
    return dlg;
  }

  function openPalette() {
    var dlg = buildPalette();
    if (typeof dlg.showModal === "function" && !dlg.open) {
      dlg.showModal();
      var inp = dlg.querySelector(".qz-palette-input");
      if (inp) { inp.value = ""; inp.dispatchEvent(new Event("input")); inp.focus(); }
    }
  }

  function mountShellBar() {
    var path = currentPath();
    var pageSlug = (path.split("/").pop() || "desktop").replace(/\.html$/i, "");
    document.documentElement.setAttribute("data-qz-page", pageSlug);
    // Preserve Command Deck's dedicated sidebar & natural Tab order tested by check-desktop-accessibility.cjs.
    if (path === "/desktop.html") {
      var footer = document.querySelector("footer");
      if (footer && !document.getElementById("qzDeckTools")) {
        var tools = document.createElement("span");
        tools.id = "qzDeckTools";
        tools.className = "qz-shell-tools";
        var palBtn = document.createElement("button");
        palBtn.type = "button";
        palBtn.className = "qz-shell-btn";
        palBtn.textContent = "Ctrl+K";
        palBtn.addEventListener("click", openPalette);
        var thBtn = document.createElement("button");
        thBtn.id = "qzThemeBtn";
        thBtn.type = "button";
        thBtn.className = "qz-shell-btn";
        thBtn.addEventListener("click", toggleTheme);
        var moBtn = document.createElement("button");
        moBtn.id = "qzMotionBtn";
        moBtn.type = "button";
        moBtn.className = "qz-shell-btn";
        moBtn.addEventListener("click", toggleMotion);
        tools.append(palBtn, thBtn, moBtn);
        footer.appendChild(tools);
        applyTheme(safeGet(THEME_KEY) || "dark");
        applyMotion(safeGet(MOTION_KEY) || "auto");
      }
      return;
    }

    // Do not inject shell chrome inside the standalone visualizer canvas embed.
    if (path === "/visualizer.html") return;

    if (document.getElementById("qzShellBar")) return;

    var bar = document.createElement("div");
    bar.id = "qzShellBar";
    bar.className = "qz-shell-bar";

    var nav = document.createElement("nav");
    nav.className = "qz-shell-nav";
    nav.setAttribute("aria-label", "Quasnooze pages");

    NAV_ITEMS.forEach(function (it) {
      var a = document.createElement("a");
      a.className = "qz-shell-link";
      a.href = it.href;
      a.textContent = it.label;
      if (path === it.href) a.setAttribute("aria-current", "page");
      nav.appendChild(a);
    });

    var controls = document.createElement("div");
    controls.className = "qz-shell-tools";

    var pBtn = document.createElement("button");
    pBtn.type = "button";
    pBtn.className = "qz-shell-btn";
    pBtn.textContent = "Quick Jump (Ctrl+K)";
    pBtn.addEventListener("click", openPalette);

    var tBtn = document.createElement("button");
    tBtn.id = "qzThemeBtn";
    tBtn.type = "button";
    tBtn.className = "qz-shell-btn";
    tBtn.addEventListener("click", toggleTheme);

    var mBtn = document.createElement("button");
    mBtn.id = "qzMotionBtn";
    mBtn.type = "button";
    mBtn.className = "qz-shell-btn";
    mBtn.addEventListener("click", toggleMotion);

    controls.append(pBtn, tBtn, mBtn);
    bar.append(nav, controls);

    var firstMain = document.querySelector("main, #app, .shell, body > *:first-child");
    if (firstMain && firstMain.id && !document.querySelector(".qz-skip-link")) {
      var skip = document.createElement("a");
      skip.className = "qz-skip-link";
      skip.href = "#" + firstMain.id;
      skip.textContent = "Skip to main content";
      document.body.insertBefore(skip, document.body.firstChild);
    }
    document.body.insertBefore(bar, document.body.firstChild);
    document.body.classList.add("qz-has-shell");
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
})();
