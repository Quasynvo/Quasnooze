/**
 * src/file-organizer.js — Quasnooze Phase 5B: Reversible Intelligent File Organization.
 *
 * Zero-dependency, preview-first, journaled, integrity-verified file organization
 * integrated with the existing file-action journal (src/store.js), boundary guards
 * (src/path-containment.js), and Private Document Intelligence (src/document-library.js).
 *
 * Guarantees:
 *   - Never modifies OS folders, application installations, or unapproved locations.
 *   - Never infers delete permission from "organize" or "clean" requests.
 *   - Never silently overwrites existing files.
 *   - Never executes a different plan from the one the user explicitly approved.
 *   - Never destroys or overwrites newer user edits during undo.
 *   - Never automatically repeats uncertain operations after crash/restart.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { readdir, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, parse, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { SKIP_DIRS } from "./scan.js";
import { isProtectedPath, isSensitiveEnvFile, isWithin } from "./path-containment.js";
import { versionFamilyOf } from "./document-library.js";
import { appendFileJournal, loadFileJournal, updateFileJournalEntry } from "./store.js";

export const ORGANIZE_LIMITS = Object.freeze({
  maxFolders: 16,
  maxFiles: 25_000,
  maxDepth: 10,
  maxBatches: 100,
  concurrency: 4,
  hashConcurrency: 4,
});

export const STRATEGIES = Object.freeze([
  { id: "category", label: "File category", description: "Group into Documents, Images, Videos, Spreadsheets, Invoices, Certificates, Source Code, etc." },
  { id: "extension", label: "File extension", description: "Group into folders by extension (PDF, DOCX, PNG, ...)." },
  { id: "year_month", label: "Year and month", description: "Group by last modified year and month (2026/2026-12)." },
  { id: "modified_date", label: "Modification date", description: "Group by last modified date (YYYY-MM-DD)." },
  { id: "created_date", label: "Creation date", description: "Group by creation date (YYYY-MM-DD)." },
  { id: "project", label: "Project name", description: "Group project files by detected project prefix or folder hint." },
  { id: "document_category", label: "Document category", description: "Separate invoices, receipts, certificates, resumes, contracts, and general documents." },
  { id: "rename_pattern", label: "Consistent naming pattern", description: "Rename selected files using a pattern such as {date}_{category}_{index}." },
  { id: "custom_template", label: "Custom folder template", description: "Organize using a custom relative template like {year}/{category}/{ext}." },
]);

export const CATEGORIES = Object.freeze([
  "Documents",
  "Images",
  "Videos",
  "Audio",
  "Archives",
  "Source Code",
  "Spreadsheets",
  "Presentations",
  "Invoices",
  "Receipts",
  "Certificates",
  "Needs Review",
  "Other",
]);

const EXT_CATEGORY = new Map([
  // Documents
  [".pdf", "Documents"], [".doc", "Documents"], [".docx", "Documents"], [".odt", "Documents"],
  [".rtf", "Documents"], [".txt", "Documents"], [".md", "Documents"], [".markdown", "Documents"],
  [".rst", "Documents"], [".epub", "Documents"],
  // Spreadsheets
  [".xls", "Spreadsheets"], [".xlsx", "Spreadsheets"], [".ods", "Spreadsheets"], [".csv", "Spreadsheets"], [".tsv", "Spreadsheets"],
  // Presentations
  [".ppt", "Presentations"], [".pptx", "Presentations"], [".odp", "Presentations"], [".key", "Presentations"],
  // Images
  [".png", "Images"], [".jpg", "Images"], [".jpeg", "Images"], [".webp", "Images"], [".gif", "Images"],
  [".bmp", "Images"], [".svg", "Images"], [".tif", "Images"], [".tiff", "Images"], [".ico", "Images"], [".heic", "Images"],
  // Videos
  [".mp4", "Videos"], [".mkv", "Videos"], [".avi", "Videos"], [".mov", "Videos"], [".webm", "Videos"], [".wmv", "Videos"], [".flv", "Videos"],
  // Audio
  [".mp3", "Audio"], [".wav", "Audio"], [".flac", "Audio"], [".aac", "Audio"], [".ogg", "Audio"], [".m4a", "Audio"], [".opus", "Audio"],
  // Archives
  [".zip", "Archives"], [".7z", "Archives"], [".tar", "Archives"], [".gz", "Archives"], [".bz2", "Archives"], [".xz", "Archives"], [".rar", "Archives"],
  // Source Code
  [".js", "Source Code"], [".mjs", "Source Code"], [".cjs", "Source Code"], [".ts", "Source Code"], [".tsx", "Source Code"],
  [".jsx", "Source Code"], [".py", "Source Code"], [".cs", "Source Code"], [".java", "Source Code"], [".go", "Source Code"],
  [".rs", "Source Code"], [".c", "Source Code"], [".cpp", "Source Code"], [".h", "Source Code"], [".html", "Source Code"],
  [".htm", "Source Code"], [".css", "Source Code"], [".json", "Source Code"], [".xml", "Source Code"], [".yaml", "Source Code"],
  [".yml", "Source Code"], [".toml", "Source Code"], [".sql", "Source Code"], [".ps1", "Source Code"], [".sh", "Source Code"],
]);

const DOC_KEYWORD_RULES = [
  { category: "Invoices", label: "Invoices", re: /\b(invoice|inv[-_ ]?\d+|billing|tax[-_ ]?invoice|gst[-_ ]?bill)\b/i },
  { category: "Receipts", label: "Receipts", re: /\b(receipt|rcpt|payment[-_ ]?confirm|order[-_ ]?summary)\b/i },
  { category: "Certificates", label: "Certificates", re: /\b(certificate|cert[-_ ]?\d+|diploma|degree|transcript|completion[-_ ]?cert)\b/i },
  { category: "Documents", label: "Resumes", re: /\b(resume|cv|curriculum[-_ ]?vitae)\b/i },
  { category: "Documents", label: "Contracts", re: /\b(contract|agreement|nda|memorandum|msa|offer[-_ ]?letter)\b/i },
];

const FORBIDDEN_SYSTEM_PREFIXES_POSIX = [
  "/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/dev", "/proc", "/sys",
  "/System", "/Library", "/Applications", "/private/etc",
];

const FORBIDDEN_SYSTEM_NAMES_WIN = new Set([
  "windows", "program files", "program files (x86)", "programdata", "system volume information", "$recycle.bin",
]);

function isSystemOrForbiddenFolder(fullPath, { home = homedir() } = {}) {
  const canonical = resolve(fullPath);
  const parsed = parse(canonical);
  if (canonical === parsed.root) {
    return "Cannot approve a filesystem root drive.";
  }
  if (isProtectedPath(canonical, { home }) || isSensitiveEnvFile(canonical)) {
    return "Cannot approve credential or secret directories.";
  }
  if (sep === "/") {
    for (const p of FORBIDDEN_SYSTEM_PREFIXES_POSIX) {
      if (canonical === p || canonical.startsWith(p + "/")) {
        return `Cannot approve operating system directory (${p}).`;
      }
    }
  } else {
    const parts = canonical.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
    if (parts.length && FORBIDDEN_SYSTEM_NAMES_WIN.has(parts[0].toLowerCase())) {
      return `Cannot approve Windows system directory (${parts[0]}).`;
    }
  }
  return "";
}

/**
 * Streaming SHA-256 hash — bounded memory regardless of file size.
 */
export async function hashFileStreaming(filePath) {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath, { highWaterMark: 256 * 1024 });
  await pipeline(stream, async function (source) {
    for await (const chunk of source) {
      hash.update(chunk);
    }
  });
  return hash.digest("hex");
}

function safeSegment(raw, fallback = "Other") {
  const cleaned = String(raw || "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\.+$/g, "")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function formatDateParts(ms) {
  const d = new Date(ms);
  const year = String(d.getUTCFullYear());
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return { year, month, day, yearMonth: `${year}-${month}`, date: `${year}-${month}-${day}` };
}

function detectProjectHint(fileName, relPath) {
  // Check top-level non-root subfolder first
  const parts = String(relPath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length >= 2) return safeSegment(parts[0], "General");
  const stem = basename(fileName, extname(fileName));
  const m = stem.match(/^([a-zA-Z0-9]{2,20})[-_ ](.+)$/);
  if (m && !/^(img|dsc|vid|doc|file|scan|copy|new|final|draft|temp|screenshot|20\d{2})$/i.test(m[1])) {
    return safeSegment(m[1], "General");
  }
  return "";
}

export function classifyFile(entry, { strategy = "category", docCategoryOnly = false } = {}) {
  const ext = extname(entry.name).toLowerCase();
  const base = entry.name;
  const stem = basename(base, ext);
  const modified = formatDateParts(entry.mtimeMs);
  const created = formatDateParts(entry.birthtimeMs || entry.mtimeMs);

  // Check explicit document-kind keywords first for smarter routing
  let docMatch = null;
  if ([".pdf", ".doc", ".docx", ".txt", ".md", ".csv", ".xlsx", ".png", ".jpg", ".jpeg", ".webp"].includes(ext)) {
    for (const rule of DOC_KEYWORD_RULES) {
      if (rule.re.test(stem)) {
        docMatch = rule;
        break;
      }
    }
  }

  const extCategory = EXT_CATEGORY.get(ext) || "";
  const category = docMatch
    ? (docMatch.category === "Documents" && extCategory && extCategory !== "Documents" ? extCategory : docMatch.category)
    : (extCategory || "");

  if (strategy === "extension") {
    if (!ext) {
      return { folder: "Needs Review/No-Extension", category: "Needs Review", reason: "File has no extension — placed in Needs Review instead of guessing." };
    }
    const label = ext.slice(1).toUpperCase();
    return { folder: safeSegment(label, "Other"), category: category || "Other", reason: `Extension is ${ext}.` };
  }

  if (strategy === "year_month") {
    return { folder: join(modified.year, modified.yearMonth), category: category || "Other", reason: `Last modified on ${modified.date}.` };
  }

  if (strategy === "modified_date") {
    return { folder: modified.date, category: category || "Other", reason: `Last modified on ${modified.date}.` };
  }

  if (strategy === "created_date") {
    return { folder: created.date, category: category || "Other", reason: `Created on ${created.date}.` };
  }

  if (strategy === "document_category" || docCategoryOnly) {
    if (docMatch) {
      return { folder: docMatch.label, category: docMatch.category, reason: `Filename matches ${docMatch.label.toLowerCase()} keyword pattern.` };
    }
    if (extCategory === "Documents" || extCategory === "Spreadsheets" || extCategory === "Presentations") {
      return { folder: "Needs Review", category: "Needs Review", reason: "Document type is clear, but specific category (invoice/receipt/certificate/resume) is uncertain." };
    }
    return { folder: extCategory || "Needs Review", category: extCategory || "Needs Review", reason: extCategory ? `Grouped as ${extCategory} by extension ${ext}.` : "Unrecognized file type — placed in Needs Review." };
  }

  if (strategy === "project") {
    const project = detectProjectHint(entry.name, entry.relPath);
    if (!project) {
      return { folder: "Needs Review", category: "Needs Review", reason: "No clear project prefix or parent folder detected — placed in Needs Review instead of forcing a guess." };
    }
    return { folder: join("Projects", project), category: category || "Documents", reason: `Detected project name "${project}".` };
  }

  // Default: "category"
  if (!ext && !docMatch) {
    return { folder: "Needs Review", category: "Needs Review", reason: "File has no extension or keyword match — routed to Needs Review." };
  }
  if (!category) {
    return { folder: "Needs Review", category: "Needs Review", reason: `Unknown extension "${ext || "none"}" — routed to Needs Review instead of forcing a category.` };
  }
  if (docMatch && docMatch.category === "Documents") {
    return { folder: join("Documents", docMatch.label), category: "Documents", reason: `Matched ${docMatch.label.toLowerCase()} pattern inside ${ext || "file"}.` };
  }
  if (docMatch) {
    return { folder: docMatch.label, category: docMatch.category, reason: `Filename indicates ${docMatch.label.toLowerCase()} (${ext}).` };
  }
  return { folder: category, category, reason: `File extension ${ext} maps to ${category}.` };
}

function applyTemplate(template, entry, index, categoryInfo) {
  const ext = extname(entry.name).toLowerCase();
  const stem = basename(entry.name, ext);
  const mod = formatDateParts(entry.mtimeMs);
  const cre = formatDateParts(entry.birthtimeMs || entry.mtimeMs);
  const tokens = {
    category: safeSegment(categoryInfo.category, "Other"),
    ext: safeSegment(ext ? ext.slice(1).toLowerCase() : "noext", "noext"),
    year: mod.year,
    month: mod.month,
    day: mod.day,
    date: mod.date,
    created_date: cre.date,
    name: safeSegment(stem, "file"),
    project: safeSegment(detectProjectHint(entry.name, entry.relPath) || "Unassigned", "Unassigned"),
    index: String(index + 1).padStart(3, "0"),
  };
  return String(template || "").replace(/\{([a-z_]+)\}/gi, (_, key) => tokens[key.toLowerCase()] ?? "");
}

/**
 * Normalize an extension list from user input, structured API calls, or UI settings.
 * Handles ".pdf", "PDF", ".PDF", "*.pdf", "pdf", "noext", and mixed-case duplicates.
 */
export function normalizeExtensionList(input) {
  const arr = Array.isArray(input) ? input : (typeof input === "string" ? input.split(/[\s,;]+/) : []);
  const out = new Set();
  for (const raw of arr) {
    let s = String(raw || "").trim().toLowerCase();
    if (!s) continue;
    if (s === "noext" || s === "(no ext)" || s === "no-ext") {
      out.add("noext");
      continue;
    }
    s = s.replace(/^\*+/, "").replace(/^\.+/, "");
    if (!s || /[/\\]/.test(s) || !/^[a-z0-9_+.-]{1,16}$/.test(s)) continue;
    out.add(`.${s}`);
  }
  return [...out];
}

/**
 * True when fileName matches any normalized extension rule.
 * Uses extname() so multi-dot filenames ("a.b.PDF"), Unicode stems, and extensionless files work accurately.
 */
export function matchesExtensionRule(fileName, normalizedExts) {
  if (!normalizedExts || (Array.isArray(normalizedExts) ? normalizedExts.length === 0 : normalizedExts.size === 0)) {
    return false;
  }
  const set = normalizedExts instanceof Set ? normalizedExts : new Set(normalizedExts);
  const ext = extname(String(fileName || "")).toLowerCase();
  return ext ? set.has(ext) : set.has("noext");
}

const KNOWN_EXT_ALIASES = new Map([
  ["pdf", [".pdf"]], ["pdfs", [".pdf"]],
  ["doc", [".doc"]], ["docs", [".doc", ".docx"]], ["docx", [".docx"]],
  ["txt", [".txt"]], ["text", [".txt"]], ["md", [".md"]], ["markdown", [".md"]],
  ["csv", [".csv"]], ["xls", [".xls"]], ["xlsx", [".xlsx"]],
  ["ppt", [".ppt"]], ["pptx", [".pptx"]],
  ["png", [".png"]], ["jpg", [".jpg"]], ["jpeg", [".jpeg"]], ["gif", [".gif"]], ["webp", [".webp"]], ["svg", [".svg"]],
  ["image", [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]],
  ["images", [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]],
  ["photo", [".png", ".jpg", ".jpeg", ".webp"]],
  ["photos", [".png", ".jpg", ".jpeg", ".webp"]],
  ["video", [".mp4", ".mov", ".avi", ".mkv", ".webm"]],
  ["videos", [".mp4", ".mov", ".avi", ".mkv", ".webm"]],
  ["zip", [".zip"]], ["rar", [".rar"]], ["7z", [".7z"]], ["json", [".json"]],
]);

/**
 * Extract explicit extension exclusions from natural-language organization requests.
 * E.g. "leave my PDFs untouched", "skip .jpg and .png files", "except docx, xlsx", "without moving pdf".
 */
export function extractExtensionExclusions(rawText) {
  const text = String(rawText || "");
  const found = new Set();
  const patterns = [
    /\b(?:leave|keep)\s+(?:my\s+|the\s+|all\s+)?([a-z0-9.,\s&/]+?)\s+(?:files?\s+)?(?:untouched|alone|as[- ]is|where they are|out)\b/gi,
    /\b(?:exclude|skip|ignore|omit|except|without(?:\s+moving|\s+touching)?)\s+(?:my\s+|the\s+|all\s+|any\s+)?([a-z0-9.,\s&/]+?)(?:\s+files?)?(?=\s*$|\.(?!\w)|[;!]|\s+(?:sort|organize|group|move|put|by)\b)/gi,
    /\b(?:do\s+not|don't)\s+(?:touch|move|organize|include)\s+(?:my\s+|the\s+|all\s+|any\s+)?([a-z0-9.,\s&/]+?)(?:\s+files?)?(?=\s*$|\.(?!\w)|[;!])/gi,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(text)) !== null) {
      const clause = m[1].toLowerCase();
      const tokens = clause.split(/(?:,|\band\b|\/|&|\s)+/).map((t) => t.trim().replace(/^\*+/, "")).filter(Boolean);
      for (const tok of tokens) {
        if (["file", "files", "my", "the", "all", "any", "them", "those", "these", "everything"].includes(tok)) continue;
        if (tok.startsWith(".")) {
          for (const n of normalizeExtensionList([tok])) found.add(n);
        } else if (KNOWN_EXT_ALIASES.has(tok)) {
          for (const ext of KNOWN_EXT_ALIASES.get(tok)) found.add(ext);
        } else if (/^[a-z0-9]{2,5}s$/.test(tok) && KNOWN_EXT_ALIASES.has(tok.slice(0, -1))) {
          for (const ext of KNOWN_EXT_ALIASES.get(tok.slice(0, -1))) found.add(ext);
        }
      }
    }
  }
  return [...found];
}

/**
 * Parse a natural-language file organization request into a structured intent.
 * NEVER infers delete permission from "organize" / "clean" requests.
 */
export function parseOrganizationRequest(rawText) {
  const text = String(rawText || "").trim();
  const lower = text.toLowerCase();
  if (!text) {
    return {
      intent: "clarify",
      needsClarification: true,
      excludeExts: [],
      question: "How would you like to organize this folder? For example: by file type, by year and month, separate invoices/resumes/certificates, find duplicates, or undo the previous organization.",
    };
  }
  const excludeExts = extractExtensionExclusions(text);
  const exclSuffix = excludeExts.length ? ` Excluding ${excludeExts.join(", ")} (left untouched).` : "";
  // Hard safety rule: refuse inferred delete requests!
  if (/\b(delete|remove|erase|wipe|trash|purge)\b/i.test(lower) && /\b(duplicate|duplicates|old|unused|clean|junk|all)\b/i.test(lower)) {
    return {
      intent: "refuse_delete",
      needsClarification: true,
      excludeExts,
      safetyNote: "Quasnooze never deletes files automatically from an organization or cleanup request. Use Duplicate Review or manual selection to inspect files safely first.",
      question: "Would you like to find and review duplicate files (showing recoverable space) without deleting anything?",
    };
  }
  if (/\b(undo|revert|rollback|restore)\b/i.test(lower)) {
    return { intent: "undo", strategy: "undo", excludeExts, explanation: "Detected request to undo the previous organization transaction." };
  }
  if (/\b(duplicate|duplicates|same file|copies|how much space)\b/i.test(lower)) {
    return { intent: "duplicates", strategy: "duplicates", excludeExts, explanation: "Detected duplicate-file analysis request (read-only; nothing will be deleted)." };
  }
  const staleMatch = lower.match(/(?:not modified|unmodified|older than|untouched|inactive)\s+(?:in\s+(?:the\s+)?last\s+)?(\d+|six|three|one|two|twelve)\s*(month|months|day|days|year|years)/i);
  if (staleMatch) {
    const wordMap = { one: 1, two: 2, three: 3, six: 6, twelve: 12 };
    const n = Number(staleMatch[1]) || wordMap[staleMatch[1].toLowerCase()] || 6;
    const unit = staleMatch[2];
    const days = unit.startsWith("year") ? n * 365 : unit.startsWith("month") ? n * 30 : n;
    return { intent: "filter_stale", inactiveDays: days, excludeExts, explanation: `Showing files not modified in the last ${days} days (read-only view).` };
  }
  if (/\b(rename|naming pattern|consistent name)\b/i.test(lower)) {
    const pattern = lower.includes("category")
      ? "{date}_{category}_{index}"
      : "{date}_{name}";
    return { intent: "plan", strategy: "rename_pattern", renamePattern: pattern, excludeExts, explanation: `Detected batch rename request using consistent pattern "${pattern}".${exclSuffix}` };
  }
  if (/\b(invoice|invoices|resume|resumes|certificate|certificates|receipt|receipts)\b/i.test(lower)) {
    return { intent: "plan", strategy: "document_category", excludeExts, explanation: `Separating invoices, receipts, certificates, resumes, and contracts while leaving uncertain files in Needs Review.${exclSuffix}` };
  }
  if (/\b(year and month|year\/month|by month|monthly)\b/i.test(lower)) {
    return { intent: "plan", strategy: "year_month", excludeExts, explanation: `Grouping files by modification year and month (YYYY/YYYY-MM).${exclSuffix}` };
  }
  if (/\b(created|creation date)\b/i.test(lower)) {
    return { intent: "plan", strategy: "created_date", excludeExts, explanation: `Grouping files by creation date (YYYY-MM-DD).${exclSuffix}` };
  }
  if (/\b(modified|modification date|by date)\b/i.test(lower)) {
    return { intent: "plan", strategy: "modified_date", excludeExts, explanation: `Grouping files by modification date (YYYY-MM-DD).${exclSuffix}` };
  }
  if (/\b(project|project name|by project)\b/i.test(lower)) {
    return { intent: "plan", strategy: "project", excludeExts, explanation: `Grouping files by detected project name prefix or parent folder.${exclSuffix}` };
  }
  if (/\b(extension|by ext)\b/i.test(lower)) {
    return { intent: "plan", strategy: "extension", excludeExts, explanation: `Grouping files into folders by file extension.${exclSuffix}` };
  }
  if (/\b(type|category|categories|file type|downloads|sort|organize|tidy)\b/i.test(lower)) {
    return { intent: "plan", strategy: "category", excludeExts, explanation: `Organizing files by category (Documents, Images, Spreadsheets, Invoices, Source Code, etc.).${exclSuffix}` };
  }
  return {
    intent: "clarify",
    needsClarification: true,
    excludeExts,
    question: `I'm not completely sure how you want to organize those files for "${text.slice(0, 80)}". Choose a strategy: file type, year & month, document categories (invoices/resumes/certificates), project name, rename pattern, or find duplicates.`,
  };
}

function defaultState() {
  return {
    version: 1,
    folders: [],
    batches: [],
    updatedAt: null,
  };
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const count = Math.max(1, Math.min(limit, items.length || 1));
  const runners = Array.from({ length: count }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(runners);
  return results;
}

function formatUniqueDestination(destPath, usedPaths) {
  const dir = dirname(destPath);
  const ext = extname(destPath);
  const stem = basename(destPath, ext);
  let counter = 1;
  while (counter <= 500) {
    const candidate = join(dir, `${stem} (${counter})${ext}`);
    if (!existsSync(candidate) && !usedPaths.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter++;
  }
  return join(dir, `${stem}-${randomBytes(3).toString("hex")}${ext}`);
}

function planDigest(folderPath, operations, { excludeExts = [], includeExts = [] } = {}) {
  const canonical = operations.map((op) => ({
    opId: op.opId,
    currentPath: op.currentPath,
    proposedPath: op.proposedPath,
    size: op.size,
    mtimeMs: Math.floor(op.mtimeMs || 0),
  }));
  return createHash("sha256").update(JSON.stringify({ folderPath, excludeExts, includeExts, canonical })).digest("hex");
}

/**
 * Main reversible file organizer factory.
 */
export function createFileOrganizer({
  loadState = () => null,
  saveState = (s) => s,
  onFilesystemChange = null,
  journalApi = { loadFileJournal, appendFileJournal, updateFileJournalEntry },
  home = homedir(),
  fsOps = null,
} = {}) {
  // Active plans held in memory (keyed by planId) with TTL so stale plans expire cleanly.
  const plans = new Map();
  let activeCancel = null;
  let activeBatchId = null;
  let activeProgress = null;

  const ops = {
    rename: fsOps?.rename || rename,
    unlink: fsOps?.unlink || unlink,
    hashFile: fsOps?.hashFile || hashFileStreaming,
    mkdir: fsOps?.mkdir || ((d) => mkdirSync(d, { recursive: true })),
    copyFileVerify: fsOps?.copyFileVerify || (async (src, dst, expectedHash) => {
      await pipeline(createReadStream(src), createWriteStream(dst, { flags: "wx" }));
      const dstHash = await ops.hashFile(dst);
      if (expectedHash && dstHash !== expectedHash) {
        try { await ops.unlink(dst); } catch { /* ignore cleanup */ }
        throw new Error("Cross-volume copy verification failed (SHA-256 mismatch); source kept intact.");
      }
      return dstHash;
    }),
  };

  function getState() {
    const raw = loadState?.();
    if (!raw || typeof raw !== "object") return defaultState();
    return {
      ...defaultState(),
      ...raw,
      folders: Array.isArray(raw.folders) ? raw.folders : [],
      batches: Array.isArray(raw.batches) ? raw.batches : [],
    };
  }

  function persist(state) {
    state.updatedAt = new Date().toISOString();
    state.batches = state.batches.slice(-ORGANIZE_LIMITS.maxBatches);
    saveState(state);
    return state;
  }

  function approveFolder(folderPath, label = "") {
    const trimmed = String(folderPath || "").trim();
    if (!trimmed) throw new Error("Folder path is required.");
    if (!existsSync(trimmed)) throw new Error("Folder does not exist.");
    const lstat = lstatSync(trimmed);
    if (lstat.isSymbolicLink()) throw new Error("Symbolic links cannot be approved as organization roots.");
    if (!statSync(trimmed).isDirectory()) throw new Error("Selected path is not a directory.");
    const canonical = realpathSync(trimmed);
    const blockedReason = isSystemOrForbiddenFolder(canonical, { home });
    if (blockedReason) throw new Error(blockedReason);

    const state = getState();
    const existing = state.folders.find((f) => resolve(f.path) === resolve(canonical));
    if (existing) return existing;
    if (state.folders.length >= ORGANIZE_LIMITS.maxFolders) {
      throw new Error(`Maximum ${ORGANIZE_LIMITS.maxFolders} approved folders reached.`);
    }
    const entry = {
      id: `org-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`,
      path: canonical,
      label: String(label || basename(canonical) || canonical).slice(0, 80),
      addedAt: new Date().toISOString(),
    };
    state.folders.push(entry);
    persist(state);
    return entry;
  }

  function removeFolder(folderId) {
    const state = getState();
    const before = state.folders.length;
    state.folders = state.folders.filter((f) => f.id !== folderId);
    if (state.folders.length === before) return false;
    persist(state);
    return true;
  }

  function requireApprovedFolder(folderIdOrPath) {
    const state = getState();
    const byId = state.folders.find((f) => f.id === folderIdOrPath);
    if (byId) return byId;
    const resolved = resolve(String(folderIdOrPath || ""));
    const byPath = state.folders.find((f) => resolve(f.path) === resolved);
    if (byPath) return byPath;
    throw new Error("Permission denied: folder is not in approved organization locations.");
  }

  async function walkFolder(rootReal, { maxFiles = ORGANIZE_LIMITS.maxFiles, maxDepth = ORGANIZE_LIMITS.maxDepth } = {}) {
    const files = [];
    let skippedSymlinks = 0;
    let skippedProtected = 0;
    let skippedErrors = 0;
    const seenReal = new Set();

    async function visit(dir, depth) {
      if (depth > maxDepth || files.length >= maxFiles) return;
      let items;
      try {
        items = await readdir(dir, { withFileTypes: true });
      } catch {
        skippedErrors++;
        return;
      }
      for (const item of items) {
        if (files.length >= maxFiles) break;
        const full = join(dir, item.name);
        if (item.isSymbolicLink()) { skippedSymlinks++; continue; }
        if (item.isDirectory()) {
          if (SKIP_DIRS.has(item.name) || item.name.startsWith(".")) continue;
          let subReal;
          try { subReal = realpathSync(full); } catch { skippedErrors++; continue; }
          if (!isWithin(rootReal, subReal) || seenReal.has(subReal)) continue;
          seenReal.add(subReal);
          await visit(subReal, depth + 1);
          continue;
        }
        if (!item.isFile()) continue;
        if (isSensitiveEnvFile(full) || isProtectedPath(full, { home })) {
          skippedProtected++;
          continue;
        }
        let st;
        try { st = lstatSync(full); } catch { skippedErrors++; continue; }
        if (st.isSymbolicLink() || !st.isFile()) { skippedSymlinks++; continue; }
        files.push({
          name: item.name,
          path: full,
          relPath: relative(rootReal, full).replace(/\\/g, "/"),
          ext: extname(item.name).toLowerCase(),
          size: st.size,
          mtimeMs: st.mtimeMs,
          birthtimeMs: st.birthtimeMs || st.mtimeMs,
          dev: st.dev,
          ino: st.ino,
          readonly: (st.mode & 0o200) === 0,
        });
      }
    }

    await visit(rootReal, 0);
    return { files, skippedSymlinks, skippedProtected, skippedErrors, truncated: files.length >= maxFiles };
  }

  async function detectDuplicates(files) {
    // 1. Group by exact file size first (zero I/O for uniquely sized files!)
    const bySize = new Map();
    for (const f of files) {
      if (f.size === 0) continue;
      if (!bySize.has(f.size)) bySize.set(f.size, []);
      bySize.get(f.size).push(f);
    }

    const candidates = [];
    for (const group of bySize.values()) {
      if (group.length >= 2) candidates.push(...group);
    }

    // 2. Streaming SHA-256 only for size-collision candidates
    await runWithConcurrency(candidates, ORGANIZE_LIMITS.hashConcurrency, async (f) => {
      try {
        f.sha256 = await ops.hashFile(f.path);
      } catch {
        f.sha256 = null;
      }
    });

    const byHash = new Map();
    for (const f of candidates) {
      if (!f.sha256) continue;
      if (!byHash.has(f.sha256)) byHash.set(f.sha256, []);
      byHash.get(f.sha256).push(f);
    }

    const identicalGroups = [];
    let recoverableBytes = 0;
    let hardlinkAliases = 0;

    for (const [sha256, group] of byHash.entries()) {
      if (group.length < 2) continue;
      // Avoid double-counting hardlinks pointing to the same inode!
      const uniqueInodes = new Set();
      let uniqueCopyCount = 0;
      for (const f of group) {
        const key = `${f.dev}:${f.ino}`;
        if (uniqueInodes.has(key)) {
          hardlinkAliases++;
        } else {
          uniqueInodes.add(key);
          uniqueCopyCount++;
        }
      }
      const wasted = uniqueCopyCount > 1 ? (uniqueCopyCount - 1) * group[0].size : 0;
      recoverableBytes += wasted;
      identicalGroups.push({
        type: "identical_content",
        sha256,
        size: group[0].size,
        count: group.length,
        uniqueInodes: uniqueCopyCount,
        recoverableBytes: wasted,
        files: group.map((f) => ({ path: f.path, name: f.name, relPath: f.relPath, mtimeMs: f.mtimeMs, dev: f.dev, ino: f.ino })),
      });
    }

    // 3. Same filename with different contents
    const byName = new Map();
    for (const f of files) {
      const k = f.name.toLowerCase();
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(f);
    }
    const nameCollisions = [];
    for (const group of byName.values()) {
      if (group.length < 2) continue;
      const sizes = new Set(group.map((g) => g.size));
      const hashes = new Set(group.map((g) => g.sha256).filter(Boolean));
      if (sizes.size > 1 || hashes.size > 1) {
        nameCollisions.push({
          type: "same_name_diff_content",
          name: group[0].name,
          count: group.length,
          files: group.map((f) => ({ path: f.path, relPath: f.relPath, size: f.size, mtimeMs: f.mtimeMs })),
        });
      }
    }

    // 4. Version families (reuses src/document-library.js versionFamilyOf)
    const byFamily = new Map();
    for (const f of files) {
      const vf = versionFamilyOf(f.name);
      if (!vf.family || !vf.isVersioned) continue;
      if (!byFamily.has(vf.family)) byFamily.set(vf.family, []);
      byFamily.get(vf.family).push(f);
    }
    const versionFamilies = [];
    for (const [family, group] of byFamily.entries()) {
      if (group.length < 2) continue;
      versionFamilies.push({
        type: "version_family",
        family,
        count: group.length,
        files: group.sort((a, b) => b.mtimeMs - a.mtimeMs).map((f) => ({ path: f.path, name: f.name, relPath: f.relPath, size: f.size, mtimeMs: f.mtimeMs })),
      });
    }

    // 5. Near-duplicate review (same extension + close size within 5% + normalized stem similarity)
    const nearDuplicates = [];
    const byExt = new Map();
    for (const f of files) {
      if (f.size < 64) continue;
      if (!byExt.has(f.ext)) byExt.set(f.ext, []);
      byExt.get(f.ext).push(f);
    }
    for (const group of byExt.values()) {
      if (group.length < 2 || group.length > 200) continue;
      for (let i = 0; i < group.length; i++) {
        const a = group[i];
        const stemA = basename(a.name, a.ext).toLowerCase().replace(/[^a-z0-9]+/g, "");
        if (!stemA) continue;
        for (let j = i + 1; j < group.length; j++) {
          const b = group[j];
          if (a.sha256 && b.sha256 && a.sha256 === b.sha256) continue;
          const ratio = Math.min(a.size, b.size) / Math.max(a.size, b.size);
          if (ratio < 0.9) continue;
          const stemB = basename(b.name, b.ext).toLowerCase().replace(/[^a-z0-9]+/g, "");
          if (stemA === stemB || (stemA.length >= 6 && stemB.length >= 6 && (stemA.startsWith(stemB) || stemB.startsWith(stemA)))) {
            nearDuplicates.push({
              type: "near_duplicate_review",
              reason: "Similar filename and file size (different content); manual review recommended.",
              files: [
                { path: a.path, relPath: a.relPath, size: a.size },
                { path: b.path, relPath: b.relPath, size: b.size },
              ],
            });
          }
          if (nearDuplicates.length >= 100) break;
        }
        if (nearDuplicates.length >= 100) break;
      }
    }

    return {
      identicalGroups,
      nameCollisions,
      versionFamilies,
      nearDuplicates,
      recoverableBytes,
      hardlinkAliases,
      note: "Quasnooze never deletes duplicate files automatically. Review and choose actions manually.",
    };
  }

  async function scanFolder({ folderId, includeDuplicates = true, inactiveDays = 0 }) {
    const folder = requireApprovedFolder(folderId);
    const t0 = performance.now();
    const walk = await walkFolder(folder.path);
    const typeCounts = {};
    const categoryCounts = {};
    let totalBytes = 0;
    const cutoffMs = inactiveDays > 0 ? Date.now() - inactiveDays * 86_400_000 : 0;
    const staleFiles = [];

    for (const f of walk.files) {
      totalBytes += f.size;
      const extKey = f.ext || "(no ext)";
      typeCounts[extKey] = (typeCounts[extKey] || 0) + 1;
      const cls = classifyFile(f, { strategy: "category" });
      categoryCounts[cls.category] = (categoryCounts[cls.category] || 0) + 1;
      if (cutoffMs && f.mtimeMs < cutoffMs) {
        staleFiles.push({
          name: f.name,
          relPath: f.relPath,
          path: f.path,
          size: f.size,
          modifiedAt: new Date(f.mtimeMs).toISOString(),
        });
      }
    }

    const dupStart = performance.now();
    const duplicates = includeDuplicates ? await detectDuplicates(walk.files) : null;
    const dupMs = performance.now() - dupStart;

    return {
      folder,
      fileCount: walk.files.length,
      totalBytes,
      typeCounts,
      categoryCounts,
      staleFiles,
      skippedSymlinks: walk.skippedSymlinks,
      skippedProtected: walk.skippedProtected,
      skippedErrors: walk.skippedErrors,
      truncated: walk.truncated,
      duplicates,
      timings: {
        scanMs: Number((performance.now() - t0 - dupMs).toFixed(2)),
        duplicateMs: Number(dupMs.toFixed(2)),
      },
      files: walk.files.map((f) => ({
        name: f.name,
        path: f.path,
        relPath: f.relPath,
        ext: f.ext,
        size: f.size,
        mtimeMs: f.mtimeMs,
        readonly: f.readonly,
      })),
    };
  }

  async function createPlan({
    folderId,
    strategy = "category",
    request = "",
    renamePattern = "{date}_{category}_{index}",
    customTemplate = "{year}/{category}",
    selectedPaths = null,
    conflictMode = "skip",
    includeNested = false,
    excludeExts = [],
    includeExts = [],
  }) {
    const folder = requireApprovedFolder(folderId);
    const t0 = performance.now();

    let resolvedStrategy = strategy;
    let resolvedRename = renamePattern;
    let requestSummary = request || `Organize by ${strategy}`;
    const resolvedExcludeSet = new Set(normalizeExtensionList(excludeExts));
    const resolvedIncludeExts = normalizeExtensionList(includeExts);

    if (request) {
      const parsed = parseOrganizationRequest(request);
      for (const e of (parsed.excludeExts || [])) resolvedExcludeSet.add(e);
      if (parsed.intent === "clarify" || parsed.intent === "refuse_delete") {
        return {
          needsClarification: true,
          intent: parsed.intent,
          question: parsed.question,
          safetyNote: parsed.safetyNote || "",
          excludeExts: [...resolvedExcludeSet],
        };
      }
      if (parsed.intent === "undo") {
        return { intent: "undo", explanation: parsed.explanation, message: "Use Undo Center to preview and confirm rollback of the latest batch." };
      }
      if (parsed.intent === "duplicates") {
        const scan = await scanFolder({ folderId: folder.id, includeDuplicates: true });
        return { intent: "duplicates", explanation: parsed.explanation, duplicates: scan.duplicates, fileCount: scan.fileCount, totalBytes: scan.totalBytes };
      }
      if (parsed.intent === "filter_stale") {
        const scan = await scanFolder({ folderId: folder.id, includeDuplicates: false, inactiveDays: parsed.inactiveDays });
        return { intent: "filter_stale", inactiveDays: parsed.inactiveDays, explanation: parsed.explanation, staleFiles: scan.staleFiles };
      }
      resolvedStrategy = parsed.strategy;
      if (parsed.renamePattern) resolvedRename = parsed.renamePattern;
      requestSummary = `${request} (${parsed.explanation})`;
    }

    const resolvedExcludeExts = [...resolvedExcludeSet];
    const walk = await walkFolder(folder.path, { maxDepth: includeNested ? ORGANIZE_LIMITS.maxDepth : 0 });
    const allowSet = Array.isArray(selectedPaths) && selectedPaths.length
      ? new Set(selectedPaths.map((p) => resolve(String(p))))
      : null;

    const excludedItems = [];
    const candidateFiles = [];
    for (const f of walk.files) {
      if (allowSet && !allowSet.has(resolve(f.path))) continue;
      // Explicit exclusions ALWAYS take precedence over inclusions and inferred suggestions!
      if (matchesExtensionRule(f.name, resolvedExcludeSet)) {
        excludedItems.push({
          name: f.name,
          relPath: f.relPath,
          ext: f.ext || "noext",
          reason: `Excluded by explicit extension rule (${f.ext || "noext"}).`,
        });
        continue;
      }
      if (resolvedIncludeExts.length > 0 && !matchesExtensionRule(f.name, resolvedIncludeExts)) {
        excludedItems.push({
          name: f.name,
          relPath: f.relPath,
          ext: f.ext || "noext",
          reason: "Outside explicit includeExts filter.",
        });
        continue;
      }
      candidateFiles.push(f);
    }

    const usedTargets = new Set();
    const operations = [];

    for (let i = 0; i < candidateFiles.length; i++) {
      const f = candidateFiles[i];
      const cls = classifyFile(f, { strategy: resolvedStrategy });
      let targetDir = join(folder.path, cls.folder);
      let targetName = f.name;
      let reason = cls.reason;

      if (resolvedStrategy === "rename_pattern") {
        const stem = safeSegment(applyTemplate(resolvedRename, f, i, cls), basename(f.name, f.ext));
        targetDir = dirname(f.path);
        targetName = `${stem}${f.ext}`;
        reason = `Renamed using pattern "${resolvedRename}".`;
      } else if (resolvedStrategy === "custom_template") {
        const relFolder = applyTemplate(customTemplate, f, i, cls)
          .split(/[\\/]+/)
          .filter(Boolean)
          .map((seg) => safeSegment(seg, "Other"))
          .join(sep);
        targetDir = relFolder ? join(folder.path, relFolder) : folder.path;
        reason = `Matched custom template "${customTemplate}".`;
      }

      let proposedPath = resolve(join(targetDir, targetName));
      // Keep every destination strictly inside the approved folder!
      if (!isWithin(folder.path, proposedPath)) {
        proposedPath = resolve(join(folder.path, "Needs Review", targetName));
        reason = "Proposed path escaped approved folder; clamped safely to Needs Review.";
      }

      // Skip no-op moves
      if (proposedPath === resolve(f.path)) continue;

      let conflictStatus = "none";
      let conflictReason = "";
      let reversibility = f.readonly ? "limited_readonly" : "full";
      const existsOnDisk = existsSync(proposedPath);
      const collidesInPlan = usedTargets.has(proposedPath.toLowerCase());

      if (existsOnDisk || collidesInPlan) {
        if (conflictMode === "rename_suffix") {
          proposedPath = formatUniqueDestination(proposedPath, usedTargets);
          targetName = basename(proposedPath);
          conflictStatus = "auto_renamed";
          conflictReason = "Destination already existed; suffixed to avoid overwriting.";
        } else {
          conflictStatus = "conflict_exists";
          conflictReason = existsOnDisk
            ? "A file with this name already exists at the destination (will be skipped unless resolved)."
            : "Another file in this plan maps to the same destination.";
        }
      }
      usedTargets.add(proposedPath.toLowerCase());

      operations.push({
        opId: `op-${i + 1}-${randomBytes(3).toString("hex")}`,
        currentName: f.name,
        proposedName: targetName,
        currentPath: f.path,
        proposedPath,
        proposedRelPath: relative(folder.path, proposedPath).replace(/\\/g, "/"),
        size: f.size,
        mtimeMs: f.mtimeMs,
        category: cls.category,
        reason,
        conflictStatus,
        conflictReason,
        reversibility,
        selected: conflictStatus !== "conflict_exists",
      });
    }

    const planId = `plan-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
    const planHash = planDigest(folder.path, operations, { excludeExts: resolvedExcludeExts, includeExts: resolvedIncludeExts });
    const plan = {
      planId,
      planHash,
      folderId: folder.id,
      folderPath: folder.path,
      strategy: resolvedStrategy,
      requestSummary,
      conflictMode,
      excludeExts: resolvedExcludeExts,
      includeExts: resolvedIncludeExts,
      excludedItems,
      createdAt: new Date().toISOString(),
      durationMs: Number((performance.now() - t0).toFixed(2)),
      operations,
      stats: {
        totalFilesScanned: walk.files.length,
        proposedCount: operations.length,
        excludedCount: excludedItems.length,
        conflictCount: operations.filter((o) => o.conflictStatus === "conflict_exists").length,
        needsReviewCount: operations.filter((o) => o.category === "Needs Review").length,
        totalBytes: operations.reduce((acc, o) => acc + o.size, 0),
      },
    };
    plans.set(planId, plan);
    if (plans.size > 30) {
      const oldest = plans.keys().next().value;
      plans.delete(oldest);
    }
    return plan;
  }

  function applyOverrides(plan, { selectedOpIds = null, overrides = null, conflictMode = null }) {
    const allow = Array.isArray(selectedOpIds) ? new Set(selectedOpIds) : null;
    const overrideMap = overrides && typeof overrides === "object" ? overrides : {};
    const used = new Set();

    return plan.operations
      .filter((op) => (allow ? allow.has(op.opId) : op.selected))
      .map((op) => {
        let proposedPath = op.proposedPath;
        let proposedName = op.proposedName;
        if (typeof overrideMap[op.opId] === "string" && overrideMap[op.opId].trim()) {
          const customRel = overrideMap[op.opId].trim().replace(/^[/\\]+/, "");
          const candidate = resolve(join(plan.folderPath, customRel));
          if (!isWithin(plan.folderPath, candidate)) {
            throw new Error(`Custom destination escapes approved folder for ${op.currentName}.`);
          }
          proposedPath = candidate;
          proposedName = basename(candidate);
        }
        let status = op.conflictStatus;
        if (conflictMode === "rename_suffix" && (existsSync(proposedPath) || used.has(proposedPath.toLowerCase()))) {
          proposedPath = formatUniqueDestination(proposedPath, used);
          proposedName = basename(proposedPath);
          status = "auto_renamed";
        }
        used.add(proposedPath.toLowerCase());
        return { ...op, proposedPath, proposedName, conflictStatus: status };
      });
  }

  function cancelActiveBatch() {
    if (!activeCancel) return { cancelled: false, message: "No active organization batch is running." };
    activeCancel.abort();
    return { cancelled: true, batchId: activeBatchId };
  }

  async function moveOne(src, dst, expectedHash) {
    ops.mkdir(dirname(dst));
    try {
      await ops.rename(src, dst);
      return { crossVolume: false };
    } catch (err) {
      if (err && err.code === "EXDEV") {
        await ops.copyFileVerify(src, dst, expectedHash);
        await ops.unlink(src);
        return { crossVolume: true };
      }
      throw err;
    }
  }

  async function executePlan({
    planId,
    planHash,
    approved = false,
    selectedOpIds = null,
    overrides = null,
    conflictMode = null,
    turnId = null,
  }) {
    if (approved !== true) {
      throw new Error("Explicit user approval (approved: true) is required before moving or renaming files.");
    }
    const plan = plans.get(planId);
    if (!plan) {
      throw new Error("Plan not found or expired. Generate a fresh preview before approving.");
    }
    if (!planHash || planHash !== plan.planHash) {
      throw new Error("Approval rejected: planHash does not match the reviewed preview. Generate a fresh preview.");
    }
    requireApprovedFolder(plan.folderId);
    if (activeCancel) {
      throw new Error("Another file organization operation is already in progress. Wait or cancel it first.");
    }

    const chosen = applyOverrides(plan, { selectedOpIds, overrides, conflictMode: conflictMode || plan.conflictMode });
    if (!chosen.length) {
      throw new Error("No operations selected to execute.");
    }

    const controller = new AbortController();
    const batchId = `batch-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
    activeCancel = controller;
    activeBatchId = batchId;
    activeProgress = { batchId, total: chosen.length, completed: 0, applied: 0, skipped: 0, failed: 0 };

    const t0 = performance.now();
    const results = [];
    const movedPaths = [];

    try {
      for (const op of chosen) {
        if (controller.signal.aborted) {
          results.push({
            opId: op.opId,
            action: dirname(op.currentPath) === dirname(op.proposedPath) ? "rename" : "move",
            source: op.currentPath,
            destination: op.proposedPath,
            status: "skipped",
            reason: "Cancelled by user before this file was processed.",
          });
          activeProgress.skipped++;
          activeProgress.completed++;
          continue;
        }

        const action = dirname(op.currentPath) === dirname(op.proposedPath) ? "rename" : "move";

        // 0. Defense-in-depth: re-enforce explicit plan exclusions before touching any file.
        if (matchesExtensionRule(op.currentName, plan.excludeExts) || (plan.includeExts?.length > 0 && !matchesExtensionRule(op.currentName, plan.includeExts))) {
          results.push({ opId: op.opId, action, source: op.currentPath, destination: op.proposedPath, status: "skipped", reason: "Refused: file matches explicit exclusion rule on approved plan." });
          activeProgress.skipped++;
          activeProgress.completed++;
          continue;
        }

        // 1. Validate source state hasn't drifted since preview!
        if (!existsSync(op.currentPath)) {
          results.push({ opId: op.opId, action, source: op.currentPath, destination: op.proposedPath, status: "failed", reason: "Source file missing or moved after preview." });
          activeProgress.failed++;
          activeProgress.completed++;
          continue;
        }
        let st;
        try {
          st = lstatSync(op.currentPath);
        } catch (err) {
          results.push({ opId: op.opId, action, source: op.currentPath, destination: op.proposedPath, status: "failed", reason: `Cannot inspect source file: ${err.message}` });
          activeProgress.failed++;
          activeProgress.completed++;
          continue;
        }
        if (st.isSymbolicLink() || !st.isFile()) {
          results.push({ opId: op.opId, action, source: op.currentPath, destination: op.proposedPath, status: "skipped", reason: "Source is no longer a regular file." });
          activeProgress.skipped++;
          activeProgress.completed++;
          continue;
        }
        if (st.size !== op.size || Math.floor(st.mtimeMs) !== Math.floor(op.mtimeMs || 0)) {
          results.push({
            opId: op.opId,
            action,
            source: op.currentPath,
            destination: op.proposedPath,
            status: "skipped",
            reason: "File changed after preview — skipped to protect newer edits. Refresh preview to include it.",
          });
          activeProgress.skipped++;
          activeProgress.completed++;
          continue;
        }

        // 2. Never silently overwrite destination!
        let destination = op.proposedPath;
        if (existsSync(destination)) {
          if ((conflictMode || plan.conflictMode) === "rename_suffix") {
            destination = formatUniqueDestination(destination, new Set());
          } else {
            results.push({ opId: op.opId, action, source: op.currentPath, destination, status: "skipped", reason: "Destination already exists — never silently overwritten." });
            activeProgress.skipped++;
            activeProgress.completed++;
            continue;
          }
        }

        // 3. Hash source before move + write-ahead durable journal record ("pending")
        let beforeSha256;
        try {
          beforeSha256 = await ops.hashFile(op.currentPath);
        } catch (err) {
          results.push({ opId: op.opId, action, source: op.currentPath, destination, status: "failed", reason: `Could not read source file (locked or permission denied): ${err.message}` });
          activeProgress.failed++;
          activeProgress.completed++;
          continue;
        }

        const journalId = `j-${batchId}-${op.opId}`;
        journalApi.appendFileJournal({
          id: journalId,
          batchId,
          kind: "apply",
          action,
          source: op.currentPath,
          destination,
          status: "pending",
          at: new Date().toISOString(),
          turnId,
        });

        try {
          const moveMeta = await moveOne(op.currentPath, destination, beforeSha256);
          const afterSha256 = await ops.hashFile(destination);
          const verified = afterSha256 === beforeSha256;
          journalApi.updateFileJournalEntry(journalId, { status: verified ? "applied" : "failed" });
          if (!verified) {
            results.push({ opId: op.opId, journalId, action, source: op.currentPath, destination, status: "failed", reason: "Integrity verification mismatch after move!", beforeSha256, afterSha256, verified: false });
            activeProgress.failed++;
          } else {
            movedPaths.push(op.currentPath, destination);
            results.push({
              opId: op.opId,
              journalId,
              action,
              source: op.currentPath,
              destination,
              status: "applied",
              size: st.size,
              beforeSha256,
              afterSha256,
              verified: true,
              crossVolume: moveMeta.crossVolume,
            });
            activeProgress.applied++;
          }
        } catch (err) {
          journalApi.updateFileJournalEntry(journalId, { status: "failed" });
          results.push({
            opId: op.opId,
            journalId,
            action,
            source: op.currentPath,
            destination,
            status: "failed",
            reason: err?.code === "ENOSPC"
              ? "Insufficient disk space. Original file preserved."
              : err?.code === "EACCES" || err?.code === "EPERM"
                ? "Permission denied or file is locked. Original file preserved."
                : `Move failed: ${err.message}`,
          });
          activeProgress.failed++;
        }
        activeProgress.completed++;
      }
    } finally {
      activeCancel = null;
      activeBatchId = null;
    }

    const appliedCount = results.filter((r) => r.status === "applied").length;
    const skippedCount = results.filter((r) => r.status === "skipped").length;
    const failedCount = results.filter((r) => r.status === "failed").length;
    const verifiedCount = results.filter((r) => r.verified === true).length;

    const batch = {
      batchId,
      planId: plan.planId,
      folderId: plan.folderId,
      folderPath: plan.folderPath,
      request: plan.requestSummary,
      strategy: plan.strategy,
      executedAt: new Date().toISOString(),
      durationMs: Number((performance.now() - t0).toFixed(2)),
      cancelled: controller.signal.aborted,
      status: appliedCount > 0 && failedCount === 0 && !controller.signal.aborted
        ? "completed"
        : appliedCount > 0
          ? "partial"
          : "no_changes",
      counts: {
        requested: chosen.length,
        applied: appliedCount,
        skipped: skippedCount,
        failed: failedCount,
        verified: verifiedCount,
        undone: 0,
      },
      verified: appliedCount === verifiedCount && failedCount === 0,
      operations: results,
    };

    const state = getState();
    state.batches.push(batch);
    persist(state);
    plans.delete(planId);

    // Sync Private Document Intelligence so moved/renamed files never cause stale citations
    let docReconcile = null;
    if (movedPaths.length && typeof onFilesystemChange === "function") {
      try {
        docReconcile = await onFilesystemChange({ folderPaths: [plan.folderPath], movedPaths });
      } catch (err) {
        docReconcile = { ok: false, error: err.message };
      }
    }

    return { batch, docReconcile };
  }

  function classifyJournalState(entry) {
    const srcExists = existsSync(entry.source);
    const dstExists = existsSync(entry.destination);
    if (entry.kind === "undo") {
      if (!srcExists && dstExists) {
        return {
          classification: "confirmed_restored",
          known: "File is present at the original location and absent from the moved location.",
          actions: ["Mark undo resolved after owner review (no replay needed)."],
        };
      }
      if (srcExists && !dstExists) {
        return {
          classification: "confirmed_not_applied",
          known: "Undo did not move the file; it still sits at the moved location.",
          actions: ["Preview undo again to restore safely."],
        };
      }
      if (srcExists && dstExists) {
        return {
          classification: "conflicting_filesystem_state",
          known: "Files exist at BOTH the moved and original locations.",
          actions: ["Compare both files manually before deciding which copy to keep; never auto-overwrite."],
        };
      }
      return {
        classification: "unknown",
        known: "Neither the moved path nor the original path currently exists.",
        actions: ["Check external backups or Recycle Bin before taking action."],
      };
    }
    // kind === "apply"
    if (!srcExists && dstExists) {
      return {
        classification: "confirmed_applied",
        known: "File is already at the destination and absent from the source.",
        actions: ["Accept completed move into batch history (do NOT replay)."],
      };
    }
    if (srcExists && !dstExists) {
      return {
        classification: "confirmed_not_applied",
        known: "File is still at its original source; destination does not exist.",
        actions: ["Refresh preview and re-approve if you still want to move it."],
      };
    }
    if (srcExists && dstExists) {
      return {
        classification: "conflicting_filesystem_state",
        known: "Both source and destination exist (possible interrupted cross-volume copy or external edit).",
        actions: ["Compare SHA-256 checksums manually before removing either copy."],
      };
    }
    return {
      classification: "unknown",
      known: "Neither source nor destination exists on disk.",
      actions: ["Check Recycle Bin or backup storage; Quasnooze will NOT replay automatically."],
    };
  }

  function listRecoveryIssues() {
    const entries = journalApi.loadFileJournal();
    const state = getState();
    const issues = [];

    for (const e of entries) {
      if (e.status !== "pending") continue;
      const recon = classifyJournalState(e);
      issues.push({
        journalId: e.id,
        batchId: e.batchId,
        kind: e.kind,
        action: e.action,
        source: e.source,
        destination: e.destination,
        at: e.at,
        status: recon.classification,
        known: recon.known,
        actions: recon.actions,
        requiresConfirmation: true,
        autoReplayed: false,
        instructions: `${recon.known} Quasnooze will NOT replay uncertain operations automatically.`,
      });
    }

    // Surface any persisted batch operations stuck in verification_failed / recovery_required
    for (const b of state.batches) {
      for (const op of (b.operations || [])) {
        if (op.recoveryRequired || op.status === "verification_failed") {
          issues.push({
            journalId: op.journalId || "",
            batchId: b.batchId,
            kind: "verify",
            action: op.action,
            source: op.source,
            destination: op.destination,
            at: op.undoneAttemptAt || b.executedAt,
            status: "verification_failed",
            known: op.reason || "Post-operation SHA-256 integrity verification failed.",
            actions: ["Inspect both source and destination manually before marking resolved."],
            requiresConfirmation: true,
            autoReplayed: false,
            instructions: "Independent SHA-256 verification failed. The original operation was NOT marked undone.",
          });
        }
      }
      if (b.status === "partial" || b.status === "partially_completed") {
        // Also flag unrecorded or partially completed batches only if no op-level issue already listed
        const hasPendingOrFail = issues.some((i) => i.batchId === b.batchId);
        if (!hasPendingOrFail && (b.counts?.failed || 0) > 0) {
          issues.push({
            journalId: "",
            batchId: b.batchId,
            kind: "batch",
            action: "batch",
            source: b.folderPath,
            destination: b.folderPath,
            at: b.executedAt,
            status: "partially_completed",
            known: `${b.counts.applied} applied, ${b.counts.failed} failed, ${b.counts.skipped} skipped.`,
            actions: ["Retry eligible failed items or preview undo for completed items."],
            requiresConfirmation: true,
            autoReplayed: false,
            instructions: "Batch completed only partially; inspect details before retrying or rolling back.",
          });
        }
      }
    }

    return issues;
  }

  async function previewUndo(batchId) {
    const state = getState();
    const batch = state.batches.find((b) => b.batchId === batchId);
    if (!batch) throw new Error("Batch not found.");
    const items = [];
    for (const op of batch.operations) {
      if (op.status !== "applied") continue;
      if (op.undone) {
        items.push({ opId: op.opId, source: op.source, destination: op.destination, eligible: false, reason: "Already restored." });
        continue;
      }
      if (!existsSync(op.destination)) {
        items.push({ opId: op.opId, source: op.source, destination: op.destination, eligible: false, reason: "Moved file is missing or renamed externally." });
        continue;
      }
      if (existsSync(op.source)) {
        items.push({ opId: op.opId, source: op.source, destination: op.destination, eligible: false, reason: "Another file now occupies the original location (refusing to overwrite)." });
        continue;
      }
      let currentHash = "";
      try {
        currentHash = await ops.hashFile(op.destination);
      } catch (err) {
        items.push({ opId: op.opId, source: op.source, destination: op.destination, eligible: false, reason: `Cannot read file for safety check: ${err.message}` });
        continue;
      }
      if (op.afterSha256 && currentHash !== op.afterSha256) {
        items.push({
          opId: op.opId,
          source: op.source,
          destination: op.destination,
          eligible: false,
          modifiedAfterExecution: true,
          reason: "File was modified after organization — rollback skipped to protect your newer edits.",
        });
        continue;
      }
      items.push({ opId: op.opId, source: op.source, destination: op.destination, eligible: true, size: op.size, reason: "Ready to restore to original location and verify SHA-256." });
    }
    return {
      batchId: batch.batchId,
      request: batch.request,
      executedAt: batch.executedAt,
      eligibleCount: items.filter((i) => i.eligible).length,
      blockedCount: items.filter((i) => !i.eligible).length,
      items,
    };
  }

  async function undoBatch({ batchId, opIds = null }) {
    const state = getState();
    const batch = state.batches.find((b) => b.batchId === batchId);
    if (!batch) throw new Error("Batch not found.");
    const allow = Array.isArray(opIds) && opIds.length ? new Set(opIds) : null;
    const t0 = performance.now();
    const results = [];
    const movedPaths = [];

    for (const op of [...batch.operations].reverse()) {
      if (op.status !== "applied" || op.undone) continue;
      if (allow && !allow.has(op.opId)) continue;

      if (!existsSync(op.destination)) {
        results.push({ opId: op.opId, status: "failed", reason: "Moved file missing or renamed externally." });
        continue;
      }
      if (existsSync(op.source)) {
        results.push({ opId: op.opId, status: "skipped", reason: "Original location now contains another file — refusing to overwrite." });
        continue;
      }
      let curHash;
      try {
        curHash = await ops.hashFile(op.destination);
      } catch (err) {
        results.push({ opId: op.opId, status: "failed", reason: `Cannot read file: ${err.message}` });
        continue;
      }
      if (op.afterSha256 && curHash !== op.afterSha256) {
        results.push({ opId: op.opId, status: "skipped", reason: "File was modified after organization — newer edits preserved." });
        continue;
      }

      const undoJournalId = `ju-${batchId}-${op.opId}-${randomBytes(2).toString("hex")}`;
      journalApi.appendFileJournal({
        id: undoJournalId,
        batchId,
        kind: "undo",
        action: op.action,
        source: op.destination,
        destination: op.source,
        status: "pending",
        at: new Date().toISOString(),
        turnId: null,
      });

      try {
        await moveOne(op.destination, op.source, op.beforeSha256 || curHash);
        if (!existsSync(op.source)) {
          throw new Error("Restored file is missing after move — recovery required.");
        }
        const restoredHash = await ops.hashFile(op.source);
        const verified = Boolean(restoredHash) && (!op.beforeSha256 || restoredHash === op.beforeSha256);

        if (!verified) {
          // CRITICAL P0 FIX: NEVER mark the original journal entry "undone" when verification fails!
          try { journalApi.updateFileJournalEntry(undoJournalId, { status: "failed" }); } catch { /* surface below */ }
          op.undone = false;
          op.recoveryRequired = true;
          op.status = "verification_failed";
          op.undoneAttemptAt = new Date().toISOString();
          op.reason = `Post-restoration SHA-256 mismatch (expected ${String(op.beforeSha256).slice(0, 12)}, got ${String(restoredHash).slice(0, 12)}). Original entry NOT marked undone.`;
          results.push({
            opId: op.opId,
            status: "recovery_required",
            verified: false,
            source: op.source,
            destination: op.destination,
            reason: op.reason,
          });
          continue;
        }

        // Only after independent post-restore SHA-256 verification succeeds do we update journal records.
        let journalOk;
        try {
          const u1 = journalApi.updateFileJournalEntry(undoJournalId, { status: "applied" });
          const u2 = op.journalId ? journalApi.updateFileJournalEntry(op.journalId, { status: "undone" }) : true;
          journalOk = Boolean(u1 && u2);
        } catch {
          journalOk = false;
        }

        if (!journalOk) {
          op.undone = false;
          op.recoveryRequired = true;
          op.undoneAttemptAt = new Date().toISOString();
          op.reason = "File bytes were restored and verified, but journal persistence failed — owner confirmation required.";
          results.push({
            opId: op.opId,
            status: "recovery_required",
            verified: false,
            source: op.source,
            destination: op.destination,
            reason: op.reason,
          });
          continue;
        }

        op.undone = true;
        op.recoveryRequired = false;
        op.undoneAt = new Date().toISOString();
        movedPaths.push(op.destination, op.source);
        results.push({ opId: op.opId, status: "restored", verified: true, source: op.source, destination: op.destination });
      } catch (err) {
        try { journalApi.updateFileJournalEntry(undoJournalId, { status: "failed" }); } catch { /* ignore */ }
        op.recoveryRequired = true;
        op.undone = false;
        op.undoneAttemptAt = new Date().toISOString();
        op.reason = `Rollback failed: ${err.message}`;
        results.push({ opId: op.opId, status: "failed", verified: false, reason: op.reason });
      }
    }

    batch.counts.undone = batch.operations.filter((o) => o.undone).length;
    if (batch.operations.some((o) => o.recoveryRequired)) {
      batch.status = "recovery_required";
      batch.verified = false;
    }
    persist(state);

    let docReconcile = null;
    if (movedPaths.length && typeof onFilesystemChange === "function") {
      try {
        docReconcile = await onFilesystemChange({ folderPaths: [batch.folderPath], movedPaths });
      } catch (err) {
        docReconcile = { ok: false, error: err.message };
      }
    }

    const recoveryRequired = results.filter((r) => r.status === "recovery_required").length;
    const failed = results.filter((r) => r.status === "failed").length;
    const status = recoveryRequired > 0 ? "recovery_required" : (failed > 0 ? "partial" : "undone");
    return {
      batchId,
      status,
      durationMs: Number((performance.now() - t0).toFixed(2)),
      restored: results.filter((r) => r.status === "restored").length,
      skipped: results.filter((r) => r.status === "skipped").length,
      failed,
      recoveryRequired,
      verified: recoveryRequired === 0 && failed === 0,
      results,
      docReconcile,
    };
  }

  async function retryFailed(batchId) {
    const state = getState();
    const batch = state.batches.find((b) => b.batchId === batchId);
    if (!batch) throw new Error("Batch not found.");
    const retryable = batch.operations.filter((o) => o.status === "failed" && existsSync(o.source) && !existsSync(o.destination));
    if (!retryable.length) return { retried: 0, succeeded: 0, failed: 0, message: "No eligible failed operations to retry." };

    let succeeded = 0;
    let failed = 0;
    const movedPaths = [];
    for (const op of retryable) {
      try {
        const beforeHash = await ops.hashFile(op.source);
        await moveOne(op.source, op.destination, beforeHash);
        const afterHash = await ops.hashFile(op.destination);
        if (afterHash !== beforeHash) throw new Error("SHA-256 verification mismatch.");
        op.status = "applied";
        op.beforeSha256 = beforeHash;
        op.afterSha256 = afterHash;
        op.verified = true;
        delete op.reason;
        movedPaths.push(op.source, op.destination);
        succeeded++;
      } catch (err) {
        op.reason = `Retry failed: ${err.message}`;
        failed++;
      }
    }
    batch.counts.applied = batch.operations.filter((o) => o.status === "applied").length;
    batch.counts.failed = batch.operations.filter((o) => o.status === "failed").length;
    batch.counts.verified = batch.operations.filter((o) => o.verified).length;
    batch.status = batch.counts.failed === 0 ? "completed" : "partial";
    persist(state);
    if (movedPaths.length && typeof onFilesystemChange === "function") {
      try { await onFilesystemChange({ folderPaths: [batch.folderPath], movedPaths }); } catch { /* ignore */ }
    }
    return { retried: retryable.length, succeeded, failed };
  }

  function exportBatchSummary(batchId) {
    const state = getState();
    const batch = state.batches.find((b) => b.batchId === batchId);
    if (!batch) throw new Error("Batch not found.");
    // Privacy-conscious export: relative filenames only, zero full personal directory paths!
    return {
      batchId: batch.batchId,
      executedAt: batch.executedAt,
      strategy: batch.strategy,
      status: batch.status,
      verified: batch.verified,
      counts: batch.counts,
      durationMs: batch.durationMs,
      operations: batch.operations.map((o) => ({
        action: o.action,
        from: basename(o.source || ""),
        to: basename(o.destination || ""),
        status: o.undone ? "undone" : o.status,
        verified: Boolean(o.verified),
        reason: o.reason || "",
      })),
    };
  }

  function getOverview() {
    const state = getState();
    return {
      folders: state.folders,
      strategies: STRATEGIES,
      categories: CATEGORIES,
      activeBatch: activeProgress,
      recoveryIssues: listRecoveryIssues(),
      batches: [...state.batches].reverse().map((b) => ({
        batchId: b.batchId,
        folderId: b.folderId,
        folderPath: b.folderPath,
        request: b.request,
        strategy: b.strategy,
        executedAt: b.executedAt,
        durationMs: b.durationMs,
        status: b.status,
        verified: b.verified,
        cancelled: Boolean(b.cancelled),
        counts: b.counts,
      })),
    };
  }

  return {
    approveFolder,
    removeFolder,
    scanFolder,
    createPlan,
    executePlan,
    cancelActiveBatch,
    previewUndo,
    undoBatch,
    retryFailed,
    exportBatchSummary,
    listRecoveryIssues,
    getOverview,
    parseOrganizationRequest,
  };
}
