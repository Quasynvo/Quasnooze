/** Read-only, explicit-file configuration scanner. Never executes or fetches. */
import { relative } from "node:path";
import { realpath } from "node:fs/promises";
import { config } from "../config.js";
import { resolveInWorkspace } from "../tools.js";
import { readVerifiedFile } from "../scan.js";
import { isWithin } from "../path-containment.js";

export const CONFIG_SCAN_LIMITS = Object.freeze({ files: 16, bytesPerFile: 65536, findings: 100, pathLength: 512, lineLength: 4096 });

// Patterns are deliberately narrow, line-based heuristics, not parsers. No
// matched content is ever returned. Keep rules and confidence stable for CI.
export const CONFIG_SCAN_RULES = Object.freeze([
  Object.freeze({ id: "known-secret", severity: "high", block: true, description: "Known credential literal", test: /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/ }),
  Object.freeze({ id: "secret-assignment", severity: "medium", block: false, description: "Possible literal credential assignment", test: /["']?(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\r\n$]{8,}["']/i }),
  Object.freeze({ id: "shell-interpolation", severity: "medium", block: false, description: "Shell interpolation or command substitution", test: /\$\([^\r\n)]{1,512}\)|`[^`\r\n]{1,512}`|\$\{[^}\r\n]{1,256}\}/ }),
  Object.freeze({ id: "broad-trust", severity: "medium", block: false, description: "Broad trust or wildcard permissions", test: /["']?(?:permissions?|allowedTools|allowed_tools|trust|autoApprove)["']?\s*[:=]\s*(?:["']\*["']|\[\s*["']\*["']\s*\]|true)/i }),
  Object.freeze({ id: "remote-installer", severity: "high", block: true, description: "Remote download piped to a shell", test: /\b(?:curl|wget)\b[^\r\n|]{0,1024}https?:\/\/[^\s"'|]{1,512}[^\r\n|]{0,1024}\|\s*(?:(?:ba|z|da|k)?sh|sudo\s+(?:(?:ba|z|da|k)?sh))\b/i }),
]);

function displayPath(path) {
  // Filenames are owner-selected metadata, not file contents. Mask common token
  // shapes and controls so locations cannot forge output or leak known tokens.
  return path.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "?")
    .replace(/(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{16})/g, "[REDACTED]")
    .slice(0, CONFIG_SCAN_LIMITS.pathLength);
}

function failureCode(error) {
  if (error?.name === "SafePathError") return "outside-workspace-or-protected";
  switch (error?.code) {
    case "ENOENT": return "not-found";
    case "EACCES": case "EPERM": return "unreadable";
    case "ELOOP": return "symlink-refused";
    case "NOT_FILE": return "not-a-regular-file";
    case "UNSUPPORTED": return "secure-read-unavailable";
    case "PATH_CHANGED": return "path-changed";
    default: return "read-failed";
  }
}

/** Scan only the provided file paths; directories and glob expansion are not supported. */
export async function scanConfigFiles(paths) {
  const report = { complete: true, files: [], findings: [], notice: "Static heuristics can miss risks and produce false positives; a clean scan is not proof of safety or permission." };
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > CONFIG_SCAN_LIMITS.files) {
    report.complete = false;
    report.files.push({ path: "[selection]", status: "invalid-selection" });
    return report;
  }
  for (let index = 0; index < paths.length; index++) {
    const selected = paths[index];
    let label = `[selection ${index + 1}]`;
    try {
      if (typeof selected !== "string" || !selected.trim() || selected.length > CONFIG_SCAN_LIMITS.pathLength || selected.includes("\0")) {
        throw Object.assign(new Error("invalid selection"), { code: "INVALID" });
      }
      const target = resolveInWorkspace(selected);
      // Resolve again on the descriptor's actual target, not merely the
      // selected path: a swapped parent symlink must not escape the workspace.
      const canonical = await realpath(target);
      resolveInWorkspace(canonical);
      const root = config.workspaceRoots.find((item) => isWithin(item, target));
      label = displayPath(relative(root, target) || ".");
      const { bytes, truncated } = await readVerifiedFile(target, CONFIG_SCAN_LIMITS.bytesPerFile, async (actual) => {
        resolveInWorkspace(actual);
        if (actual !== canonical) throw Object.assign(new Error("changed"), { code: "PATH_CHANGED" });
      });
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (text.includes("\0")) throw new Error("binary");
      } catch {
        report.complete = false;
        report.files.push({ path: label, status: "invalid-text" });
        continue;
      }
      let omitted = false;
      let longLine = false;
      const lines = text.split(/\r\n|\n|\r/);
      for (let line = 0; line < lines.length; line++) {
        if (lines[line].length > CONFIG_SCAN_LIMITS.lineLength) longLine = true;
        const sample = lines[line].slice(0, CONFIG_SCAN_LIMITS.lineLength);
        for (const rule of CONFIG_SCAN_RULES) {
          if (!rule.test.test(sample)) continue;
          if (report.findings.length >= CONFIG_SCAN_LIMITS.findings) { omitted = true; continue; }
          report.findings.push({ path: label, line: line + 1, rule: rule.id, severity: rule.severity, block: rule.block, message: rule.description });
        }
      }
      if (truncated || omitted || longLine) report.complete = false;
      report.files.push({ path: label, status: truncated ? "truncated" : omitted ? "findings-truncated" : longLine ? "line-truncated" : "scanned" });
    } catch (error) {
      report.complete = false;
      report.files.push({ path: label, status: failureCode(error) });
    }
  }
  return report;
}
