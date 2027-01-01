/**
 * ui-i18n.js — panel UI language packs (#540).
 *
 * Distinct from src/i18n/locale-pack.js (which parses USER speech: negations,
 * number units). This module localizes the PANEL's own chrome: the handful
 * of strings every user sees before they ever talk — New chat, Send, Memory,
 * the placeholder, the gate label. English is the source language and the
 * fallback; Hindi and Tamil ship as the first packs (matching the dictation
 * locales the panel already offers). Anything untranslated stays English —
 * honestly, never blank.
 *
 * Keys are applied via data-i18n attributes so the static HTML stays the
 * English source of truth and the pack is a pure overlay:
 *   <button data-i18n="newChat">＋ New chat</button>
 *   <textarea data-i18n-attr="placeholder:message.placeholder">
 *
 * The choice persists in localStorage "quasnooze.ui-lang" (a preference,
 * not a secret) and defaults to English — the panel never changes language
 * unless the user asks. The header language select mirrors the dictation
 * select's locales.
 */
(function () {
  "use strict";

  const LANG_KEY = "quasnooze.ui-lang";

  const PACKS = {
    en: {
      label: "English",
      strings: {
        "newChat": "＋ New chat",
        "send.title": "Send",
        "send.aria": "Send message",
        "mic.title": "Talk to Quasnooze",
        "mic.aria": "Talk to Quasnooze",
        "attach.title": "Attach a file, photo or PDF",
        "attach.aria": "Attach a file, photo or PDF",
        "mem.title": "Memory, tasks and status",
        "mem.aria": "Memory, tasks and status",
        "wake.title": "Listen for “Hey Quasnooze” while this page is open",
        "wake.aria": "Toggle Hey Quasnooze wake listening",
        "speak.title": "Read replies aloud with an installed local voice",
        "speak.aria": "Toggle spoken replies",
        "input.aria": "Message Quasnooze",
        "input.placeholder": "Message Quasnooze…  (or hold the mic and just talk)",
        "tour.title": "Panel tour — what everything here does",
        "tour.aria": "Show the panel tour",
        "drawer.aria": "Memory, tasks, reminders and status",
        "ownerLine": "local assistant",
        "live.connecting": "connecting…",
      },
    },
    "hi-IN": {
      label: "हिन्दी",
      strings: {
        "newChat": "＋ नई चैट",
        "send.title": "भेजें",
        "send.aria": "संदेश भेजें",
        "mic.title": "Quasnooze से बात करें",
        "mic.aria": "Quasnooze से बात करें",
        "attach.title": "फ़ाइल, फ़ोटो या PDF जोड़ें",
        "attach.aria": "फ़ाइल, फ़ोटो या PDF जोड़ें",
        "mem.title": "मेमोरी, कार्य और स्थिति",
        "mem.aria": "मेमोरी, कार्य और स्थिति",
        "wake.title": "यह पृष्ठ खुला रहने पर “हे Quasnooze” सुनें",
        "wake.aria": "हे Quasnooze वेक सुनना चालू/बंद",
        "speak.title": "स्थानीय आवाज़ से जवाब सुनें",
        "speak.aria": "बोले गए जवाब चालू/बंद",
        "input.aria": "Quasnooze को संदेश",
        "input.placeholder": "Quasnooze को संदेश… (या माइक दबाकर बोलें)",
        "tour.title": "पैनल टूर — यहाँ सब कुछ क्या करता है",
        "tour.aria": "पैनल टूर दिखाएँ",
        "drawer.aria": "मेमोरी, कार्य, अनुस्मारक और स्थिति",
        "ownerLine": "स्थानीय सहायक",
        "live.connecting": "कनेक्ट हो रहा है…",
      },
    },
    "ta-IN": {
      label: "தமிழ்",
      strings: {
        "newChat": "＋ புதிய அரட்டை",
        "send.title": "அனுப்பு",
        "send.aria": "செய்தியை அனுப்பு",
        "mic.title": "Quasnooze-விடம் பேசுங்கள்",
        "mic.aria": "Quasnooze-விடம் பேசுங்கள்",
        "attach.title": "கோப்பு, புகைப்படம் அல்லது PDF இணைக்கவும்",
        "attach.aria": "கோப்பு, புகைப்படம் அல்லது PDF இணைக்கவும்",
        "mem.title": "நினைவகம், பணிகள் மற்றும் நிலை",
        "mem.aria": "நினைவகம், பணிகள் மற்றும் நிலை",
        "wake.title": "இந்தப் பக்கம் திறந்திருக்கும் போது “ஹே Quasnooze”-ஐக் கேளுங்கள்",
        "wake.aria": "ஹே Quasnooze விழிப்பை மாற்றவும்",
        "speak.title": "நிறுவப்பட்ட உள்ளூர் குரலில் பதில்களைப் படியுங்கள்",
        "speak.aria": "பேசும் பதில்களை மாற்றவும்",
        "input.aria": "Quasnooze-க்கு செய்தி",
        "input.placeholder": "Quasnooze-க்கு செய்தி… (அல்லது மைக்கைப் பிடித்துப் பேசுங்கள்)",
        "tour.title": "பேனல் சுற்றுலா — இங்குள்ள அனைத்தும் என்ன செய்கிறது",
        "tour.aria": "பேனல் சுற்றுலாவைக் காட்டவும்",
        "drawer.aria": "நினைவகம், பணிகள், நினைவூட்டல்கள் மற்றும் நிலை",
        "ownerLine": "உள்ளூர் உதவியாளர்",
        "live.connecting": "இணைக்கிறது…",
      },
    },
  };

  function resolve(lang) {
    if (lang && PACKS[lang]) return lang;
    const base = String(lang || "").split("-")[0];
    const hit = Object.keys(PACKS).find((k) => k.split("-")[0] === base);
    return hit || "en";
  }

  function t(key, lang) {
    const pack = PACKS[resolve(lang)] || PACKS.en;
    return pack.strings[key] ?? PACKS.en.strings[key] ?? key;
  }

  function apply(lang) {
    const code = resolve(lang);
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.getAttribute("data-i18n"), code);
    });
    document.querySelectorAll("[data-i18n-attr]").forEach((el) => {
      for (const pair of el.getAttribute("data-i18n-attr").split(";")) {
        const [attr, key] = pair.split(":").map((s) => s.trim());
        if (attr && key) el.setAttribute(attr, t(key, code));
      }
    });
    document.documentElement.lang = code;
    try { localStorage.setItem(LANG_KEY, code); } catch { /* preference fails soft */ }
    return code;
  }

  function current() {
    try { return resolve(localStorage.getItem(LANG_KEY) || "en"); } catch { return "en"; }
  }

  function init() {
    apply(current());
    const select = document.getElementById("uiLang");
    if (select) {
      select.value = current();
      select.addEventListener("change", () => apply(select.value));
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  globalThis.QuasnoozeUiI18n = { PACKS, resolve, t, apply, current, SUPPORTED: Object.keys(PACKS) };
})();
