/**
 * tracker/remote.js — explicitly authorized GitHub and GitLab adapters (#189).
 *
 * The local Markdown adapter remains the default. These adapters are opt-in
 * programmatic boundaries: constructing one never performs I/O, and every
 * request is restricted to the exact API origin and repository approved by the
 * caller. Credentials live only in this closure; they are never put in config,
 * previews, ticket results, URLs, or error messages.
 *
 * Writes are deliberately small and explicit: create one issue, add one
 * comment, or replace the labels on one issue. There is no bulk operation,
 * automatic pull-request creation, or fallback to another host/tracker.
 */
import { createHash } from "node:crypto";

import {
  TRACKER_CODES,
  TRACKER_LIMITS,
  TrackerError,
  consumeWriteApproval,
  defineAdapter,
  hasUnsafeChars,
  normalizeTicket,
} from "./adapter.js";

export const REMOTE_TRACKER_LIMITS = Object.freeze({
  maxResponseBytes: 512 * 1024,
  maxPages: 5,
  maxItems: 100,
  maxPageSize: 100,
  repoChars: 240,
});

const PROVIDERS = new Set(["github", "gitlab"]);
const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const REMOTE_ID = /^[1-9][0-9]{0,63}$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/i,
  /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat[_-][A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,})\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function invalid(message) {
  return new TrackerError(TRACKER_CODES.INVALID, message);
}

function unsafe(message) {
  return new TrackerError(TRACKER_CODES.UNSAFE_PATH, message);
}

function noApproval(message) {
  return new TrackerError(TRACKER_CODES.NO_APPROVAL, message);
}

function containsSecret(value, token = "") {
  const text = String(value ?? "");
  let decoded = "";
  try { decoded = decodeURIComponent(text); } catch { /* malformed escapes stay literal */ }
  if (token && (text.includes(token) || (decoded && decoded.includes(token)))) return true;
  return SECRET_PATTERNS.some((pattern) => pattern.test(text) || (decoded && pattern.test(decoded)));
}

function assertSafeContent(value, token, label = "content") {
  if (containsSecret(value, token)) {
    throw invalid(`Refusing ${label}: it contains a credential or authorization value.`);
  }
}

function header(response, name) {
  try {
    if (typeof response?.headers?.get === "function") return response.headers.get(name);
    const headers = response?.headers;
    if (headers && typeof headers === "object") {
      return headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()];
    }
  } catch {
    // A hostile header accessor must not become a credential-bearing error.
  }
  return null;
}

function isLoopback(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname ?? "").toLowerCase());
}

function checkHttpPolicy(parsed, allowLoopbackForTests) {
  if (parsed.protocol === "https:") return;
  if (allowLoopbackForTests === true && parsed.protocol === "http:" && isLoopback(parsed.hostname)) return;
  throw unsafe("Remote trackers require HTTPS; loopback HTTP is available only to explicit fake-transport tests.");
}

function cleanBasePath(pathname, provider) {
  let path = pathname && pathname !== "/" ? pathname.replace(/\/+$/, "") : "";
  if (!path) path = "";
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(path);
  } catch {
    throw unsafe("The approved tracker host contains an unsafe API path.");
  }
  const segments = path.split("/").filter(Boolean);
  if (
    segments.some((segment) => segment === "." || segment === ".." || /%2f|%5c/i.test(segment)) ||
    /[\u0000-\u001f\u007f-\u009f\\]/.test(decodedPath) ||
    decodedPath.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw unsafe("The approved tracker host contains an unsafe API path.");
  }
  if (provider === "gitlab" && !/(?:^|\/)api\/v4$/.test(path)) {
    path = `${path}/api/v4`;
  }
  return path || "";
}

/**
 * Canonicalize an owner/repo (or a repository URL) without contacting it.
 * GitHub requires exactly owner/repo. GitLab also accepts nested groups, but
 * still requires at least a namespace and project. No path is ever accepted
 * from an unapproved repository URL host.
 */
export function canonicalRemoteRepo(provider, input, options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw invalid("Repository canonicalization options must be an object.");
  const { host = null } = options;
  if (!PROVIDERS.has(provider)) throw invalid("Unknown remote tracker provider.");
  const rawValue = String(input ?? "");
  if (/[\r\n\t]/.test(rawValue) || hasUnsafeChars(rawValue)) {
    throw invalid("A bounded, plain-text repository identifier is required.");
  }
  const value = rawValue.trim();
  if (!value || value.length > REMOTE_TRACKER_LIMITS.repoChars) {
    throw invalid("A bounded, plain-text repository identifier is required.");
  }
  assertSafeContent(value, "", "repository identifier");

  let path = value;
  const repositoryUrl = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value);
  if (!repositoryUrl && /^[\\/]/.test(value)) throw invalid("Use owner/repo, not an absolute path.");
  if (repositoryUrl) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw invalid("The repository URL is invalid.");
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw unsafe("Repository URLs must not contain credentials, queries, or fragments.");
    }
    checkHttpPolicy(parsed, false);
    if (host) {
      const approvedHostname = String(host.hostname ?? "").toLowerCase();
      const actualHostname = String(parsed.hostname ?? "").toLowerCase();
      const githubAlias = provider === "github" &&
        ((approvedHostname === "api.github.com" && actualHostname === "github.com") ||
          (approvedHostname === "github.com" && actualHostname === "api.github.com"));
      const gitlabAlias = provider === "gitlab" && approvedHostname === "gitlab.com" && actualHostname === "gitlab.com";
      if (parsed.host !== host.host && !githubAlias && !gitlabAlias) {
        throw unsafe("The repository URL host does not match the approved tracker host.");
      }
    }
    path = parsed.pathname;
    if (provider === "github" && /^\/repos\//i.test(path)) path = path.slice("/repos/".length);
    if (provider === "gitlab" && /^\/api\/v4\/projects\//i.test(path)) {
      throw invalid("Use a GitLab namespace/project repository identifier, not an API project URL.");
    }
    path = path.replace(/^\/+/, "");
  }

  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  const parts = path.split("/");
  if ((provider === "github" && parts.length !== 2) || (provider === "gitlab" && (parts.length < 2 || parts.length > 8))) {
    throw invalid(provider === "github" ? "GitHub repositories must be owner/repo." : "GitLab repositories must be namespace/project.");
  }
  if (parts.some((part) => !part || part === "." || part === ".." || !SEGMENT.test(part))) {
    throw invalid("The repository identifier contains an invalid path segment.");
  }
  const canonical = parts.join("/");
  if (canonical.length > REMOTE_TRACKER_LIMITS.repoChars) throw invalid("The repository identifier is too long.");
  return canonical;
}

/**
 * Validate and canonicalize setup without performing network I/O. `host` is
 * the API base URL approved by the owner; for GitLab a self-hosted base path is
 * retained and `/api/v4` is added when needed.
 */
export function normalizeRemoteSetup(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw invalid("Remote setup options must be an object.");
  const { provider, host, repo, allowLoopbackForTests = false } = options;
  if (!PROVIDERS.has(provider)) throw invalid("Unknown remote tracker provider.");
  const rawHost = String(host ?? "");
  if (/[\r\n\t]/.test(rawHost) || hasUnsafeChars(rawHost)) {
    throw unsafe("The approved tracker host contains control characters.");
  }
  const cleanHost = rawHost.trim();
  if (!cleanHost) throw new TrackerError(TRACKER_CODES.UNCONFIGURED, `Remote ${provider} tracker needs an approved host.`);
  if (cleanHost.length > 2048) throw invalid("The approved tracker host URL is too long.");
  let parsed;
  try {
    parsed = new URL(cleanHost);
  } catch {
    throw unsafe("The approved tracker host URL is invalid.");
  }
  checkHttpPolicy(parsed, allowLoopbackForTests);
  if (parsed.username || parsed.password) {
    throw unsafe("Credentials must not be embedded in the tracker host URL.");
  }
  if (parsed.search || parsed.hash) {
    throw unsafe("The tracker host must not contain a query or fragment.");
  }
  assertSafeContent(cleanHost, "", "tracker host");
  const basePath = cleanBasePath(parsed.pathname, provider);
  const canonicalRepo = canonicalRemoteRepo(provider, repo, { host: parsed });
  return Object.freeze({
    provider,
    origin: parsed.origin,
    host: cleanHost,
    basePath,
    repo: canonicalRepo,
  });
}

function boundedInteger(value, fallback, maximum, label) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) throw invalid(`${label} must be a positive integer.`);
  return Math.min(value, maximum);
}

function responseId(raw, provider) {
  const value = provider === "github" ? raw?.number ?? raw?.id : raw?.iid ?? raw?.id;
  if (value === undefined || value === null || value === "") {
    throw invalid(`Remote ${provider} item has no canonical issue id.`);
  }
  const id = String(value);
  // GitHub's number and GitLab's iid are repository-scoped identifiers. The
  // global database `id` is only a fallback for small deterministic fixtures.
  if (!REMOTE_ID.test(id)) throw invalid(`Remote ${provider} issue id must be a positive integer.`);
  return id;
}

function remoteTicketId(id) {
  const value = String(id ?? "");
  // GitHub issue numbers and GitLab IIDs are repository-scoped positive
  // integers. Do not accept local slugs, signs, decimals, or credential-shaped
  // strings and interpolate them into an API path.
  if (!REMOTE_ID.test(value)) throw unsafe("Invalid remote ticket id.");
  return value;
}

/** Convert one bounded API item to the common ticket shape, refusing bad data. */
export function normalizeRemoteTicket(raw, provider, token = "") {
  if (!PROVIDERS.has(provider)) throw invalid("Unknown remote tracker provider.");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("Remote ticket must be an object.");
  const id = responseId(raw, provider);
  assertSafeContent(id, token, "remote ticket id");
  const title = raw.title;
  const body = raw.body ?? raw.description ?? "";
  const rawLabels = raw.labels === undefined ? [] : raw.labels;
  if (!Array.isArray(rawLabels) || rawLabels.length > TRACKER_LIMITS.labelCount) {
    throw invalid("Remote ticket labels must be an array within the label bound.");
  }
  const labels = rawLabels.map((label) => {
    const value = typeof label === "string" ? label : label?.name;
    if (typeof value !== "string") throw invalid("Remote ticket label must be text.");
    return value;
  });
  for (const value of [title, body, ...labels]) assertSafeContent(value, token, "remote ticket");
  if (typeof title === "string" && /[\r\n]/.test(title)) {
    throw invalid("Remote ticket titles must be one line.");
  }
  let ticket;
  try {
    ticket = normalizeTicket({ id, title, body, labels });
  } catch (error) {
    if (error instanceof TrackerError) throw invalid("Remote ticket failed common ticket validation.");
    throw error;
  }
  const state = raw.state ?? raw.status ?? "open";
  if (typeof state !== "string" || state.length > 32 || /[\r\n]/.test(state) || hasUnsafeChars(state)) {
    throw invalid("Remote ticket state is invalid.");
  }
  assertSafeContent(state, token, "remote ticket state");
  const summary = ticket.body.replace(/\s+/g, " ").trim();
  return Object.freeze({
    ...ticket,
    status: state,
    source: provider,
    summary: summary.slice(0, TRACKER_LIMITS.summaryChars),
    truncated: summary.length > TRACKER_LIMITS.summaryChars,
  });
}

async function readBoundedText(response, maximum) {
  const declared = Number(header(response, "content-length"));
  if (Number.isFinite(declared) && declared > maximum) {
    throw invalid(`Remote response exceeded ${maximum} bytes.`);
  }

  const body = response?.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value ?? "");
        total += bytes.length;
        if (total > maximum) {
          try { await reader.cancel(); } catch { /* the refusal is already final */ }
          throw invalid(`Remote response exceeded ${maximum} bytes.`);
        }
        chunks.push(bytes);
      }
    } finally {
      try { reader.releaseLock?.(); } catch { /* no further action is safe or useful */ }
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let total = 0;
    for await (const value of body) {
      const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value ?? "");
      total += bytes.length;
      if (total > maximum) throw invalid(`Remote response exceeded ${maximum} bytes.`);
      chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  if (typeof response?.text === "function") {
    // Small deterministic fakes often expose only text(). Native fetch uses
    // the streaming branch above, so production responses are bounded while
    // being read rather than after an unbounded buffer is allocated.
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maximum) throw invalid(`Remote response exceeded ${maximum} bytes.`);
    return text;
  }
  if (typeof response?.arrayBuffer === "function") {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maximum) throw invalid(`Remote response exceeded ${maximum} bytes.`);
    return bytes.toString("utf8");
  }
  if (typeof response?.json === "function") {
    const text = JSON.stringify(await response.json());
    if (Buffer.byteLength(text, "utf8") > maximum) throw invalid(`Remote response exceeded ${maximum} bytes.`);
    return text;
  }
  throw invalid("Remote response has no readable body.");
}

function listResult(rows, { provider, setup, truncated }) {
  // Keep the original remote array API (`length`, numeric indexes) while also
  // exposing the local adapter's board fields for common tool callers.
  const tickets = Object.freeze([...rows]);
  Object.defineProperties(rows, {
    tickets: { value: tickets, enumerable: false },
    total: { value: rows.length, enumerable: false },
    truncated: { value: Boolean(truncated), enumerable: false },
    source: { value: provider, enumerable: false },
    origin: { value: setup.origin, enumerable: false },
    repo: { value: setup.repo, enumerable: false },
  });
  return Object.freeze(rows);
}

function previewDigest(payload) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function operationDigest({ operation, provider, origin, repo, target, payload }) {
  // The payload alone is not enough: two comments with the same body can be
  // aimed at different issues. Bind the complete security-relevant request so
  // an approval for one target cannot authorize another target.
  return previewDigest({
    operation,
    provider,
    origin,
    repo,
    target: target === null || target === undefined ? "" : String(target),
    payload,
  });
}

function freezePreview(value) {
  const payload = value.payload ? Object.freeze({
    ...value.payload,
    ...(Array.isArray(value.payload.labels) ? { labels: Object.freeze([...value.payload.labels]) } : {}),
  }) : null;
  return Object.freeze({
    ...value,
    ...(payload ? { payload } : {}),
  });
}

export function createRemoteAdapter(provider, opts = {}) {
  if (!PROVIDERS.has(provider)) throw invalid("Unknown remote tracker provider.");
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) throw invalid("Tracker adapter options must be an object.");
  if (opts.enabled !== true) {
    throw new TrackerError(TRACKER_CODES.DISABLED, `Remote ${provider} tracker is disabled until explicitly enabled.`);
  }
  const setup = normalizeRemoteSetup({
    provider,
    host: opts.host,
    repo: opts.repo,
    allowLoopbackForTests: opts.allowLoopbackForTests === true,
  });
  const fetchImpl = opts.fetchImpl === undefined ? globalThis.fetch : opts.fetchImpl;
  if (opts.token !== undefined && opts.token !== null && typeof opts.token !== "string") {
    throw invalid("Tracker credentials must be supplied as text.");
  }
  const secretToken = String(opts.token ?? "");
  assertSafeContent(setup.origin, secretToken, "approved origin");
  assertSafeContent(setup.repo, secretToken, "approved repository");
  const pageCap = boundedInteger(opts.maxPages, 3, REMOTE_TRACKER_LIMITS.maxPages, "maxPages");
  const itemCap = boundedInteger(opts.maxItems, 50, REMOTE_TRACKER_LIMITS.maxItems, "maxItems");
  const pageSize = boundedInteger(opts.pageSize ?? opts.perPage, 25, REMOTE_TRACKER_LIMITS.maxPageSize, "pageSize");
  const maxResponseBytes = boundedInteger(
    opts.maxResponseBytes,
    REMOTE_TRACKER_LIMITS.maxResponseBytes,
    REMOTE_TRACKER_LIMITS.maxResponseBytes,
    "maxResponseBytes",
  );
  const configuredSessionId = opts.sessionId === undefined || opts.sessionId === null ? null : String(opts.sessionId);

  function urlFor(path) {
    let url;
    try {
      url = new URL(`${setup.origin}${setup.basePath}${path}`);
    } catch {
      throw unsafe("The approved tracker request URL is invalid.");
    }
    const prefix = `${setup.basePath}/`;
    if (url.origin !== setup.origin || !url.pathname.startsWith(prefix) || url.username || url.password) {
      throw unsafe("Refused request outside the owner-approved tracker origin.");
    }
    assertSafeContent(url.toString(), secretToken, "request URL");
    return url;
  }

  async function requestJson(path, { method = "GET", body = null, signal } = {}) {
    if (!["GET", "POST", "PATCH", "PUT"].includes(method)) throw invalid("Unsupported remote tracker method.");
    if (typeof fetchImpl !== "function") {
      throw new TrackerError(TRACKER_CODES.UNCONFIGURED, "No fetch implementation is available; no request was made.");
    }
    const url = urlFor(path);
    const headers = { Accept: "application/json" };
    if (secretToken) {
      if (provider === "github") headers.Authorization = `Bearer ${secretToken}`;
      else headers["PRIVATE-TOKEN"] = secretToken;
    }
    if (provider === "github") headers["X-GitHub-Api-Version"] = "2022-11-28";
    let serialized = null;
    if (body !== null) {
      assertSafeContent(JSON.stringify(body), secretToken, "outbound tracker content");
      serialized = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }

    let response;
    try {
      response = await fetchImpl(url.toString(), {
        method,
        headers,
        body: serialized ?? undefined,
        redirect: "manual",
        ...(signal ? { signal } : {}),
      });
    } catch {
      // Do not propagate transport messages: they can contain headers, URLs,
      // response bodies, or the owner's token.
      throw invalid(`Remote ${provider} request failed; no response data was returned.`);
    }
    if (!response || typeof response !== "object") throw invalid("Remote tracker returned an invalid response.");

    const status = Number(response.status);
    if (response.redirected === true || (status >= 300 && status < 400)) {
      throw unsafe(`Refused remote ${provider} redirect; no redirect was followed.`);
    }
    if (response.url) {
      try {
        const finalUrl = new URL(response.url);
        // A same-origin URL for another repository is still a mismatch. With
        // redirects manual, a real response must be the URL we requested.
        if (finalUrl.href !== url.href || finalUrl.username || finalUrl.password) {
          throw unsafe("Refused a response from a different tracker request origin or path.");
        }
      } catch (error) {
        if (error instanceof TrackerError) throw error;
        throw unsafe("Refused a response with an invalid origin.");
      }
    }
    if (!Number.isInteger(status) || status < 200 || status >= 300 || response.ok === false) {
      throw invalid(`Remote ${provider} request failed with HTTP ${Number.isFinite(status) ? status : "unknown"}.`);
    }

    let rawText;
    try {
      rawText = await readBoundedText(response, maxResponseBytes);
    } catch (error) {
      if (error instanceof TrackerError) throw error;
      throw invalid(`Remote ${provider} response could not be read safely.`);
    }
    if (Buffer.byteLength(rawText, "utf8") > maxResponseBytes) {
      throw invalid(`Remote response exceeded ${maxResponseBytes} bytes.`);
    }
    assertSafeContent(rawText, secretToken, "remote response");
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw invalid(`Remote ${provider} returned invalid JSON.`);
    }
    // Also catch credentials encoded by JSON escaping in a fixture or proxy.
    assertSafeContent(JSON.stringify(parsed), secretToken, "remote response");
    return parsed;
  }

  function collectionPath(page) {
    const query = `per_page=${pageSize}&page=${page}`;
    if (provider === "github") return `/repos/${setup.repo}/issues?${query}`;
    return `/projects/${encodeURIComponent(setup.repo)}/issues?${query}`;
  }

  function itemPath(id) {
    const clean = remoteTicketId(id);
    if (provider === "github") return `/repos/${setup.repo}/issues/${encodeURIComponent(clean)}`;
    return `/projects/${encodeURIComponent(setup.repo)}/issues/${encodeURIComponent(clean)}`;
  }

  function createPath() {
    if (provider === "github") return `/repos/${setup.repo}/issues`;
    return `/projects/${encodeURIComponent(setup.repo)}/issues`;
  }

  function commentPath(id) {
    const clean = remoteTicketId(id);
    if (provider === "github") return `/repos/${setup.repo}/issues/${encodeURIComponent(clean)}/comments`;
    return `/projects/${encodeURIComponent(setup.repo)}/issues/${encodeURIComponent(clean)}/notes`;
  }

  function makePreview(operation, payload, target = null) {
    assertSafeContent(JSON.stringify(payload), secretToken, "preview");
    const sha256 = operationDigest({ operation, provider, origin: setup.origin, repo: setup.repo, target, payload });
    return freezePreview({
      preview: true,
      operation,
      provider,
      origin: setup.origin,
      repo: setup.repo,
      target,
      payload,
      sha256,
      writesPerformed: 0,
    });
  }

  function controlsFor(input, options) {
    const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const extra = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    return {
      approval: extra.approval !== undefined ? extra.approval : source.approval,
      sessionId: extra.sessionId !== undefined ? extra.sessionId : source.sessionId,
      preview: extra.preview !== undefined ? extra.preview : source.preview,
      previewOnly: extra.previewOnly !== undefined ? extra.previewOnly : source.previewOnly,
      unattended: extra.unattended !== undefined ? extra.unattended : source.unattended,
      denied: extra.denied !== undefined ? extra.denied : source.denied,
      approved: extra.approved !== undefined ? extra.approved : source.approved,
    };
  }

  function sessionFor(controls) {
    const supplied = controls.sessionId === undefined || controls.sessionId === null ? "" : String(controls.sessionId);
    if (configuredSessionId !== null && supplied && supplied !== configuredSessionId) {
      throw noApproval("The write session does not match the approved adapter session.");
    }
    const sessionId = configuredSessionId ?? supplied;
    if (!sessionId) throw noApproval("A remote write requires an explicit origin-session approval.");
    return sessionId;
  }

  function authorizeWrite({ operation, tools, controls, payload, target }) {
    const flagPresent = (value) => value !== undefined && value !== null && value !== false;
    const rejected = controls.approved !== undefined && controls.approved !== true;
    if (flagPresent(controls.unattended) || flagPresent(controls.denied) || rejected) {
      throw noApproval("Remote tracker writes are disabled for denied or unattended runs.");
    }
    const sessionId = sessionFor(controls);
    const approval = controls.approval;
    if (!approval || typeof approval !== "object") {
      throw noApproval("Every remote write needs a fresh owner approval; nothing was sent.");
    }
    if (!tools.includes(approval.tool)) {
      throw noApproval(`That approval was not granted for ${operation}. Nothing was sent.`);
    }
    const sha256 = operationDigest({ operation, provider, origin: setup.origin, repo: setup.repo, target, payload });
    if (approval.operation !== operation || approval.previewSha256 !== sha256) {
      throw noApproval("Preview and approve this exact remote operation before writing.");
    }
    // The approval hash is sufficient proof that the preview was bound to
    // this request. If a preview object is also supplied, validate every
    // security-relevant field rather than trusting its display text.
    if (controls.preview && (controls.preview.preview !== true || controls.preview.provider !== provider ||
        controls.preview.sha256 !== sha256 || controls.preview.operation !== operation ||
        controls.preview.origin !== setup.origin || controls.preview.repo !== setup.repo ||
        String(controls.preview.target ?? "") !== String(target ?? "") || controls.preview.writesPerformed !== 0)) {
      throw noApproval("The supplied preview does not match this request.");
    }
    consumeWriteApproval(approval, null, {
      sessionId,
      origin: setup.origin,
      repo: setup.repo,
      operation,
      previewSha256: sha256,
      target: target === null || target === undefined ? "" : String(target),
    });
    return sessionId;
  }

  function draftPayload(ticket) {
    return provider === "github"
      ? { title: ticket.title, body: ticket.body, labels: [...ticket.labels] }
      : { title: ticket.title, description: ticket.body, labels: [...ticket.labels].join(",") };
  }

  async function draft(input = {}, options = {}) {
    let ticket;
    try {
      ticket = normalizeTicket(input);
    } catch (error) {
      if (error instanceof TrackerError && error.code === TRACKER_CODES.UNSAFE_PATH) {
        throw invalid("Draft ticket id is invalid.");
      }
      throw error;
    }
    const controls = controlsFor(input, options);
    const target = ticket.id === null ? null : remoteTicketId(ticket.id);
    const payload = draftPayload(ticket);
    assertSafeContent(JSON.stringify(payload), secretToken, "draft");
    const preview = makePreview("draft", payload, target);
    if (controls.previewOnly === true) {
      return Object.freeze({
        ...preview,
        title: ticket.title,
        body: ticket.body,
        labels: ticket.labels,
        writesPerformed: 0,
      });
    }
    authorizeWrite({ operation: "draft", tools: ["tracker_draft", "tracker_draft_ticket"], controls, payload, target });
    const created = await requestJson(createPath(), { method: "POST", body: payload, signal: opts.signal });
    const normalized = normalizeRemoteTicket(created, provider, secretToken);
    return Object.freeze({
      ...normalized,
      ticket: Object.freeze({ ...normalized }),
      bytes: Buffer.byteLength(JSON.stringify(payload), "utf8"),
      writesPerformed: 1,
    });
  }

  async function list() {
    const rows = [];
    let truncated = false;
    for (let page = 1; page <= pageCap && rows.length < itemCap; page += 1) {
      const payload = await requestJson(collectionPath(page), { signal: opts.signal });
      if (!Array.isArray(payload)) throw invalid(`Remote ${provider} list response must be an array.`);
      if (payload.length > pageSize) throw invalid(`Remote ${provider} returned more than the requested page size.`);
      if (payload.length === 0) break;
      let stoppedAtCap = false;
      for (const item of payload) {
        if (rows.length >= itemCap) { stoppedAtCap = true; break; }
        if (provider === "github" && item?.pull_request) continue;
        rows.push(normalizeRemoteTicket(item, provider, secretToken));
      }
      if (stoppedAtCap) { truncated = true; break; }
      if (rows.length >= itemCap) {
        // A short page proves there is no next page. A full page may have one,
        // so report truncation conservatively without exceeding the bound.
        truncated = payload.length === pageSize;
        break;
      }
      if (payload.length < pageSize) break;
      if (page === pageCap) truncated = true;
    }
    return listResult(rows, { provider, setup, truncated });
  }

  async function read(id) {
    const payload = await requestJson(itemPath(id), { signal: opts.signal });
    return normalizeRemoteTicket(payload, provider, secretToken);
  }

  function commentInput(input, options) {
    const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const extra = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    const id = extra.id ?? source.id;
    const body = extra.body !== undefined ? extra.body : source.body;
    if (typeof body !== "string" || !body.trim() || body.length > TRACKER_LIMITS.bodyChars) {
      throw invalid("A comment needs a non-empty body within the ticket body limit.");
    }
    assertSafeContent(body, secretToken, "comment");
    return { id: remoteTicketId(id), body, controls: controlsFor(source, extra) };
  }

  async function comment(input = {}, options = {}) {
    const { id, body, controls } = commentInput(input, options);
    const payload = { body };
    const preview = makePreview("comment", payload, id);
    if (controls.previewOnly === true) return preview;
    authorizeWrite({ operation: "comment", tools: ["tracker_comment"], controls, payload, target: id });
    const created = await requestJson(commentPath(id), { method: "POST", body: payload, signal: opts.signal });
    if (!created || typeof created !== "object" || Array.isArray(created)) throw invalid("Remote comment response is invalid.");
    assertSafeContent(JSON.stringify(created), secretToken, "remote comment");
    const commentId = created.id === undefined || created.id === null ? null : String(created.id);
    if (commentId !== null && !REMOTE_ID.test(commentId)) {
      throw invalid("Remote comment returned an invalid id.");
    }
    return Object.freeze({
      ok: true,
      operation: "comment",
      issueId: id,
      commentId,
      body,
      writesPerformed: 1,
    });
  }

  function labelsInput(input, options) {
    const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const extra = options && typeof options === "object" && !Array.isArray(options) ? options : {};
    const id = remoteTicketId(extra.id ?? source.id);
    const rawLabels = extra.labels !== undefined ? extra.labels : source.labels;
    if (!Array.isArray(rawLabels) || rawLabels.length > TRACKER_LIMITS.labelCount || rawLabels.some((label) => typeof label !== "string")) {
      throw invalid(`Labels must be an array of at most ${TRACKER_LIMITS.labelCount} strings.`);
    }
    const ticket = normalizeTicket({ id, title: "label preview", labels: rawLabels });
    return { id, labels: [...ticket.labels], controls: controlsFor(source, extra) };
  }

  async function setLabels(input = {}, options = {}) {
    const { id, labels, controls } = labelsInput(input, options);
    const payload = provider === "github" ? { labels } : { labels: labels.join(",") };
    const preview = makePreview("setLabels", payload, id);
    if (controls.previewOnly === true) return Object.freeze({ ...preview, labels: Object.freeze([...labels]) });
    authorizeWrite({ operation: "setLabels", tools: ["tracker_set_labels", "tracker_update_labels"], controls, payload, target: id });
    const updated = await requestJson(itemPath(id), {
      method: provider === "github" ? "PATCH" : "PUT",
      body: payload,
      signal: opts.signal,
    });
    const normalized = normalizeRemoteTicket(updated, provider, secretToken);
    return Object.freeze({ ...normalized, writesPerformed: 1 });
  }

  const base = defineAdapter({
    kind: provider,
    describe: () => `${provider} tracker (${setup.origin}, repo: ${setup.repo})`,
    list,
    read,
    draft,
  });
  return Object.freeze({
    ...base,
    provider,
    origin: setup.origin,
    repo: setup.repo,
    comment,
    setLabels,
    updateLabels: setLabels,
    previewDraft: (input) => draft(input, { previewOnly: true }),
    previewComment: (input) => comment(input, { previewOnly: true }),
    previewLabels: (input) => setLabels(input, { previewOnly: true }),
  });
}

export function createGitHubTrackerAdapter(opts = {}) {
  return createRemoteAdapter("github", opts);
}

export function createGitLabTrackerAdapter(opts = {}) {
  return createRemoteAdapter("gitlab", opts);
}

export function createTrackerAdapter(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw invalid("Tracker adapter options must be an object.");
  }
  const { provider, ...opts } = options;
  if (provider === "github") return createGitHubTrackerAdapter(opts);
  if (provider === "gitlab") return createGitLabTrackerAdapter(opts);
  throw invalid("provider must be github or gitlab.");
}
