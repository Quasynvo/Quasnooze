/**
 * tour.js — the panel tour (#536): a first-run guided walk.
 *
 * The onboarding wizard configures the assistant; this tour teaches the
 * PANEL the user is already looking at — where the mic is, what the wake
 * gate does, where memory lives, how cost is shown. Anchored to real
 * element ids, skippable at any step, dismissible forever, and re-runnable
 * from the header (? button). Purely additive: no tour element existing
 * never breaks the panel, and a missing anchor is skipped, not crashed on.
 *
 * Storage: localStorage flag "quasnooze.tour.done" (a preference, not a
 * secret — persisted deliberately so the tour does not reappear).
 */
(function () {
  "use strict";
  const DONE_KEY = "quasnooze.tour.done";

  const STEPS = [
    { anchor: "#input", title: "Start here", body: "Type or talk. Quasnooze answers in this thread — and shows its work: tool receipts, citations and honesty checks ride along with every reply." },
    { anchor: "#mic", title: "Talk, don't type", body: "Hold the mic and talk, or turn on “Hey Quasnooze” (the ear button) and just speak. Noise annotations like [inaudible] are cleaned before anything is sent." },
    { anchor: "#memBtn", title: "Memory, tasks & status", body: "Everything Quasnooze remembers, every task and reminder, and the status drawer — including what this period's turns cost. All stored on this machine." },
    { anchor: "#brainLine", title: "Your brain, named", body: "This line names the configured provider and model. `quasnooze providers` lists every option, from on-device Ollama to your own signed-in CLI subscription." },
    { anchor: "#attach", title: "Bring files in", body: "Attach a photo, PDF or text file and ask about it. Files you attach are evidence the reply can quote — and the honesty check treats them that way." },
    { anchor: "#wakeGate", title: "The wake gate, visible", body: "While an approval is waiting, heard speech is held — nothing is sent until you decide. The gate state is shown here so silence is never a mystery." },
  ];

  let current = -1;
  let overlay = null;
  let card = null;
  let titleEl = null;
  let bodyEl = null;
  let stepEl = null;
  let prevBtn = null;
  let nextBtn = null;
  let doneBtn = null;

  function isDone() {
    try { return localStorage.getItem(DONE_KEY) === "1"; } catch { return false; }
  }
  function markDone() {
    try { localStorage.setItem(DONE_KEY, "1"); } catch { /* preferences fail soft */ }
  }

  function visibleSteps() {
    return STEPS.filter((s) => {
      const el = document.querySelector(s.anchor);
      return el && el.offsetParent !== null || el === document.getElementById("input");
    });
  }

  function ensureCard() {
    if (card) return;
    overlay = document.createElement("div");
    overlay.id = "tourOverlay";
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(8,10,24,.55);z-index:9998;pointer-events:none";
    document.body.appendChild(overlay);

    card = document.createElement("div");
    card.id = "tourCard";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Panel tour");
    card.style.cssText = "position:fixed;z-index:9999;max-width:340px;background:var(--qz-panel,#12162e);color:var(--qz-ink,#e8eaf6);border:1px solid var(--qz-line,#2a2f52);border-radius:14px;padding:16px 18px;box-shadow:0 18px 50px rgba(0,0,0,.5);font:14px/1.5 system-ui,sans-serif";
    titleEl = document.createElement("div");
    titleEl.style.cssText = "font-weight:700;font-size:15px;margin-bottom:6px";
    bodyEl = document.createElement("div");
    bodyEl.style.cssText = "opacity:.92";
    stepEl = document.createElement("div");
    stepEl.style.cssText = "margin-top:10px;font-size:12px;opacity:.65";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;margin-top:14px;justify-content:flex-end";
    const mk = (label) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = "border:1px solid var(--qz-line,#2a2f52);background:transparent;color:inherit;border-radius:8px;padding:6px 12px;cursor:pointer;font:13px system-ui,sans-serif";
      return b;
    };
    prevBtn = mk("Back");
    nextBtn = mk("Next");
    doneBtn = mk("Done");
    prevBtn.onclick = () => show(current - 1);
    nextBtn.onclick = () => show(current + 1);
    doneBtn.onclick = () => finish(true);
    row.append(prevBtn, nextBtn, doneBtn);
    card.append(titleEl, bodyEl, stepEl, row);
    document.body.appendChild(card);
  }

  function positionCard(anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    const w = 340;
    let left = Math.min(Math.max(12, r.left), window.innerWidth - w - 12);
    let top = r.bottom + 14;
    if (top + 220 > window.innerHeight) top = Math.max(12, r.top - 230);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${Math.min(w, window.innerWidth - 24)}px`;
  }

  function show(index) {
    const steps = visibleSteps();
    if (!steps.length) { finish(false); return; }
    current = Math.max(0, Math.min(index, steps.length - 1));
    ensureCard();
    const step = steps[current];
    const anchorEl = document.querySelector(step.anchor);
    titleEl.textContent = step.title;
    bodyEl.textContent = step.body;
    stepEl.textContent = `Step ${current + 1} of ${steps.length}`;
    prevBtn.style.display = current === 0 ? "none" : "";
    nextBtn.style.display = current === steps.length - 1 ? "none" : "";
    card.hidden = false;
    overlay.hidden = false;
    positionCard(anchorEl);
    anchorEl.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }

  function finish(marked) {
    if (marked) markDone();
    current = -1;
    if (card) card.hidden = true;
    if (overlay) overlay.hidden = true;
  }

  function start() {
    show(0);
  }

  function automationLike() {
    // Playwright/Chromium automation sets navigator.webdriver; a tour card
    // popping over the composer mid-check intercepts clicks and pollutes
    // screenshots. Real browsers never set this flag.
    try { if (navigator.webdriver) return true; } catch { /* ignore */ }
    try {
      const q = new URLSearchParams(location.search);
      if (q.get("tour") === "off") return true;
    } catch { /* ignore */ }
    return false;
  }

  function maybeAutoStart() {
    if (isDone() || automationLike()) return;
    // First run only: the panel has just loaded and the composer exists.
    if (!document.getElementById("input")) return;
    setTimeout(() => { if (current < 0 && !isDone()) start(); }, 400);
  }

  document.addEventListener("keydown", (e) => {
    if (current < 0) return;
    if (e.key === "Escape") finish(true);
    if (e.key === "ArrowRight") show(current + 1);
    if (e.key === "ArrowLeft") show(current - 1);
  });

  // Re-runnable from the header "?" button (id=tourBtn) when present.
  const tourBtn = document.getElementById("tourBtn");
  if (tourBtn) tourBtn.addEventListener("click", start);

  globalThis.QuasnoozeTour = { start, finish, STEPS, isDone };
  maybeAutoStart();
})();
