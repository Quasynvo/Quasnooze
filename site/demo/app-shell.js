/* Quasnooze Shared App Shell — Phase 7.5
 * Zero external deps, zero innerHTML (strict createElement + textContent).
 * Provides:
 *   - Local-only Dark / Light theme toggle (persisted in localStorage)
 *   - Local-only Reduce Motion toggle + automatic hidden-tab animation pause
 *   - Reliable skip-to-main-content link (never selects unrelated first-child)
 *   - Coherent shared navigation landmark (reusing real functional views)
 *   - Collapsible narrow-viewport nav menu
 *   - Full keyboard-operable Ctrl+K / Cmd+K Command Palette dialog
 */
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

  var paletteLastFocus = null;
  var paletteActiveIndex = 0;
  var paletteShown = [];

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
    input.placeholder = "Jump to page or toggle theme / motion...";
    input.setAttribute("aria-label", "Filter pages and actions");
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
    list.setAttribute("aria-label", "Matching pages and actions");

    var actions = ALL_NAV.map(function (it) {
      return {
        label: it.label,
        hint: it.hint,
        run: function () {
          closePalette(dlg);
          window.location.href = it.href;
        }
      };
    }).concat([
      {
        label: "Toggle Light / Dark Theme",
        hint: "Appearance",
        run: function () { toggleTheme(); closePalette(dlg); }
      },
      {
        label: "Toggle Reduce Motion",
        hint: "Accessibility",
        run: function () { toggleMotion(); closePalette(dlg); }
      }
    ]);

    function render(filterText) {
      var q = String(filterText || "").trim().toLowerCase();
      while (list.firstChild) list.removeChild(list.firstChild);
      paletteShown = actions.filter(function (a) {
        return !q || a.label.toLowerCase().indexOf(q) >= 0 || a.hint.toLowerCase().indexOf(q) >= 0;
      });
      paletteActiveIndex = 0;

      if (!paletteShown.length) {
        status.textContent = "0 matching results.";
        var empty = document.createElement("li");
        empty.className = "qz-palette-empty";
        empty.textContent = "No matching pages or actions.";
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
        btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");
        if (idx === 0) btn.classList.add("is-active");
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

    input.addEventListener("input", function () { render(input.value); });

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
      restorePaletteFocus();
    });

    dlg.addEventListener("click", function (e) {
      if (e.target === dlg) closePalette(dlg);
    });

    render("");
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

  function mountShellBar() {
    var path = currentPath();
    var pageSlug = (path.split("/").pop() || "desktop").replace(/\.html$/i, "");
    document.documentElement.setAttribute("data-qz-page", pageSlug);

    // Do not inject shell chrome inside the standalone visualizer canvas embed.
    if (path === "/visualizer.html") return;

    // Preserve Command Deck's dedicated sidebar & natural Tab order tested by check-desktop-accessibility.cjs.
    if (path === "/desktop.html") {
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
})();
