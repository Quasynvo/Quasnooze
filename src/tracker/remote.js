/**
 * tracker/remote.js — Explicitly authorized GitHub & GitLab tracker adapters (#189).
 *
 * Implements the exact narrow interface defined in `src/tracker/adapter.js`
 * (`list`, `read`, `draft`, `describe`) using only Node built-in globals.
 *
 * Security invariants:
 *  - No egress occurs before explicit setup (`enabled: true`, exact `host`, exact `repo`).
 *  - HTTPS required; plain HTTP is allowed ONLY for explicit loopback test hosts
 *    when `allowLoopbackForTests: true`.
 *  - Owner-supplied credentials stay inside the closure — never logged, never
 *    returned in errors, `describe()`, or ticket data, and never sent to a model.
 *  - `redirect: "manual"` + strict origin check rejects cross-host redirects.
 *  - Bounded response bytes and bounded pagination (`maxPages`, `maxItems`).
 *  - Every write (`draft`) requires a fresh minted approval (`assertWriteApproval`)
 *    and never executes when denied or in unattended mode.
 *  - No bulk mutation, no automatic PR creation, no silent remote fallback.
 */
import {
  TRACKER_CODES,
  TRACKER_LIMITS,
  TrackerError,
  assertTicketId,
  assertWriteApproval,
  defineAdapter,
  hasUnsafeChars,
} from "./adapter.js";

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_PAGES = 5;
const MAX_ITEMS = 100;

function redactToken(text, token) {
  let out = String(text ?? "");
  if (token) out = out.split(token).join("[REDACTED_TOKEN]");
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/(?:ghp|gho|glpat)-[A-Za-z0-9_-]{8,}/g, "[REDACTED_TOKEN]");
}

function validateRemoteSetup({ provider, enabled, host, repo, allowLoopbackForTests = false } = {}) {
  if (!enabled) {
    throw new TrackerError(TRACKER_CODES.DISABLED, `Remote ${provider} tracker is disabled until explicitly enabled.`);
  }
  const cleanHost = String(host ?? "").trim();
  const cleanRepo = String(repo ?? "").trim();
  if (!cleanHost || !cleanRepo) {
    throw new TrackerError(TRACKER_CODES.UNCONFIGURED, `Remote ${provider} tracker needs an approved host and repo.`);
  }
  if (!REPO_RE.test(cleanRepo)) {
    throw new TrackerError(TRACKER_CODES.INVALID, `Invalid repository identifier "${cleanRepo}".`);
  }
  let parsed;
  try {
    parsed = new URL(cleanHost);
  } catch {
    throw new TrackerError(TRACKER_CODES.UNSAFE_PATH, `Invalid tracker host URL "${cleanHost}".`);
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !(allowLoopbackForTests && parsed.protocol === "http:" && isLoopback)) {
    throw new TrackerError(TRACKER_CODES.UNSAFE_PATH, `Remote tracker requires HTTPS (got ${parsed.protocol}).`);
  }
  if (parsed.username || parsed.password) {
    throw new TrackerError(TRACKER_CODES.UNSAFE_PATH, "Credentials must not be embedded in the tracker host URL.");
  }
  return { origin: parsed.origin, repo: cleanRepo };
}

function normalizeRemoteTicket(raw, provider) {
  const rawId = String(raw?.id ?? raw?.iid ?? raw?.number ?? "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const id = assertTicketId(rawId || `${provider}-item`);
  const title = String(raw?.title ?? "").slice(0, TRACKER_LIMITS.titleChars);
  const body = String(raw?.body ?? raw?.description ?? "").slice(0, TRACKER_LIMITS.bodyChars);
  if (hasUnsafeChars(title) || hasUnsafeChars(body)) {
    throw new TrackerError(TRACKER_CODES.INVALID, "Remote ticket contains unsafe control or bidi characters.");
  }
  const labels = Array.isArray(raw?.labels)
    ? raw.labels
        .slice(0, TRACKER_LIMITS.labelCount)
        .map((l) => (typeof l === "string" ? l : String(l?.name ?? "")))
        .filter((l) => l && !hasUnsafeChars(l))
        .map((l) => l.slice(0, TRACKER_LIMITS.labelChars))
    : [];
  return Object.freeze({
    id,
    title,
    status: String(raw?.state ?? "open").slice(0, 32),
    labels: Object.freeze(labels),
    body,
    source: provider,
  });
}

function createRemoteAdapter(provider, opts = {}) {
  const { enabled = false, host, repo, token = "", fetchImpl = globalThis.fetch, allowLoopbackForTests = false, maxPages = 3, maxItems = 50 } = opts;
  const setup = validateRemoteSetup({ provider, enabled, host, repo, allowLoopbackForTests });
  const pageCap = Math.min(Math.max(1, Number(maxPages) || 1), MAX_PAGES);
  const itemCap = Math.min(Math.max(1, Number(maxItems) || 1), MAX_ITEMS);
  const secretToken = String(token ?? "");

  async function requestJson(path, { method = "GET", body = null } = {}) {
    if (typeof fetchImpl !== "function") {
      throw new TrackerError(TRACKER_CODES.UNCONFIGURED, "No fetch implementation available.");
    }
    const url = new URL(path, setup.origin);
    if (url.origin !== setup.origin) {
      throw new TrackerError(TRACKER_CODES.UNSAFE_PATH, "Refused request outside owner-approved tracker origin.");
    }
    const headers = {
      Accept: "application/json",
    };
    if (secretToken) {
      if (provider === "github") {
        headers.Authorization = `Bearer ${secretToken}`;
      } else {
        headers["PRIVATE-TOKEN"] = secretToken;
      }
    }
    if (body !== null) {
      headers["Content-Type"] = "application/json";
    }

    const res = await fetchImpl(url.toString(), {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      redirect: "manual",
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.("location") || "";
      throw new TrackerError(
        TRACKER_CODES.UNSAFE_PATH,
        `Refused redirect (${res.status}) from approved origin${location ? " to another target" : ""}.`,
      );
    }
    if (!res.ok) {
      throw new TrackerError(
        TRACKER_CODES.INVALID,
        redactToken(`Remote ${provider} request failed with HTTP ${res.status}.`, secretToken),
      );
    }
    const rawText = await res.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_RESPONSE_BYTES) {
      throw new TrackerError(TRACKER_CODES.INVALID, `Remote ${provider} response exceeded ${MAX_RESPONSE_BYTES} bytes.`);
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new TrackerError(TRACKER_CODES.INVALID, `Remote ${provider} returned invalid JSON.`);
    }
    return parsed;
  }

  function listPath(page) {
    if (provider === "github") {
      return `/repos/${setup.repo}/issues?per_page=25&page=${page}`;
    }
    return `/api/v4/projects/${encodeURIComponent(setup.repo)}/issues?per_page=25&page=${page}`;
  }

  function itemPath(id) {
    const clean = assertTicketId(id);
    if (provider === "github") {
      return `/repos/${setup.repo}/issues/${encodeURIComponent(clean)}`;
    }
    return `/api/v4/projects/${encodeURIComponent(setup.repo)}/issues/${encodeURIComponent(clean)}`;
  }

  function createPath() {
    if (provider === "github") {
      return `/repos/${setup.repo}/issues`;
    }
    return `/api/v4/projects/${encodeURIComponent(setup.repo)}/issues`;
  }

  return defineAdapter({
    kind: provider,
    describe() {
      return `${provider} tracker (${setup.origin}, repo: ${setup.repo})`;
    },

    async list() {
      const results = [];
      for (let page = 1; page <= pageCap && results.length < itemCap; page += 1) {
        const payload = await requestJson(listPath(page));
        if (!Array.isArray(payload)) {
          throw new TrackerError(TRACKER_CODES.INVALID, `Remote ${provider} list response must be an array.`);
        }
        if (payload.length === 0) break;
        for (const item of payload) {
          if (results.length >= itemCap) break;
          if (provider === "github" && item?.pull_request) continue;
          results.push(normalizeRemoteTicket(item, provider));
        }
        if (payload.length < 25) break;
      }
      return Object.freeze(results);
    },

    async read(id) {
      const payload = await requestJson(itemPath(id));
      return normalizeRemoteTicket(payload, provider);
    },

    async draft({ id, title, body = "", labels = [], approval = null, unattended = false, previewOnly = false } = {}) {
      if (previewOnly) {
        return Object.freeze({
          preview: true,
          provider,
          repo: setup.repo,
          title: String(title ?? "").slice(0, TRACKER_LIMITS.titleChars),
          labels: Object.freeze(Array.isArray(labels) ? labels.slice(0, TRACKER_LIMITS.labelCount).map(String) : []),
          writesPerformed: 0,
        });
      }
      if (unattended) {
        throw new TrackerError(TRACKER_CODES.NO_APPROVAL, "Remote tracker writes are disabled in unattended mode.");
      }
      assertWriteApproval(approval, "tracker_draft");
      if (id) assertTicketId(id);
      const cleanTitle = String(title ?? "").trim().slice(0, TRACKER_LIMITS.titleChars);
      const cleanBody = String(body ?? "").slice(0, TRACKER_LIMITS.bodyChars);
      if (!cleanTitle || hasUnsafeChars(cleanTitle) || hasUnsafeChars(cleanBody)) {
        throw new TrackerError(TRACKER_CODES.INVALID, "Draft title and body must be valid non-empty text.");
      }
      const payload = provider === "github"
        ? { title: cleanTitle, body: cleanBody, labels: labels.slice(0, TRACKER_LIMITS.labelCount) }
        : { title: cleanTitle, description: cleanBody, labels: labels.slice(0, TRACKER_LIMITS.labelCount).join(",") };
      const created = await requestJson(createPath(), { method: "POST", body: payload });
      return normalizeRemoteTicket(created, provider);
    },
  });
}

export function createGitHubTrackerAdapter(opts = {}) {
  return createRemoteAdapter("github", opts);
}

export function createGitLabTrackerAdapter(opts = {}) {
  return createRemoteAdapter("gitlab", opts);
}
