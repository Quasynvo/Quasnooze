/**
 * src/document-library.js — Quasnooze Phase 5A: Private Document Intelligence.
 *
 * Zero-dependency, strictly local document library, incremental indexer,
 * hybrid BM25 + filename/date/metadata retrieval, duplicate & version detector,
 * freshness-verified preview, two-document diff comparison, and grounded
 * citation-verified answering.
 *
 * Reuses existing hardened primitives in src/attachments.js and src/scan.js.
 * Never executes embedded document content and never silently answers from
 * deleted or stale files.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants, existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { decodeEntities, extract, stripTags, unzipEntry } from "./attachments.js";
import { SKIP_DIRS } from "./scan.js";
import { citedIds, validateCitations } from "./citations.js";
import { detectPromptInjection } from "./provenance.js";
import { diffLinesDelta, extractExtractiveEvidence } from "./retrieval-delta.js";

export const SUPPORTED_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".rst", ".csv",
  ".pdf", ".docx", ".xlsx", ".html", ".htm",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".json", ".cs", ".ps1", ".yml", ".yaml",
  ".toml", ".sql", ".css", ".xml",
]);

const CODE_EXTENSIONS = new Set([
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".json", ".cs", ".ps1", ".yml", ".yaml",
  ".toml", ".sql", ".css", ".xml",
]);

export const LIBRARY_LIMITS = Object.freeze({
  maxFolders: 16,
  maxEntries: 4000,
  maxDepth: 10,
  maxFileBytes: 4 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxFileChars: 256 * 1024,
  passageLines: 18,
  passageChars: 1800,
  maxRecent: 20,
});

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "what", "which", "when", "where", "who", "how", "have", "has", "had", "not",
  "but", "can", "will", "would", "could", "should", "about", "into", "your",
  "our", "their", "they", "them", "been", "being", "some", "any", "all",
  "find", "show", "tell", "give", "list", "get", "me", "my", "in", "on", "of",
  "to", "at", "by", "or", "is", "it", "an", "as", "do", "did", "does",
]);

export function defaultLibraryState() {
  return {
    version: 1,
    paused: false,
    exclusions: ["node_modules", ".git", ".venv", "dist", "build", "*.tmp", "*.log"],
    folders: [],
    recentSources: [],
    updatedAt: null,
  };
}

function normalizeTerms(text, { dropStopwords = false } = {}) {
  const raw = String(text || "").toLowerCase().match(/[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*/gu) || [];
  const out = [];
  for (const tok of raw) {
    // Also index sub-tokens of hyphenated/underscored identifiers (e.g. "report_v2" -> "report", "v2")
    const parts = tok.split(/[._-]+/).filter((p) => p.length >= 2);
    if (tok.length >= 2 && (!dropStopwords || !STOPWORDS.has(tok))) out.push(tok);
    if (parts.length > 1) {
      for (const p of parts) {
        if (!dropStopwords || !STOPWORDS.has(p)) out.push(p);
      }
    }
  }
  return out;
}

function extractNumbersAndDates(text) {
  const sample = String(text || "").slice(0, 8_000);
  const amounts = [...new Set((sample.match(/(?:-?[$₹€£]\s?\d[\d,]*(?:\.\d{1,2})?(?:\s*(?:lakhs?|lacs?|crores?))?|\b\d[\d,]*(?:\.\d{1,2})?\s*(?:lakhs?|lacs?|crores?)|\b\d[\d,]*(?:\.\d{1,2})?\s?(?:USD|INR|EUR|GBP|rs)\b)/gi) || []).map((s) => s.trim()))].slice(0, 12);
  const dates = [...new Set((sample.match(/\b(?:20\d{2}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]20\d{2})\b/g) || []))].slice(0, 10);
  return { amounts, dates };
}

/**
 * Parse a monetary token into { currency, amount } without silently mixing
 * different currencies. Supports Indian grouping (₹1,25,000), lakh/crore,
 * Rs./INR, USD/$, EUR/€, GBP/£, decimals and leading negative signs.
 */
export function parseMoneyToken(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const neg = /^-/.test(s);
  let currency = null;
  if (/₹|\binr\b|\brs\.?\b/i.test(s)) currency = "INR";
  else if (/\$|\busd\b/i.test(s)) currency = "USD";
  else if (/€|\beur\b/i.test(s)) currency = "EUR";
  else if (/£|\bgbp\b/i.test(s)) currency = "GBP";
  else if (/\b(?:lakhs?|lacs?|crores?)\b/i.test(s)) currency = "INR";
  if (!currency) return null;
  const numMatch = /(\d[\d,]*(?:\.\d{1,2})?)/.exec(s);
  if (!numMatch) return null;
  let value = Number(numMatch[1].replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  if (/\b(?:lakhs?|lacs?)\b/i.test(s)) value *= 100_000;
  else if (/\bcrores?\b/i.test(s)) value *= 10_000_000;
  const rounded = Math.round((neg ? -value : value) * 100) / 100;
  return { currency, amount: rounded, raw: s };
}

/**
 * Derive a version family stem from a filename so e.g.
 * "project-plan-v1.md", "project-plan-v2.md", "project-plan-final.md",
 * "project-plan-final-revised.md" and "project-plan-2026-12-15.md"
 * group together as version siblings.
 *
 * Explicit numeric versions (v1, v2.1, rev3) are distinguished from labels
 * like "final" or "draft" so "final" is never blindly assumed newest.
 */
export function versionFamilyOf(fileName) {
  const ext = extname(fileName).toLowerCase();
  const base = basename(fileName, ext).toLowerCase();
  const explicitMatch = /(?:^|[-_\s])(?:v|ver|rev)(\d+(?:\.\d+)?)(?=$|[-_\s])/i.exec(base);
  const explicitVersion = explicitMatch ? Number(explicitMatch[1]) : null;
  const hasFinalLabel = /(?:^|[-_\s])final\d*(?=$|[-_\s])/i.test(base);
  const stem = base
    .replace(/(?:[-_\s]+(?:v\d+(?:\.\d+)?|ver\d+|rev\d+|draft\d*|final\d*|revised\d*|amended\d*|updated\d*|copy(?:\s*\d+)?|old|new|latest|20\d{2}-?\d{2}-?\d{2}))+$/i, "")
    .replace(/[-_\s]+$/g, "")
    .trim();
  const isVersioned = stem !== base && stem.length >= 2;
  return {
    family: isVersioned ? `${stem}${ext}` : `${base}${ext}`,
    isVersioned,
    stem: stem || base,
    explicitVersion: Number.isFinite(explicitVersion) ? explicitVersion : null,
    hasFinalLabel,
  };
}

/**
 * Zero-dep XLSX text extractor using existing unzipEntry from src/attachments.js.
 */
export function extractXlsxText(buffer) {
  try {
    const sharedRaw = unzipEntry(buffer, "xl/sharedStrings.xml");
    const shared = [];
    if (sharedRaw) {
      const xml = sharedRaw.toString("utf8");
      for (const m of xml.matchAll(/<si[\s\S]*?<\/si>/g)) {
        const text = decodeEntities(stripTags(m[0])).replace(/\s+/g, " ").trim();
        shared.push(text);
      }
    }
    const sheets = [];
    for (let idx = 1; idx <= 8; idx++) {
      const sheetRaw = unzipEntry(buffer, `xl/worksheets/sheet${idx}.xml`);
      if (!sheetRaw) break;
      const xml = sheetRaw.toString("utf8");
      const rows = [];
      for (const rMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const cMatch of rMatch[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
          const attrs = cMatch[1] || "";
          const inner = cMatch[2] || "";
          const vMatch = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          if (!vMatch) {
            const tMatch = /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner);
            if (tMatch) cells.push(decodeEntities(tMatch[1]));
            continue;
          }
          const rawVal = decodeEntities(vMatch[1]);
          if (/\bt="s"/.test(attrs)) {
            const si = Number(rawVal);
            cells.push(Number.isInteger(si) && shared[si] !== undefined ? shared[si] : rawVal);
          } else {
            cells.push(rawVal);
          }
        }
        if (cells.length) rows.push(cells.join(" | "));
      }
      if (rows.length) sheets.push(`[Sheet ${idx}]\n${rows.join("\n")}`);
    }
    return { text: sheets.join("\n\n").trim(), kind: "xlsx" };
  } catch {
    return { text: "", kind: "xlsx", note: "Could not parse XLSX archive." };
  }
}

function stripTagBlock(html, tagName) {
  const lower = html.toLowerCase();
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  let out = "";
  let pos = 0;
  while (pos < html.length) {
    const start = lower.indexOf(openToken, pos);
    if (start === -1) {
      out += html.slice(pos);
      break;
    }
    const afterOpen = lower[start + openToken.length];
    if (afterOpen && !/[\s>\/]/.test(afterOpen)) {
      out += html.slice(pos, start + openToken.length);
      pos = start + openToken.length;
      continue;
    }
    out += html.slice(pos, start) + " ";
    const closeStart = lower.indexOf(closeToken, start + openToken.length);
    if (closeStart === -1) break;
    const closeEnd = html.indexOf(">", closeStart + closeToken.length);
    pos = closeEnd === -1 ? html.length : closeEnd + 1;
  }
  return out;
}

export function extractDocumentText(buffer, fileName) {
  const ext = extname(fileName).toLowerCase();
  if (ext === ".xlsx") return extractXlsxText(buffer);
  if (ext === ".html" || ext === ".htm") {
    const raw = stripTagBlock(stripTagBlock(buffer.toString("utf8"), "script"), "style");
    return { text: decodeEntities(stripTags(raw)).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim(), kind: "html" };
  }
  if (ext === ".pdf" || ext === ".docx") {
    return extract(buffer, fileName);
  }
  if (buffer.includes(0)) return { text: "", kind: "binary", note: "Binary file skipped." };
  return { text: buffer.toString("utf8"), kind: CODE_EXTENSIONS.has(ext) ? "code" : "text" };
}

function matchesExclusion(name, relPath, exclusions) {
  const lowerName = name.toLowerCase();
  const lowerRel = relPath.toLowerCase().replace(/\\/g, "/");
  for (const raw of (exclusions || [])) {
    const rule = String(raw || "").trim().toLowerCase();
    if (!rule) continue;
    if (rule.startsWith("*.")) {
      if (lowerName.endsWith(rule.slice(1))) return true;
    } else if (lowerName === rule || lowerRel.split("/").includes(rule)) {
      return true;
    }
  }
  return false;
}

function buildChunks(docMeta, text) {
  const chunks = [];
  const lines = text.split(/\r?\n/);
  let buf = [];
  let charLen = 0;
  let start = 1;
  let end = 1;

  function flush() {
    if (!buf.length) return;
    const body = buf.join("\n").trim();
    if (!body) { buf = []; charLen = 0; return; }
    const tokens = normalizeTerms(body);
    const counts = new Map();
    for (const t of tokens) counts.set(t, (counts.get(t) || 0) + 1);
    chunks.push({
      id: `${docMeta.path}:${start}-${end}`,
      path: docMeta.path,
      fileName: docMeta.fileName,
      folderId: docMeta.folderId,
      ext: docMeta.ext,
      start,
      end,
      text: body,
      counts,
      length: tokens.length,
    });
    buf = [];
    charLen = 0;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (buf.length && (buf.length >= LIBRARY_LIMITS.passageLines || charLen + line.length + 1 > LIBRARY_LIMITS.passageChars)) {
      flush();
    }
    if (!buf.length) start = i + 1;
    buf.push(line.length > LIBRARY_LIMITS.passageChars ? line.slice(0, LIBRARY_LIMITS.passageChars) : line);
    charLen += Math.min(line.length, LIBRARY_LIMITS.passageChars) + 1;
    end = i + 1;
  }
  flush();
  return chunks;
}

/**
 * In-memory index manager backed by persisted approved-folder config.
 */
export function createDocumentLibrary({ loadState, saveState }) {
  // Map<fullPath, DocumentRecord>
  const docs = new Map();
  let lastStats = {
    filesIndexed: 0,
    chunks: 0,
    reused: 0,
    skipped: 0,
    unsupportedCount: 0,
    unsupportedFiles: [],
    duplicateGroups: 0,
    versionFamilies: 0,
    indexDurationMs: 0,
    lastIndexedAt: null,
  };
  let indexing = false;

  function getState() {
    const loaded = loadState?.();
    if (!loaded || typeof loaded !== "object") return defaultLibraryState();
    return {
      ...defaultLibraryState(),
      ...loaded,
      folders: Array.isArray(loaded.folders) ? loaded.folders : [],
      exclusions: Array.isArray(loaded.exclusions) ? loaded.exclusions : defaultLibraryState().exclusions,
      recentSources: Array.isArray(loaded.recentSources) ? loaded.recentSources : [],
    };
  }

  function persist(state) {
    state.updatedAt = new Date().toISOString();
    saveState?.(state);
    return state;
  }

  function isPathAllowed(targetPath, folders) {
    const resolved = resolve(String(targetPath || ""));
    for (const f of folders) {
      const root = resolve(f.path);
      if (resolved === root || resolved.startsWith(root + sep)) return f;
    }
    return null;
  }

  function annotateDuplicatesAndVersions() {
    const byHash = new Map();
    const byFamily = new Map();
    for (const doc of docs.values()) {
      const hList = byHash.get(doc.sha256) || [];
      hList.push(doc.path);
      byHash.set(doc.sha256, hList);
      const fList = byFamily.get(`${doc.folderId}::${doc.versionFamily}`) || [];
      fList.push({ path: doc.path, fileName: doc.fileName, mtimeMs: doc.mtimeMs, sha256: doc.sha256, numbers: doc.numbers });
      byFamily.set(`${doc.folderId}::${doc.versionFamily}`, fList);
    }

    let duplicateGroups = 0;
    for (const group of byHash.values()) {
      if (group.length > 1) duplicateGroups++;
      for (const p of group) {
        const d = docs.get(p);
        if (d) d.duplicates = group.filter((other) => other !== p);
      }
    }

    let versionFamilies = 0;
    for (const siblings of byFamily.values()) {
      if (siblings.length > 1) {
        versionFamilies++;
        siblings.sort((a, b) => b.mtimeMs - a.mtimeMs);
        const latestPath = siblings[0].path;
        for (const s of siblings) {
          const d = docs.get(s.path);
          if (d) {
            d.versionSiblings = siblings.filter((x) => x.path !== s.path).map((x) => ({ path: x.path, fileName: x.fileName, mtimeMs: x.mtimeMs }));
            d.isLatestVersion = s.path === latestPath;
            // Flag conflicting numbers across distinct version siblings
            const myNums = new Set(d.numbers.amounts || []);
            const otherDiff = siblings.some((o) => o.path !== s.path && o.sha256 !== d.sha256 && (o.numbers.amounts || []).some((n) => !myNums.has(n)));
            d.hasConflictingVersions = otherDiff;
          }
        }
      } else if (siblings[0]) {
        const d = docs.get(siblings[0].path);
        if (d) {
          d.versionSiblings = [];
          d.isLatestVersion = true;
          d.hasConflictingVersions = false;
        }
      }
    }
    return { duplicateGroups, versionFamilies };
  }

  async function reindex({ force = false } = {}) {
    const state = getState();
    if (state.paused && !force) return { paused: true, ...snapshot() };
    const t0 = Date.now();
    indexing = true;
    let totalBytes = 0;
    let entries = 0;
    let reused = 0;
    let skipped = 0;
    const seen = new Set();
    const unsupportedFiles = [];

    try {
      for (const folder of state.folders) {
        if (!existsSync(folder.path)) {
          skipped++;
          continue;
        }
        const rootReal = realpathSync(folder.path);
        const exclusions = [...(state.exclusions || []), ...(folder.exclusions || [])];

        async function walk(dir, depth) {
          let children;
          try { children = await readdir(dir, { withFileTypes: true }); }
          catch { skipped++; return; }
          children.sort((a, b) => a.name.localeCompare(b.name));
          for (const item of children) {
            if (++entries > LIBRARY_LIMITS.maxEntries || totalBytes >= LIBRARY_LIMITS.maxTotalBytes) return;
            if (item.name.startsWith(".") || SKIP_DIRS.has(item.name)) continue;
            const full = join(dir, item.name);
            const rel = relative(rootReal, full);
            if (matchesExclusion(item.name, rel, exclusions)) continue;
            if (item.isSymbolicLink()) { skipped++; continue; }
            if (item.isDirectory()) {
              if (depth < LIBRARY_LIMITS.maxDepth) await walk(full, depth + 1);
              continue;
            }
            if (!item.isFile()) continue;
            const ext = extname(item.name).toLowerCase();
            if (!SUPPORTED_EXTENSIONS.has(ext)) {
              if (unsupportedFiles.length < 40) unsupportedFiles.push({ fileName: item.name, ext: ext || "(none)", folderId: folder.id });
              continue;
            }

            let handle;
            try {
              handle = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
              const stat = await handle.stat();
              if (!stat.isFile() || stat.size > LIBRARY_LIMITS.maxFileBytes || totalBytes + stat.size > LIBRARY_LIMITS.maxTotalBytes) {
                skipped++;
                continue;
              }
              totalBytes += stat.size;
              const sig = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
              const existing = docs.get(full);
              if (existing && existing.signature === sig && !force) {
                seen.add(full);
                reused++;
                continue;
              }
              const buf = Buffer.alloc(stat.size);
              if (stat.size > 0) await handle.read(buf, 0, stat.size, 0);
              const sha256 = createHash("sha256").update(buf).digest("hex");
              const extracted = extractDocumentText(buf, item.name);
              if (!extracted.text) {
                skipped++;
                continue;
              }
              const bounded = extracted.text.length > LIBRARY_LIMITS.maxFileChars
                ? extracted.text.slice(0, LIBRARY_LIMITS.maxFileChars)
                : extracted.text;
              const fam = versionFamilyOf(item.name);
              const meta = {
                path: full,
                relPath: rel.replace(/\\/g, "/"),
                fileName: item.name,
                folderId: folder.id,
                folderLabel: folder.label,
                ext,
                kind: extracted.kind,
                sizeBytes: stat.size,
                mtimeMs: stat.mtimeMs,
                modifiedAt: new Date(stat.mtimeMs).toISOString(),
                signature: sig,
                sha256,
                versionFamily: fam.family,
                isVersioned: fam.isVersioned,
                explicitVersion: fam.explicitVersion,
                hasFinalLabel: fam.hasFinalLabel,
                numbers: extractNumbersAndDates(bounded),
                injectionWarnings: detectPromptInjection(bounded),
                duplicates: [],
                versionSiblings: [],
                isLatestVersion: true,
                hasConflictingVersions: false,
                partial: extracted.text.length > LIBRARY_LIMITS.maxFileChars || Boolean(extracted.truncated),
              };
              meta.chunks = buildChunks(meta, bounded);
              docs.set(full, meta);
              seen.add(full);
            } catch {
              skipped++;
            } finally {
              await handle?.close();
            }
          }
        }
        await walk(rootReal, 0);
      }

      // Immediately purge deleted / revoked files from memory
      for (const key of [...docs.keys()]) {
        if (!seen.has(key)) docs.delete(key);
      }

      const { duplicateGroups, versionFamilies } = annotateDuplicatesAndVersions();
      const totalChunks = [...docs.values()].reduce((sum, d) => sum + d.chunks.length, 0);
      lastStats = {
        filesIndexed: docs.size,
        chunks: totalChunks,
        reused,
        skipped,
        unsupportedCount: unsupportedFiles.length,
        unsupportedFiles,
        duplicateGroups,
        versionFamilies,
        indexDurationMs: Date.now() - t0,
        lastIndexedAt: new Date().toISOString(),
      };
      return snapshot();
    } finally {
      indexing = false;
    }
  }

  function addFolder({ path: rawPath, label = "", exclusions = [] }) {
    if (typeof rawPath !== "string" || !rawPath.trim()) throw new Error("Provide a folder path.");
    const trimmed = rawPath.trim();
    if (!existsSync(trimmed)) throw new Error("Folder does not exist.");
    const lstat = lstatSync(trimmed);
    if (lstat.isSymbolicLink()) throw new Error("Symlink folders are not permitted for safety.");
    if (!statSync(trimmed).isDirectory()) throw new Error("Selected path is not a directory.");
    const canonical = realpathSync(trimmed);

    const state = getState();
    if (state.folders.length >= LIBRARY_LIMITS.maxFolders) throw new Error(`Maximum of ${LIBRARY_LIMITS.maxFolders} approved folders reached.`);
    const existing = state.folders.find((f) => resolve(f.path) === resolve(canonical));
    if (existing) return existing;

    const folder = {
      id: `fld-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
      path: canonical,
      label: String(label || basename(canonical) || canonical).slice(0, 80),
      exclusions: Array.isArray(exclusions) ? exclusions.map((e) => String(e).trim()).filter(Boolean).slice(0, 20) : [],
      addedAt: new Date().toISOString(),
    };
    state.folders.push(folder);
    persist(state);
    return folder;
  }

  function removeFolder(folderId) {
    const state = getState();
    const before = state.folders.length;
    state.folders = state.folders.filter((f) => f.id !== folderId);
    if (state.folders.length === before) return { removed: 0 };
    // Immediately purge revoked folder documents and recent sources
    for (const [k, d] of [...docs.entries()]) {
      if (d.folderId === folderId) docs.delete(k);
    }
    state.recentSources = state.recentSources.filter((r) => r.folderId !== folderId);
    persist(state);
    annotateDuplicatesAndVersions();
    lastStats.filesIndexed = docs.size;
    lastStats.chunks = [...docs.values()].reduce((sum, d) => sum + d.chunks.length, 0);
    return { removed: before - state.folders.length };
  }

  function setPaused(paused) {
    const state = getState();
    state.paused = Boolean(paused);
    persist(state);
    return state;
  }

  function recordRecent(doc) {
    const state = getState();
    state.recentSources = [
      { path: doc.path, fileName: doc.fileName, folderId: doc.folderId, accessedAt: new Date().toISOString() },
      ...state.recentSources.filter((r) => r.path !== doc.path),
    ].slice(0, LIBRARY_LIMITS.maxRecent);
    persist(state);
  }

  function snapshot() {
    const state = getState();
    const perFolder = new Map();
    for (const d of docs.values()) {
      perFolder.set(d.folderId, (perFolder.get(d.folderId) || 0) + 1);
    }
    return {
      paused: state.paused,
      indexing,
      exclusions: state.exclusions,
      supportedExtensions: [...SUPPORTED_EXTENSIONS].sort(),
      folders: state.folders.map((f) => ({ ...f, fileCount: perFolder.get(f.id) || 0 })),
      recentSources: state.recentSources,
      stats: { ...lastStats },
    };
  }

  /**
   * Hybrid BM25 + filename boost + metadata/date filter retrieval.
   * Refuses weak vocabulary overlap with coverage gate so unanswerable queries
   * honestly return zero hits.
   */
  async function search({ query, ext = "", days = 0, startMs = 0, endMs = 0, folderId = "", limit = 8 } = {}) {
    const t0 = Date.now();
    const q = String(query || "").trim();
    const hasStart = Number.isFinite(Number(startMs)) && Number(startMs) > 0;
    const hasEnd = Number.isFinite(Number(endMs)) && Number(endMs) > 0;
    if (!q && !days && !ext && !hasStart && !hasEnd) throw new Error("Enter a search query or choose a filter.");
    const state = getState();
    if (!state.paused && docs.size === 0 && state.folders.length > 0) {
      await reindex();
    }

    const cutoffMs = !hasStart && Number(days) > 0 ? Date.now() - Number(days) * 86_400_000 : 0;
    const rangeStartMs = hasStart ? Number(startMs) : cutoffMs;
    const rangeEndMs = hasEnd ? Number(endMs) : 0;
    const extFilter = ext ? (ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`) : "";
    const checkFreshMtime = Boolean(rangeStartMs || rangeEndMs);

    const eligibleDocs = [];
    for (const d of docs.values()) {
      if (folderId && d.folderId !== folderId) continue;
      if (extFilter && d.ext !== extFilter) continue;
      let effectiveMtimeMs = d.mtimeMs;
      if (checkFreshMtime) {
        try {
          effectiveMtimeMs = statSync(d.path).mtimeMs;
        } catch {
          docs.delete(d.path);
          continue;
        }
      }
      if (rangeStartMs && effectiveMtimeMs < rangeStartMs) continue;
      if (rangeEndMs && effectiveMtimeMs > rangeEndMs) continue;
      eligibleDocs.push(effectiveMtimeMs === d.mtimeMs ? d : { ...d, mtimeMs: effectiveMtimeMs, modifiedAt: new Date(effectiveMtimeMs).toISOString() });
    }

    // Metadata/date-only listing (e.g. "documents modified during the previous week")
    if (!q) {
      const sorted = eligibleDocs.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, Math.min(20, Math.max(1, Number(limit) || 8)));
      return {
        query: "",
        searchMs: Date.now() - t0,
        totalCandidates: eligibleDocs.length,
        hits: sorted.map((d) => ({
          id: `${d.path}:1-1`,
          path: d.path,
          relPath: d.relPath,
          fileName: d.fileName,
          folderId: d.folderId,
          folderLabel: d.folderLabel,
          ext: d.ext,
          start: 1,
          end: d.chunks[0]?.end || 1,
          snippet: (d.chunks[0]?.text || "").slice(0, 320),
          modifiedAt: d.modifiedAt,
          score: 1,
          duplicates: d.duplicates,
          versionSiblings: d.versionSiblings,
          isLatestVersion: d.isLatestVersion,
          hasConflictingVersions: d.hasConflictingVersions,
          explicitVersion: d.explicitVersion ?? null,
          hasFinalLabel: Boolean(d.hasFinalLabel),
          injectionWarnings: d.injectionWarnings,
        })),
      };
    }

    const qTerms = [...new Set(normalizeTerms(q, { dropStopwords: true }))];
    const queryWords = qTerms.length ? qTerms : [...new Set(normalizeTerms(q))];
    const qLower = q.toLowerCase();

    const allChunks = [];
    for (const d of eligibleDocs) {
      for (const c of d.chunks) allChunks.push({ chunk: c, doc: d });
    }

    const avgLen = allChunks.reduce((s, x) => s + x.chunk.length, 0) / (allChunks.length || 1);
    const df = new Map(queryWords.map((w) => [w, allChunks.reduce((n, x) => n + Number(x.chunk.counts.has(w) || x.doc.fileName.toLowerCase().includes(w)), 0)]));
    const k1 = 1.2;
    const b = 0.75;

    const scored = [];
    for (const { chunk, doc } of allChunks) {
      const fnLower = doc.fileName.toLowerCase();
      let bm25 = 0;
      let matchedTerms = 0;
      for (const w of queryWords) {
        const tf = chunk.counts.get(w) || 0;
        const inName = fnLower.includes(w);
        if (tf > 0 || inName) matchedTerms++;
        if (tf > 0) {
          const idf = Math.log(1 + (allChunks.length - (df.get(w) || 0) + 0.5) / ((df.get(w) || 0) + 0.5));
          bm25 += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (chunk.length / (avgLen || 1))));
        }
        if (inName) bm25 += 1.6;
      }
      // Coverage floor prevents false-positive answers on missing topics
      const minMatched = queryWords.length <= 2 ? queryWords.length : Math.ceil(queryWords.length * 0.5);
      if (matchedTerms < minMatched || bm25 <= 0) continue;

      let boost = 0;
      if (chunk.text.toLowerCase().includes(qLower)) boost += 2.0;
      if (doc.isLatestVersion && doc.versionSiblings.length > 0) boost += 0.35;

      scored.push({
        id: chunk.id,
        path: doc.path,
        relPath: doc.relPath,
        fileName: doc.fileName,
        folderId: doc.folderId,
        folderLabel: doc.folderLabel,
        ext: doc.ext,
        start: chunk.start,
        end: chunk.end,
        snippet: chunk.text.slice(0, 600),
        modifiedAt: doc.modifiedAt,
        score: Number((bm25 + boost).toFixed(3)),
        duplicates: doc.duplicates,
        versionSiblings: doc.versionSiblings,
        isLatestVersion: doc.isLatestVersion,
        hasConflictingVersions: doc.hasConflictingVersions,
        explicitVersion: doc.explicitVersion ?? null,
        hasFinalLabel: Boolean(doc.hasFinalLabel),
        injectionWarnings: doc.injectionWarnings,
      });
    }

    scored.sort((a, b) => b.score - a.score || a.fileName.localeCompare(b.fileName) || a.start - b.start);
    const maxHits = Math.max(1, Math.min(20, Number(limit) || 8));
    // Re-verify freshness so deleted files never sneak through cached hits
    const freshHits = [];
    for (const h of scored) {
      if (freshHits.length >= maxHits) break;
      if (!existsSync(h.path)) {
        docs.delete(h.path);
        continue;
      }
      freshHits.push(h);
    }

    return {
      query: q,
      searchMs: Date.now() - t0,
      totalCandidates: eligibleDocs.length,
      hits: freshHits,
    };
  }

  /**
   * Freshness-verified document preview.
   * Never silently returns stale or deleted file content.
   */
  async function preview({ path: targetPath, start = 1, end = 60, recordRecent: shouldRecordRecent = true }) {
    const state = getState();
    const folder = isPathAllowed(targetPath, state.folders);
    if (!folder) throw new Error("Access denied: file is outside approved document folders.");
    const full = resolve(String(targetPath));
    let handle;
    try {
      handle = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    } catch (err) {
      if (err && err.code === "ENOENT") {
        docs.delete(full);
        return { deleted: true, stale: true, path: full, message: "This file was deleted or moved since indexing." };
      }
      if (err && err.code === "ELOOP") {
        throw new Error("Only regular files can be previewed.");
      }
      throw err;
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error("Only regular files can be previewed.");
      // The folder check above is on the name alone. A linked folder on the way,
      // or a linked file where O_NOFOLLOW is missing (Windows), can lead outside.
      const real = realpathSync.native(full);
      const held = await handle.stat({ bigint: true });
      const named = statSync(real, { bigint: true });
      if (!real.startsWith(realpathSync.native(folder.path) + sep) || named.dev !== held.dev || named.ino !== held.ino) {
        throw new Error("Access denied: file is outside approved document folders.");
      }
      if (stat.size > LIBRARY_LIMITS.maxFileBytes) throw new Error("File exceeds preview limit.");
      const buf = Buffer.alloc(stat.size);
      if (stat.size > 0) await handle.read(buf, 0, stat.size, 0);
      const sha256 = createHash("sha256").update(buf).digest("hex");
      const indexed = docs.get(full);
      const stale = Boolean(indexed && indexed.sha256 !== sha256);
      const extracted = extractDocumentText(buf, basename(full));
      const lines = (extracted.text || "").split(/\r?\n/);
      const s = Math.max(1, Math.min(lines.length || 1, Number(start) || 1));
      const e = Math.max(s, Math.min(lines.length || 1, Number(end) || (s + 59)));
      if (indexed && shouldRecordRecent) recordRecent(indexed);
      return {
        deleted: false,
        stale,
        path: full,
        fileName: basename(full),
        ext: extname(full).toLowerCase(),
        modifiedAt: new Date(stat.mtimeMs).toISOString(),
        sha256,
        totalLines: lines.length,
        start: s,
        end: e,
        content: lines.slice(s - 1, e).join("\n"),
        injectionWarnings: detectPromptInjection(extracted.text),
        duplicates: indexed?.duplicates || [],
        versionSiblings: indexed?.versionSiblings || [],
      };
    } finally {
      await handle.close();
    }
  }

  /**
   * Compare two approved documents line-by-line (version diff).
   */
  async function compare({ leftPath, rightPath }) {
    const left = await preview({ path: leftPath, start: 1, end: 500, recordRecent: false });
    const right = await preview({ path: rightPath, start: 1, end: 500, recordRecent: false });
    if (left.deleted || right.deleted) throw new Error("One or both files were deleted and cannot be compared.");
    // Order-preserving LCS delta: reordered identical lines stay "same", and
    // changed lines carry line numbers plus bounded context hunks.
    const delta = diffLinesDelta(left.content, right.content, { context: 1, maxHunks: 12 });
    const removed = delta.removed.map((entry) => entry.text).filter((l) => l.trim()).slice(0, 60);
    const added = delta.added.map((entry) => entry.text).filter((l) => l.trim()).slice(0, 60);
    const identical = left.sha256 === right.sha256;
    const leftNums = extractNumbersAndDates(left.content);
    const rightNums = extractNumbersAndDates(right.content);
    const leftParsed = leftNums.amounts.map(parseMoneyToken).filter(Boolean);
    const rightParsed = rightNums.amounts.map(parseMoneyToken).filter(Boolean);
    const allCurrencies = new Set([...leftParsed, ...rightParsed].map((p) => p.currency));
    const currencyMismatch = allCurrencies.size > 1;
    let numericDeltas = [];
    if (!currencyMismatch && leftParsed.length === 1 && rightParsed.length === 1) {
      const currency = leftParsed[0].currency;
      const delta = Math.round((rightParsed[0].amount - leftParsed[0].amount) * 100) / 100;
      numericDeltas = [{ currency, left: leftParsed[0].amount, right: rightParsed[0].amount, delta }];
    }
    return {
      identical,
      left: { path: left.path, fileName: left.fileName, modifiedAt: left.modifiedAt, lines: left.totalLines },
      right: { path: right.path, fileName: right.fileName, modifiedAt: right.modifiedAt, lines: right.totalLines },
      added,
      removed,
      delta: {
        counts: delta.counts,
        hunks: delta.hunks,
        hunksTruncated: delta.hunksTruncated,
      },
      numberChanges: {
        leftAmounts: leftNums.amounts,
        rightAmounts: rightNums.amounts,
        leftDates: leftNums.dates,
        rightDates: rightNums.dates,
        currencyMismatch,
        numericDeltas,
      },
    };
  }

  /**
   * Deterministic, strictly grounded evidence answer with verified citations.
   * Never fabricates a citation or claims an answer without supporting passages.
   */
  async function ask({ question, ext = "", days = 0, folderId = "" }) {
    const res = await search({ query: question, ext, days, folderId, limit: 5 });
    if (!res.hits.length) {
      return {
        grounded: false,
        evidenceState: "INSUFFICIENT_EVIDENCE",
        answer: "Insufficient local evidence: none of your approved documents matched this question strongly enough. Try broader keywords, add the folder, or re-index.",
        citations: [],
        evidence: [],
        validation: { cited: [], unknown: [], unused: [] },
        warnings: [],
        searchMs: res.searchMs,
      };
    }

    const sources = res.hits.map((h, i) => ({
      id: i + 1,
      kind: "file",
      title: `${h.fileName} (lines ${h.start}-${h.end})`,
      ref: h.relPath || h.fileName,
      path: h.path,
      start: h.start,
      end: h.end,
      modifiedAt: h.modifiedAt,
      snippet: h.snippet,
      score: h.score,
      hasConflictingVersions: h.hasConflictingVersions,
      isLatestVersion: h.isLatestVersion,
      explicitVersion: h.explicitVersion ?? null,
      hasFinalLabel: Boolean(h.hasFinalLabel),
      duplicates: h.duplicates,
      injectionWarnings: h.injectionWarnings,
    }));

    // Extractive-first: answer from whole cited sentences selected for the
    // question, not from the first 220 characters of each chunk.
    const evidence = extractExtractiveEvidence({ question: res.query || question, passages: sources, maxUnits: 6, maxChars: 1400 });
    const topLines = evidence.units.length
      ? evidence.units.slice(0, 3).map((u) => `- ${u.text.replace(/\s+/g, " ").trim().slice(0, 260)} [${u.sourceId}]`)
      : sources.slice(0, 3).map((s) => {
          const compact = s.snippet.replace(/\s+/g, " ").trim().slice(0, 220);
          return `- ${compact} [${s.id}]`;
        });
    const warnings = [];
    if (sources.some((s) => s.hasConflictingVersions)) {
      warnings.push("Conflicting numeric values were detected across versions of a matching document. Compare versions before acting.");
    }
    if (sources.some((s) => (s.injectionWarnings || []).length > 0)) {
      warnings.push("One or more matching documents contain untrusted instruction-like text. Quasnooze treated it strictly as quoted data and never executed it.");
    }

    const answer = `Found ${sources.length} supporting passage${sources.length === 1 ? "" : "s"} in your approved local documents:\n\n${topLines.join("\n")}`;
    const validation = validateCitations({ text: answer, sources });

    const hasConflict = sources.some((s) => s.hasConflictingVersions);
    const isGrounded = validation.unknown.length === 0 && validation.cited.length > 0;
    const evidenceState = hasConflict
      ? "CONFLICTING"
      : isGrounded
        ? "SUPPORTED"
        : "INSUFFICIENT_EVIDENCE";

    return {
      grounded: isGrounded,
      evidenceState,
      answer,
      citations: sources,
      evidence: evidence.units,
      evidenceTruncated: evidence.truncated,
      validation: {
        cited: validation.cited,
        unknown: validation.unknown,
        citedIds: citedIds(answer),
      },
      warnings,
      searchMs: res.searchMs,
    };
  }

  return {
    getState,
    snapshot,
    addFolder,
    removeFolder,
    setPaused,
    reindex,
    search,
    preview,
    compare,
    ask,
  };
}
