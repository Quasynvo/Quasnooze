/**
 * ocr-adapter.js — Opt-in local-only OCR adapter boundary for scanned PDFs,
 * receipts, and screenshots (issue #364).
 *
 * Guarantees:
 *   - zero cloud egress and zero automatic binary/model downloads
 *   - detects image-only PDFs honestly and reports OCR_REQUIRED when no local
 *     engine is supplied or installed
 *   - tags extracted OCR output with `origin: "ocr"` provenance so downstream
 *     callers treat it as lower-confidence untrusted evidence
 */
import { extname } from "node:path";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"]);

/**
 * Heuristic check for image-only / scanned PDFs (contains image XObjects
 * without meaningful text-drawing operators).
 */
export function isScannedPdfBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return false;
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") return false;
  const text = buffer.toString("latin1");
  const hasImageObj = /\/Subtype\s*\/Image\b/.test(text) || /\/XObject\b/.test(text);
  const hasTextOps = /\bBT\b[\s\S]{1,400}\b(?:Tj|TJ)\b/.test(text);
  return hasImageObj && !hasTextOps;
}

/**
 * Determine whether a file requires OCR before indexing.
 */
export function needsLocalOcr(buffer, fileName = "") {
  const ext = extname(String(fileName || "")).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return { required: true, kind: "image" };
  if (ext === ".pdf" && isScannedPdfBuffer(buffer)) return { required: true, kind: "scanned-pdf" };
  return { required: false, kind: "text" };
}

/**
 * Run an optional user-supplied local OCR engine strictly without network calls.
 * Always reports OCR_UNAVAILABLE honestly when no engine is configured.
 *
 * @param {object} input
 * @param {Buffer} input.buffer
 * @param {string} input.fileName
 * @param {((buf: Buffer, meta: {fileName: string, kind: string}) => Promise<{text: string, pages?: number}>|{text: string, pages?: number})|null} [input.engine]
 * @param {number} [input.timeoutMs]
 */
export async function extractWithLocalOcr({ buffer, fileName = "", engine = null, timeoutMs = 15_000 } = {}) {
  const detection = needsLocalOcr(buffer, fileName);
  if (!detection.required) {
    return { status: "NOT_REQUIRED", origin: "native", text: "", pages: 0 };
  }
  if (typeof engine !== "function") {
    return {
      status: "OCR_REQUIRED",
      origin: "ocr",
      kind: detection.kind,
      text: "",
      pages: 0,
      message: "No local OCR engine is configured. Install an optional local engine (e.g. Windows OCR or local Tesseract); Quasnooze never uploads scans to the cloud.",
    };
  }

  let timer;
  try {
    const work = Promise.resolve().then(() => engine(buffer, { fileName, kind: detection.kind }));
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`local OCR timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    const out = await Promise.race([work, timeout]);
    const text = String(out?.text || "").trim();
    return {
      status: text ? "OCR_EXTRACTED" : "OCR_EMPTY",
      origin: "ocr",
      kind: detection.kind,
      confidence: "lower-ocr",
      text,
      pages: Number.isInteger(out?.pages) ? out.pages : (text ? 1 : 0),
    };
  } catch (err) {
    return {
      status: "OCR_ERROR",
      origin: "ocr",
      kind: detection.kind,
      text: "",
      pages: 0,
      message: String(err?.message || err),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
