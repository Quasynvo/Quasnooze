#!/usr/bin/env node
/**
 * scripts/check-locale-coverage.js — Verifies panel UI language packs and
 * ensures no panel chrome strings in public/index.html are left unkeyed.
 *
 * Zero dependencies: uses a small HTML state-machine tokenizer and a JS lexical
 * tokenizer (skipping comments, regex literals, CSS strings, and identifiers)
 * rather than brittle whole-script regexes.
 *
 * Run directly:   node scripts/check-locale-coverage.js
 * Run from tests: import { checkLocaleCoverage } from "../scripts/check-locale-coverage.js"
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Explicit, documented allowlist of non-translatable literals permitted without
 * data-i18n / t(...) wrapping. Keep entries narrow and justified.
 */
export const ALLOWLIST = Object.freeze({
  htmlText: Object.freeze({
    Quasnooze: "Product proper noun / brand title.",
    "EN": "Autonym / short code for English in the UI language picker.",
    "EN·IN": "Locale code for Indian English dictation option.",
    "EN·US": "Locale code for US English dictation option.",
    "हिन्दी": "Autonym for Hindi in language pickers.",
    "தமிழ்": "Autonym for Tamil in language pickers.",
    "gate: off": "Initial static paint required by test/audio-input.test.js; immediately localized by paintGate(\"off\") on boot.",
    "Shift": "Hardware keyboard key name inside <kbd> hint.",
    "Enter": "Hardware keyboard key name inside <kbd> hint.",
  }),
  jsStrings: Object.freeze({
    "": "Empty string resets textContent/error/title.",
    " ": "Single whitespace separator.",
    "\\n": "Line break joiner.",
    "the microphone stopped": "Internal state string passed to mic.fail() in audio-input state machine; user-facing toast is localized.",
    "Reply continues on screen.": "Inside standalone // speech-out:start..end block executed in isolation by test/voice-reply.test.js.",
  }),
  // Non-prose UI symbols/icons that never need translation. Keep variation
  // selector \ufe0f listed once (not duplicated inside emoji literals).
  symbolOnlyRe: /^[\p{P}\p{S}\p{Z}\p{Emoji_Presentation}\d\u200d\ufe0f·•–—…+×✕✓↺○⏹■➤✎↻⚠🛡🧾◇⚑⚡🔍🎤🎙🔈🔊👂🧠📎●⚪🟢]+$/u,
});

function loadI18nModule(rootDir) {
  const src = readFileSync(join(rootDir, "public", "ui-i18n.js"), "utf8");
  const fakeDoc = { readyState: "complete", documentElement: {}, getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} };
  const fakeStorage = { getItem: () => null, setItem: () => {} };
  const ctx = createContext({ console, Intl, localStorage: fakeStorage, document: fakeDoc });
  ctx.globalThis = ctx;
  runInContext(src, ctx, { filename: "public/ui-i18n.js" });
  return ctx.QuasnoozeUiI18n;
}

function extractPlaceholders(str) {
  const set = new Set();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let m;
  while ((m = re.exec(String(str))) !== null) set.add(m[1]);
  return [...set].sort();
}

function checkPackParity(i18n) {
  const errors = [];
  const summary = {};
  const dictOf = (loc) => i18n.PACKS?.[loc]?.strings || i18n.MESSAGES?.[loc] || {};
  const locales = i18n.SUPPORTED || i18n.SUPPORTED_LOCALES || [];
  const enDict = dictOf("en");
  const enKeys = Object.keys(enDict).sort();
  summary.en = { total: enKeys.length, missing: [], extra: [], empty: [], placeholderMismatches: [] };

  for (const key of enKeys) {
    const val = enDict[key];
    if (typeof val === "string") {
      if (!val.trim()) {
        summary.en.empty.push(key);
        errors.push(`Pack "en" has empty value for "${key}".`);
      }
    } else if (val && typeof val === "object") {
      if (typeof val.other !== "string" || !val.other.trim()) {
        summary.en.empty.push(key);
        errors.push(`Pack "en" plural "${key}" is missing non-empty "other" form.`);
      }
    } else {
      summary.en.empty.push(key);
      errors.push(`Pack "en" has invalid entry for "${key}".`);
    }
  }

  for (const loc of locales) {
    if (loc === "en") continue;
    const dict = dictOf(loc);
    const locKeys = Object.keys(dict).sort();
    const missing = enKeys.filter((k) => !Object.hasOwn(dict, k));
    const extra = locKeys.filter((k) => !Object.hasOwn(enDict, k));
    const empty = [];
    const placeholderMismatches = [];

    for (const key of enKeys) {
      if (!Object.hasOwn(dict, key)) continue;
      const enVal = enDict[key];
      const val = dict[key];
      if (typeof enVal === "string") {
        if (typeof val !== "string" || !val.trim()) {
          empty.push(key);
          errors.push(`Pack "${loc}" has empty/invalid string for "${key}".`);
          continue;
        }
        const expected = extractPlaceholders(enVal).join(",");
        const actual = extractPlaceholders(val).join(",");
        if (expected !== actual) {
          placeholderMismatches.push({ key, expected, actual });
          errors.push(`Pack "${loc}" placeholder mismatch for "${key}": expected {${expected}}, got {${actual}}.`);
        }
      } else if (enVal && typeof enVal === "object") {
        if (!val || typeof val !== "object" || typeof val.other !== "string" || !val.other.trim()) {
          empty.push(key);
          errors.push(`Pack "${loc}" plural "${key}" is missing non-empty "other" form.`);
          continue;
        }
        const expected = extractPlaceholders(enVal.other).join(",");
        for (const [form, template] of Object.entries(val)) {
          if (typeof template !== "string" || !template.trim()) {
            empty.push(`${key}.${form}`);
            errors.push(`Pack "${loc}" plural "${key}.${form}" is empty.`);
            continue;
          }
          const actual = extractPlaceholders(template).join(",");
          if (expected !== actual) {
            placeholderMismatches.push({ key: `${key}.${form}`, expected, actual });
            errors.push(`Pack "${loc}" placeholder mismatch for "${key}.${form}": expected {${expected}}, got {${actual}}.`);
          }
        }
      }
    }

    for (const k of missing) errors.push(`Pack "${loc}" is missing key "${k}".`);
    for (const k of extra) errors.push(`Pack "${loc}" has unknown extra key "${k}".`);
    summary[loc] = { total: locKeys.length, missing, extra, empty, placeholderMismatches };
  }

  return { errors, summary };
}

/* ──────────────────────── HTML tokenizer (state machine) ─────────────────── */

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const NON_CHROME_TEXT_TAGS = new Set(["style", "script", "code", "kbd", "title"]); // <title> is updated via document.title in ui-i18n.js so phase7 <title> regex stays intact.
const CHROME_ATTRS = new Set(["aria-label", "title", "placeholder"]);

function parseHtmlAttributes(raw) {
  const attrs = {};
  let i = 0;
  const n = raw.length;
  while (i < n) {
    while (i < n && /\s/.test(raw[i])) i++;
    if (i >= n || raw[i] === "/") break;
    let name = "";
    while (i < n && !/[\s=/>]/.test(raw[i])) name += raw[i++];
    name = name.toLowerCase();
    while (i < n && /\s/.test(raw[i])) i++;
    let value = "";
    if (raw[i] === "=") {
      i++;
      while (i < n && /\s/.test(raw[i])) i++;
      if (raw[i] === '"' || raw[i] === "'") {
        const quote = raw[i++];
        while (i < n && raw[i] !== quote) value += raw[i++];
        i++;
      } else {
        while (i < n && !/[\s>]/.test(raw[i])) value += raw[i++];
      }
    }
    if (name) attrs[name] = value;
  }
  return attrs;
}

function parseDataI18nAttr(spec) {
  const map = {};
  for (const part of String(spec || "").split(";")) {
    const idx = part.indexOf(":");
    if (idx === -1) continue;
    const attr = part.slice(0, idx).trim().toLowerCase();
    const key = part.slice(idx + 1).trim();
    if (attr && key) map[attr] = key;
  }
  return map;
}

const HTML_ENTITIES = Object.freeze({
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
});

function decodeBasicEntities(str) {
  return String(str).replace(/&(?:amp|lt|gt|quot|nbsp|#39|#x[0-9a-fA-F]+|#[0-9]+);/g, (entity) => {
    if (Object.hasOwn(HTML_ENTITIES, entity)) return HTML_ENTITIES[entity];
    const codePoint = entity.startsWith("&#x")
      ? parseInt(entity.slice(3, -1), 16)
      : parseInt(entity.slice(2, -1), 10);
    return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint)
      : entity;
  });
}

function lineAt(source, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

function scanHtml(html, enDict) {
  const errors = [];
  const scripts = [];
  const stack = [];
  let i = 0;
  const n = html.length;

  const hasAncestor = (pred) => stack.some(pred);

  while (i < n) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (html.startsWith("<!", i)) {
      const end = html.indexOf(">", i + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (html[i] === "<") {
      // Closing tag
      if (html[i + 1] === "/") {
        const end = html.indexOf(">", i + 2);
        const tag = html.slice(i + 2, end === -1 ? n : end).trim().toLowerCase();
        while (stack.length) {
          const popped = stack.pop();
          if (popped.tag === tag) break;
        }
        i = end === -1 ? n : end + 1;
        continue;
      }
      // Opening tag: scan respecting quoted attribute values
      let j = i + 1;
      while (j < n && !/[\s/>]/.test(html[j])) j++;
      const tag = html.slice(i + 1, j).toLowerCase();
      let quote = null;
      let k = j;
      while (k < n) {
        const ch = html[k];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        k++;
      }
      const attrRaw = html.slice(j, k);
      const selfClosing = attrRaw.trimEnd().endsWith("/") || VOID_TAGS.has(tag);
      const attrs = parseHtmlAttributes(attrRaw);
      const line = lineAt(html, i);
      const keyedAttrs = parseDataI18nAttr(attrs["data-i18n-attr"]);

      if (attrs["data-i18n"] && !Object.hasOwn(enDict, attrs["data-i18n"])) {
        errors.push(`HTML line ${line}: unknown data-i18n key "${attrs["data-i18n"]}" on <${tag}>.`);
      }
      for (const [attr, key] of Object.entries(keyedAttrs)) {
        if (!Object.hasOwn(enDict, key)) {
          errors.push(`HTML line ${line}: unknown data-i18n-attr key "${key}" for "${attr}" on <${tag}>.`);
        }
      }
      for (const attr of CHROME_ATTRS) {
        if (Object.hasOwn(attrs, attr) && !Object.hasOwn(keyedAttrs, attr)) {
          const val = attrs[attr].trim();
          if (val && !ALLOWLIST.symbolOnlyRe.test(val)) {
            errors.push(`HTML line ${line}: unkeyed attribute ${attr}="${val}" on <${tag}> (missing data-i18n-attr).`);
          }
        }
      }

      i = k + 1;
      if (tag === "script" || tag === "style") {
        const closeTag = `</${tag}>`;
        const closeIdx = html.toLowerCase().indexOf(closeTag, i);
        const bodyEnd = closeIdx === -1 ? n : closeIdx;
        if (tag === "script" && !attrs.src) {
          scripts.push({
            type: attrs.type || "classic",
            content: html.slice(i, bodyEnd),
            startLine: lineAt(html, i),
          });
        }
        i = closeIdx === -1 ? n : closeIdx + closeTag.length;
        continue;
      }
      if (!selfClosing) {
        stack.push({ tag, hasDataI18n: Boolean(attrs["data-i18n"]) });
      }
      continue;
    }

    // Text node
    const nextTag = html.indexOf("<", i);
    const end = nextTag === -1 ? n : nextTag;
    const rawText = html.slice(i, end);
    const text = decodeBasicEntities(rawText).replace(/\s+/g, " ").trim();
    if (text && !hasAncestor((el) => NON_CHROME_TEXT_TAGS.has(el.tag))) {
      const keyed = hasAncestor((el) => el.hasDataI18n);
      const allowed = Object.hasOwn(ALLOWLIST.htmlText, text) || ALLOWLIST.symbolOnlyRe.test(text);
      if (!keyed && !allowed) {
        errors.push(`HTML line ${lineAt(html, i)}: unkeyed visible text "${text}".`);
      }
    }
    i = end;
  }

  return { errors, scripts };
}

/* ─────────────────────────── JS lexical tokenizer ────────────────────────── */

const REGEX_PREV_KEYWORDS = new Set(["return", "throw", "case", "delete", "void", "typeof", "yield", "await", "in", "of", "new", "else", "do"]);

function tokenizeJs(src, baseLine = 1) {
  const tokens = [];
  let i = 0;
  let line = baseLine;
  const n = src.length;
  const isIdentStart = (ch) => /[a-zA-Z_$]/.test(ch);
  const isIdentPart = (ch) => /[a-zA-Z0-9_$]/.test(ch);

  const canStartRegex = () => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.type === "punct") {
      return !/^[)\]}]$|^\+\+$|^--$/.test(prev.value);
    }
    if (prev.type === "ident") return REGEX_PREV_KEYWORDS.has(prev.value);
    return false;
  };

  while (i < n) {
    const ch = src[i];
    if (ch === "\n") { line++; i++; continue; }
    if (/\s/.test(ch)) { i++; continue; }

    // Line comment
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    // Block comment
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") line++;
        i++;
      }
      i += 2;
      continue;
    }
    // Regex literal
    if (ch === "/" && canStartRegex()) {
      i++;
      let inClass = false;
      while (i < n) {
        const c = src[i++];
        if (c === "\\") { if (src[i] === "\n") line++; i++; continue; }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        else if (c === "\n") { line++; break; }
      }
      while (i < n && /[a-zA-Z]/.test(src[i])) i++;
      tokens.push({ type: "regex", value: "/…/", line });
      continue;
    }
    // Single or double quoted string
    if (ch === '"' || ch === "'") {
      const startLine = line;
      const quote = ch;
      i++;
      let value = "";
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") {
          const next = src[i + 1];
          if (next === "n") value += "\n";
          else if (next === "t") value += "\t";
          else if (next !== undefined) value += next;
          if (next === "\n") line++;
          i += 2;
          continue;
        }
        if (src[i] === "\n") line++;
        value += src[i++];
      }
      i++;
      tokens.push({ type: "string", value, line: startLine });
      continue;
    }
    // Template literal (emits static text; recurses cleanly over ${...} expressions)
    if (ch === "`") {
      const startLine = line;
      i++;
      let raw = "";
      let depth = 0;
      let hasExpr = false;
      while (i < n) {
        const c = src[i];
        if (c === "\\") {
          if (src[i + 1] === "\n") line++;
          raw += src.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (c === "`" && depth === 0) { i++; break; }
        if (c === "$" && src[i + 1] === "{") {
          hasExpr = true;
          i += 2;
          let exprStart = i;
          let brace = 1;
          let innerQuote = null;
          while (i < n && brace > 0) {
            const ic = src[i];
            if (ic === "\n") line++;
            if (innerQuote) {
              if (ic === "\\") { i += 2; continue; }
              if (ic === innerQuote) innerQuote = null;
            } else if (ic === '"' || ic === "'" || ic === "`") {
              innerQuote = ic;
            } else if (ic === "{") brace++;
            else if (ic === "}") brace--;
            i++;
          }
          const innerSrc = src.slice(exprStart, i - 1);
          tokens.push({ type: "template_part", value: raw, line: startLine, hasExpr });
          raw = "";
          for (const innerTok of tokenizeJs(innerSrc, line)) tokens.push(innerTok);
          continue;
        }
        if (c === "\n") line++;
        raw += c;
        i++;
      }
      tokens.push({ type: hasExpr ? "template_part" : "template", value: raw, line: startLine, hasExpr });
      continue;
    }
    // Identifier
    if (isIdentStart(ch)) {
      const startLine = line;
      let value = "";
      while (i < n && isIdentPart(src[i])) value += src[i++];
      tokens.push({ type: "ident", value, line: startLine });
      continue;
    }
    // Number
    if (/[0-9]/.test(ch)) {
      while (i < n && /[0-9a-fA-FxXoObB._]/.test(src[i])) i++;
      tokens.push({ type: "number", value: "0", line });
      continue;
    }
    // Punctuation
    const two = src.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||", "??", "?.", "=>", "++", "--", "+=", "-="].includes(two)) {
      tokens.push({ type: "punct", value: two, line });
      i += 2;
    } else {
      tokens.push({ type: "punct", value: ch, line });
      i++;
    }
  }
  return tokens;
}

const CHROME_CALLS = new Set(["toast", "alert", "confirm", "showDrawerError", "showStreamNotice"]);
const CHROME_PROPS = new Set(["textContent", "title"]);
const CHROME_SET_ATTRS = new Set(["aria-label", "title", "placeholder"]);

function isSuspiciousProse(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return false;
  if (Object.hasOwn(ALLOWLIST.jsStrings, trimmed)) return false;
  if (ALLOWLIST.symbolOnlyRe.test(trimmed)) return false;
  // Require at least two letters to avoid flagging tiny tokens like "ms" or "x"
  return /[a-zA-Z]{2,}/.test(trimmed);
}

function scanInlineScripts(scripts, enDict) {
  const errors = [];

  for (const script of scripts) {
    if (script.type !== "module") continue;
    const rawContent = script.content;
    const speechStart = rawContent.indexOf("// speech-out:start");
    const speechEnd = rawContent.indexOf("// speech-out:end");
    const speechStartLine = speechStart >= 0 ? script.startLine + rawContent.slice(0, speechStart).split("\n").length - 1 : -1;
    const speechEndLine = speechEnd >= 0 ? script.startLine + rawContent.slice(0, speechEnd).split("\n").length - 1 : -1;
    const inStandaloneSpeechBlock = (line) => speechStartLine > -1 && line >= speechStartLine && line <= speechEndLine;

    const tokens = tokenizeJs(rawContent, script.startLine);

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const prev = tokens[i - 1];
      const next = tokens[i + 1];
      const next2 = tokens[i + 2];

      // 1) Validate every t("key", ...) / _t("key", ...) call uses an existing key in MESSAGES.en
      if (tok.type === "ident" && (tok.value === "t" || tok.value === "_t") && prev?.value !== "." && next?.value === "(" && next2?.type === "string") {
        const key = next2.value;
        if (!Object.hasOwn(enDict, key)) {
          errors.push(`JS line ${tok.line}: unknown i18n key "${key}" passed to t().`);
        }
        continue;
      }

      if (inStandaloneSpeechBlock(tok.line)) continue;

      // 2) Flag direct string/template literals passed to chrome-bearing functions
      if (tok.type === "ident" && CHROME_CALLS.has(tok.value) && prev?.value !== "." && next?.value === "(") {
        if (next2 && (next2.type === "string" || next2.type === "template" || next2.type === "template_part")) {
          if (isSuspiciousProse(next2.value)) {
            errors.push(`JS line ${next2.line}: unkeyed literal in ${tok.value}(...): "${next2.value.slice(0, 60)}".`);
          }
        }
        continue;
      }

      // 3) Flag direct string/template literals assigned to .textContent / .title
      if (tok.type === "ident" && CHROME_PROPS.has(tok.value) && prev?.value === "." && next?.value === "=") {
        if (next2 && (next2.type === "string" || next2.type === "template" || next2.type === "template_part")) {
          if (isSuspiciousProse(next2.value)) {
            errors.push(`JS line ${next2.line}: unkeyed literal assigned to .${tok.value}: "${next2.value.slice(0, 60)}".`);
          }
        }
        continue;
      }

      // 4) Flag direct string/template literals passed to .setAttribute("aria-label"|"title"|"placeholder", "...")
      if (
        tok.type === "ident" && tok.value === "setAttribute" && prev?.value === "." &&
        next?.value === "(" && next2?.type === "string" && CHROME_SET_ATTRS.has(next2.value) &&
        tokens[i + 3]?.value === ","
      ) {
        const valTok = tokens[i + 4];
        if (valTok && (valTok.type === "string" || valTok.type === "template" || valTok.type === "template_part") && isSuspiciousProse(valTok.value)) {
          errors.push(`JS line ${valTok.line}: unkeyed literal in setAttribute("${next2.value}", ...): "${valTok.value.slice(0, 60)}".`);
        }
      }
    }
  }

  return errors;
}

export function checkLocaleCoverage({ rootDir = DEFAULT_ROOT } = {}) {
  const i18n = loadI18nModule(rootDir);
  const enDict = i18n.PACKS?.en?.strings || i18n.MESSAGES?.en || {};
  const packResult = checkPackParity(i18n);
  const html = readFileSync(join(rootDir, "public", "index.html"), "utf8");
  const htmlResult = scanHtml(html, enDict);
  const jsErrors = scanInlineScripts(htmlResult.scripts, enDict);

  const errors = [...packResult.errors, ...htmlResult.errors, ...jsErrors];
  return {
    ok: errors.length === 0,
    summary: packResult.summary,
    reviewPendingLocales: i18n.REVIEW_PENDING_LOCALES || [],
    errors,
  };
}

function main() {
  const result = checkLocaleCoverage();
  console.log("Locale coverage report (public/ui-i18n.js + public/index.html):");
  for (const [loc, info] of Object.entries(result.summary)) {
    const review = result.reviewPendingLocales.includes(loc) ? " [human review pending]" : "";
    console.log(
      `  ${loc}: ${info.total} keys, missing=${info.missing.length}, extra=${info.extra.length}, empty=${info.empty.length}, placeholderMismatches=${info.placeholderMismatches.length}${review}`,
    );
  }
  if (!result.ok) {
    console.error(`\nLocale coverage check FAILED (${result.errors.length} issue${result.errors.length === 1 ? "" : "s"}):`);
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log("Locale coverage check PASSED.");
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) main();
