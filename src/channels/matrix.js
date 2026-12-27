/**
 * matrix.js — a dependency-free Matrix client using the Client-Server API.
 *
 * The bridge only reads plaintext m.text events; it does not implement Matrix
 * end-to-end encryption. It starts from an explicit sender allowlist, ignores
 * the first sync timeline so old messages are never replayed at boot, and keeps
 * long-polling while an agent turn is waiting for a human approval reply.
 */
import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { registerSender } from "../outbound.js";
import { createAllowList } from "./auth.js";
import { routeMessage, splitForLimit } from "./router.js";

export const MATRIX_SYNC_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRY_MS = 30_000;
const MAX_SEEN_EVENTS = 2_000;
const MESSAGE_LIMIT = 3_900;
const SYNC_FILTER = JSON.stringify({ room: { timeline: { limit: 20, types: ["m.room.message"] } } });

function isLoopback(hostname) {
  const host = String(hostname || "").replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/** Validate and canonicalise a homeserver base URL (not a client API endpoint). */
export function normalizeMatrixHomeserver(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.length > 2_048) throw new Error("Set MATRIX_HOMESERVER to a valid HTTPS homeserver URL.");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("MATRIX_HOMESERVER must be an absolute HTTP(S) URL.");
  }
  if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error("MATRIX_HOMESERVER must be an HTTP(S) base URL without credentials, query or fragment.");
  }
  if (url.protocol === "http:" && !isLoopback(url.hostname)) {
    throw new Error("MATRIX_HOMESERVER must use HTTPS; plain HTTP is allowed only on loopback.");
  }
  return url.href.replace(/\/+$/, "");
}

function validMatrixUserId(value) {
  return typeof value === "string" && value.length <= 255 && value.startsWith("@") && value.indexOf(":") > 1 && !/[\s\x00-\x1f\x7f]/.test(value);
}

function validRoomId(value) {
  return typeof value === "string" && value.length <= 512 && value.startsWith("!") && !/[\s\x00-\x1f\x7f]/.test(value);
}

function safeErrcode(value) {
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : "";
}

function delay(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    let timer;
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    timer = setTimeout(finish, ms);
    timer.unref?.();
    signal.addEventListener("abort", finish, { once: true });
  });
}

/**
 * Start Matrix with an explicit list of canonical Matrix user IDs. `settings`
 * and the injected I/O functions are exposed for network-free tests; normal
 * application startup uses the frozen config and Node's built-in fetch.
 */
export async function startMatrix(log = console, {
  settings = config.matrix,
  fetchImpl = globalThis.fetch,
  route = routeMessage,
  register = registerSender,
  syncTimeoutMs = MATRIX_SYNC_TIMEOUT_MS,
} = {}) {
  const accessToken = String(settings?.accessToken ?? "").trim();
  if (!accessToken) return null;

  const allowed = createAllowList(settings?.allowedSenders);
  if (!allowed.configured) {
    log.warn?.("matrix: MATRIX_ALLOWED_SENDERS is empty — not connecting. Add full Matrix user IDs; empty means nobody is authorized.");
    return null;
  }
  if (/[\s\x00-\x1f\x7f]/.test(accessToken)) {
    log.warn?.("matrix: MATRIX_ACCESS_TOKEN contains invalid whitespace — not connecting.");
    return null;
  }
  if (typeof fetchImpl !== "function") {
    log.warn?.("matrix: fetch is unavailable — not connecting.");
    return null;
  }

  let homeserver;
  try {
    homeserver = normalizeMatrixHomeserver(settings?.homeserver);
  } catch (err) {
    log.warn?.(`matrix: ${err.message}`);
    return null;
  }

  const api = `${homeserver}/_matrix/client/v3`;
  async function request(path, { method = "GET", body, signal } = {}) {
    let response;
    try {
      response = await fetchImpl(`${api}/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: signal || AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new Error("Matrix request failed (network error or timeout).");
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch {}
    if (!response.ok) {
      const code = safeErrcode(payload?.errcode);
      throw new Error(`Matrix returned HTTP ${response.status}${code ? ` (${code})` : ""}.`);
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error(`Matrix returned an invalid JSON response (HTTP ${response.status}).`);
    }
    return payload;
  }

  let identity;
  try {
    identity = await request("account/whoami");
  } catch (err) {
    log.warn?.(`matrix: could not connect — ${err.message}`);
    return null;
  }
  if (!validMatrixUserId(identity.user_id)) {
    log.warn?.("matrix: homeserver did not return a valid Matrix user ID — not connecting.");
    return null;
  }

  const userId = identity.user_id;
  const syncController = new AbortController();
  const seenEvents = new Set();
  let since = "";
  let stopped = false;
  let pollTask;

  async function sendRoom(target, text) {
    const roomId = String(target ?? "");
    if (!validRoomId(roomId)) throw new Error("Invalid Matrix room ID.");
    for (const part of splitForLimit(String(text ?? ""), MESSAGE_LIMIT)) {
      const txnId = randomUUID();
      await request(`rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`, {
        method: "PUT",
        body: { msgtype: "m.text", body: part },
      });
    }
  }

  function hasSeen(eventId) {
    if (typeof eventId !== "string" || !eventId) return false;
    if (seenEvents.has(eventId)) return true;
    seenEvents.add(eventId);
    if (seenEvents.size > MAX_SEEN_EVENTS) seenEvents.delete(seenEvents.values().next().value);
    return false;
  }

  function dispatch(roomId, event) {
    if (!event || event.type !== "m.room.message" || event.sender === userId || !allowed.has(event.sender)) return;
    const content = event.content;
    if (!content || content.msgtype !== "m.text" || typeof content.body !== "string") return;
    if (content["m.relates_to"]?.rel_type === "m.replace" || hasSeen(event.event_id)) return;
    const text = content.body.trim();
    if (!text) return;

    const sessionId = `matrix-${roomId}`;
    // Do not await an agent turn here: a turn can be parked on an approval
    // prompt. Sync must remain live so the user's yes/no reply can reach router.
    void Promise.resolve()
      .then(() => route({
        channel: "matrix",
        text,
        sessionId,
        target: roomId,
        messageId: event.event_id != null ? String(event.event_id) : null,
        senderId: event.sender != null ? String(event.sender) : "",
        send: (reply) => sendRoom(roomId, reply),
      }))
      .catch(async () => {
        log.warn?.("matrix: message processing failed.");
        try {
          await sendRoom(roomId, "✦ Something jammed. Please try again.");
        } catch {
          log.warn?.("matrix: could not send the error reply.");
        }
      });
  }

  function syncPath() {
    const params = new URLSearchParams({ timeout: String(syncTimeoutMs), filter: SYNC_FILTER });
    if (since) params.set("since", since);
    return `sync?${params.toString()}`;
  }

  async function poll() {
    let retryMs = 1_000;
    while (!stopped) {
      try {
        const response = await request(syncPath(), {
          signal: AbortSignal.any([syncController.signal, AbortSignal.timeout(syncTimeoutMs + 10_000)]),
        });
        if (stopped) break;
        if (typeof response.next_batch !== "string" || !response.next_batch || response.next_batch.length > 8_192) {
          throw new Error("Matrix sync returned an invalid next_batch token.");
        }

        // First sync establishes a cursor. Processing its timeline would replay
        // messages from before this process started, so only later batches run.
        if (!since) {
          since = response.next_batch;
          retryMs = 1_000;
          log.info?.(`matrix: connected as ${userId} — ${allowed.size} allowed sender(s)`);
          continue;
        }

        const joined = response.rooms?.join;
        if (joined && typeof joined === "object" && !Array.isArray(joined)) {
          for (const [roomId, room] of Object.entries(joined)) {
            const events = room?.timeline?.events;
            if (!validRoomId(roomId) || !Array.isArray(events)) continue;
            for (const event of events) dispatch(roomId, event);
          }
        }
        since = response.next_batch;
        retryMs = 1_000;
      } catch (err) {
        if (stopped) break;
        log.warn?.(`matrix sync: ${err.message}`);
        await delay(retryMs, syncController.signal);
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      }
    }
  }

  register("matrix", (target, text) => sendRoom(target, text));
  pollTask = poll();

  return {
    name: "matrix",
    stop() {
      if (!stopped) {
        stopped = true;
        syncController.abort();
      }
      return pollTask;
    },
  };
}
