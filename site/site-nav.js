/**
 * Shared accessible navigation, dropdowns, theme toggle, announcement bar,
 * and reduced-motion preference handler for the Quasnooze static website.
 * Zero external requests; DOM updates use textContent only.
 */

export function initSiteChrome({ onMotionChange } = {}) {
  // Announcement dismissal
  const bar = document.getElementById("announcementBar");
  const closeBtn = document.getElementById("announcementClose");
  if (bar && closeBtn) {
    try {
      if (sessionStorage.getItem("qz-announcement-dismissed") === "1") {
        bar.hidden = true;
      }
    } catch {
      // sessionStorage unavailable
    }
    closeBtn.addEventListener("click", () => {
      bar.hidden = true;
      try {
        sessionStorage.setItem("qz-announcement-dismissed", "1");
      } catch {
        // ignore
      }
    });
  }

  // Theme toggle (dark default, light supported)
  const themeBtn = document.getElementById("themeToggle");
  const applyTheme = (theme) => {
    document.documentElement.dataset.theme = theme;
    if (themeBtn) {
      themeBtn.setAttribute("aria-pressed", String(theme === "light"));
      themeBtn.setAttribute("aria-label", theme === "light" ? "Switch to dark theme" : "Switch to light theme");
      themeBtn.textContent = theme === "light" ? "☾" : "☀";
    }
  };
  let savedTheme = "dark";
  try {
    const stored = localStorage.getItem("qz-theme");
    if (stored === "light" || stored === "dark") savedTheme = stored;
  } catch {
    // ignore
  }
  applyTheme(savedTheme);
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
      applyTheme(next);
      try {
        localStorage.setItem("qz-theme", next);
      } catch {
        // ignore
      }
    });
  }

  // Accessible dropdown menus
  const triggers = [...document.querySelectorAll(".nav-trigger[aria-controls]")];
  const closeAllDropdowns = (except = null) => {
    for (const btn of triggers) {
      if (btn === except) continue;
      btn.setAttribute("aria-expanded", "false");
      const menu = document.getElementById(btn.getAttribute("aria-controls"));
      if (menu) menu.classList.remove("open");
    }
  };
  for (const btn of triggers) {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const menu = document.getElementById(btn.getAttribute("aria-controls"));
      const willOpen = btn.getAttribute("aria-expanded") !== "true";
      closeAllDropdowns(btn);
      btn.setAttribute("aria-expanded", String(willOpen));
      if (menu) menu.classList.toggle("open", willOpen);
    });
  }
  document.addEventListener("click", () => closeAllDropdowns());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAllDropdowns();
      const drawer = document.getElementById("mobileDrawer");
      const mobileToggle = document.getElementById("mobileToggle");
      if (drawer && drawer.classList.contains("open")) {
        drawer.classList.remove("open");
        if (mobileToggle) mobileToggle.setAttribute("aria-expanded", "false");
      }
    }
  });

  // Mobile drawer
  const mobileToggle = document.getElementById("mobileToggle");
  const mobileDrawer = document.getElementById("mobileDrawer");
  if (mobileToggle && mobileDrawer) {
    mobileToggle.addEventListener("click", () => {
      const willOpen = !mobileDrawer.classList.contains("open");
      mobileDrawer.classList.toggle("open", willOpen);
      mobileToggle.setAttribute("aria-expanded", String(willOpen));
    });
    for (const a of mobileDrawer.querySelectorAll("a")) {
      a.addEventListener("click", () => {
        mobileDrawer.classList.remove("open");
        mobileToggle.setAttribute("aria-expanded", "false");
      });
    }
  }

  // Subtle cursor-responsive lighting (respects reduced motion)
  const motionPref = window.matchMedia("(prefers-reduced-motion: reduce)");
  const motionBtn = document.getElementById("motion");
  const setReduced = (reduced) => {
    document.body.classList.toggle("reduced", reduced);
    if (motionBtn) {
      motionBtn.setAttribute("aria-pressed", String(reduced));
      motionBtn.textContent = reduced ? "Motion reduced" : "Reduce motion";
    }
    if (typeof onMotionChange === "function") onMotionChange(reduced);
  };
  setReduced(motionPref.matches);
  if (motionBtn) {
    motionBtn.addEventListener("click", () => {
      setReduced(!document.body.classList.contains("reduced"));
    });
  }
  motionPref.addEventListener?.("change", (e) => setReduced(e.matches));

  let rafPending = false;
  document.addEventListener(
    "pointermove",
    (e) => {
      if (document.body.classList.contains("reduced") || rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        const x = ((e.clientX / Math.max(window.innerWidth, 1)) * 100).toFixed(1);
        const y = ((e.clientY / Math.max(window.innerHeight, 1)) * 100).toFixed(1);
        document.documentElement.style.setProperty("--mx", `${x}%`);
        document.documentElement.style.setProperty("--my", `${y}%`);
        rafPending = false;
      });
    },
    { passive: true }
  );

  // Generic copy buttons with status announcements
  for (const btn of document.querySelectorAll("[data-copy-target]")) {
    btn.addEventListener("click", async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      const status = btn.dataset.copyStatus ? document.getElementById(btn.dataset.copyStatus) : null;
      if (!target) return;
      const original = btn.textContent;
      try {
        await navigator.clipboard.writeText(target.textContent || "");
        btn.textContent = "Copied";
        if (status) status.textContent = "Copied to clipboard. Review before running.";
      } catch {
        if (status) status.textContent = "Clipboard unavailable. Select and copy manually.";
      }
      setTimeout(() => {
        btn.textContent = original;
      }, 1800);
    });
  }
}
