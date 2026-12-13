import test from "node:test";
import assert from "node:assert/strict";

import { startMatrix, normalizeMatrixHomeserver } from "../src/channels/matrix.js";
import { createApproval, answerApproval } from "../src/agent.js";

const ROOM_ID = "!quasnooze:example.org";
const ALICE = "@alice:example.org";
const BOT = "@quasnooze:example.org";
const SETTINGS = {
  homeserver: "https://matrix.example.org/",
  accessToken: "matrix-test-token",
  allowedSenders: [ALICE],
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

function withTimeout(promise, ms = 2_000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out waiting for Matrix sync")), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function fakeMatrixFetch({ initial = {}, next = {}, onSend = () => {} } = {}) {
  const requests = [];
  let syncCount = 0;
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    requests.push({ url, init });
    if (url.pathname.endsWith("/_matrix/client/v3/account/whoami")) {
      return jsonResponse({ user_id: BOT });
    }
    if (url.pathname.endsWith("/_matrix/client/v3/sync")) {
      syncCount++;
      if (syncCount === 1) return jsonResponse({ next_batch: "cursor-0", ...initial });
      if (syncCount === 2) return jsonResponse({ next_batch: "cursor-1", ...next });
      return new Promise((resolve, reject) => {
        const abort = () => reject(new Error("aborted"));
        if (init.signal.aborted) abort();
        else init.signal.addEventListener("abort", abort, { once: true });
      });
    }
    if (url.pathname.includes("/send/m.room.message/")) {
      onSend({ url, init });
      return jsonResponse({ event_id: "$sent" });
    }
    throw new Error(`unexpected Matrix request: ${url.pathname}`);
  };
  return { fetchImpl, requests };
}

test("Matrix homeserver URLs require HTTPS except for loopback HTTP", () => {
  assert.equal(normalizeMatrixHomeserver("https://matrix.example.org/"), "https://matrix.example.org");
  assert.equal(normalizeMatrixHomeserver("https://example.org/matrix/"), "https://example.org/matrix");
  assert.equal(normalizeMatrixHomeserver("http://127.0.0.1:8008"), "http://127.0.0.1:8008");
  assert.equal(normalizeMatrixHomeserver("http://[::1]:8008"), "http://[::1]:8008");
  for (const value of [
    "",
    "not a URL",
    "http://matrix.example.org",
    "https://user:pass@matrix.example.org",
    "https://matrix.example.org?token=secret",
    "https://matrix.example.org/#fragment",
    "file:///tmp/matrix",
  ]) assert.throws(() => normalizeMatrixHomeserver(value), undefined, value);
});

test("Matrix fails closed before any network request when the sender list is empty", async () => {
  let requests = 0;
  const warnings = [];
  const channel = await startMatrix({ warn: (message) => warnings.push(message) }, {
    settings: { ...SETTINGS, allowedSenders: [] },
    fetchImpl: async () => { requests++; throw new Error("must not connect"); },
    register: () => assert.fail("sender must not be registered"),
  });
  assert.equal(channel, null);
  assert.equal(requests, 0);
  assert.match(warnings.join(" "), /MATRIX_ALLOWED_SENDERS is empty/);
});

test("Matrix ignores the first sync, silently drops unknown senders, and routes only allowlisted text", async () => {
  const routed = [];
  const sent = [];
  let notifyRoute;
  const routedOnce = new Promise((resolve) => { notifyRoute = resolve; });
  const stale = { event_id: "$stale", type: "m.room.message", sender: ALICE, content: { msgtype: "m.text", body: "old command" } };
  const incoming = [
    { event_id: "$stranger", type: "m.room.message", sender: "@stranger:example.org", content: { msgtype: "m.text", body: "do something" } },
    { event_id: "$self", type: "m.room.message", sender: BOT, content: { msgtype: "m.text", body: "echo" } },
    { event_id: "$image", type: "m.room.message", sender: ALICE, content: { msgtype: "m.image", body: "photo" } },
    { event_id: "$edit", type: "m.room.message", sender: ALICE, content: { msgtype: "m.text", body: "* changed", "m.relates_to": { rel_type: "m.replace" } } },
    { event_id: "$allowed", type: "m.room.message", sender: ALICE, content: { msgtype: "m.text", body: "future command" } },
    { event_id: "$allowed", type: "m.room.message", sender: ALICE, content: { msgtype: "m.text", body: "duplicate" } },
  ];
  const { fetchImpl, requests } = fakeMatrixFetch({
    initial: { rooms: { join: { [ROOM_ID]: { timeline: { events: [stale] } } } } },
    next: { rooms: { join: { [ROOM_ID]: { timeline: { events: incoming } } } } },
    onSend: (request) => sent.push(request),
  });
  let registeredName;
  let sender;
  const channel = await startMatrix({ info() {}, warn() {} }, {
    settings: SETTINGS,
    fetchImpl,
    syncTimeoutMs: 5_000,
    register: (name, fn) => { registeredName = name; sender = fn; },
    route: async (message) => { routed.push(message); notifyRoute(message); },
  });

  try {
    assert.equal(channel?.name, "matrix");
    assert.equal(registeredName, "matrix");
    const message = await withTimeout(routedOnce);
    assert.equal(routed.length, 1, "unknown, self, non-text, edited and duplicate events must not route");
    assert.equal(message.text, "future command", "the initial sync timeline must not be replayed");
    assert.equal(message.channel, "matrix");
    assert.equal(message.sessionId, `matrix-${ROOM_ID}`);
    assert.equal(message.target, ROOM_ID);

    await message.send("reply in the same room");
    await sender(ROOM_ID, "scheduled reply");
    assert.equal(sent.length, 2);
    for (const request of sent) {
      assert.equal(request.init.method, "PUT");
      assert.equal(request.init.headers.authorization, `Bearer ${SETTINGS.accessToken}`);
      assert.equal(request.url.searchParams.has("access_token"), false);
      assert.ok(decodeURIComponent(request.url.pathname).includes(`/rooms/${ROOM_ID}/send/m.room.message/`));
      assert.equal(JSON.parse(request.init.body).msgtype, "m.text");
    }
    const syncs = requests.filter(({ url }) => url.pathname.endsWith("/_matrix/client/v3/sync"));
    assert.equal(syncs[0].url.searchParams.has("since"), false);
    assert.equal(syncs[1].url.searchParams.get("since"), "cursor-0");
    assert.match(syncs[0].url.searchParams.get("filter"), /m\.room\.message/);
    assert.equal(requests.every(({ url }) => !url.href.includes(SETTINGS.accessToken)), true, "token must stay out of URLs");
  } finally {
    await channel?.stop();
  }
});

test("Matrix yes/no replies resolve the shared, room-scoped agent approval through the router", async (t) => {
  for (const [reply, expected] of [["yes", true], ["no", false]]) {
    await t.test(`reply ${reply}`, async () => {
      const event = {
        event_id: `$approval-${reply}`,
        type: "m.room.message",
        sender: ALICE,
        content: { msgtype: "m.text", body: reply },
      };
      const sent = [];
      let notifyAck;
      const ackSent = new Promise((resolve) => { notifyAck = resolve; });
      const { fetchImpl } = fakeMatrixFetch({
        next: { rooms: { join: { [ROOM_ID]: { timeline: { events: [event] } } } } },
        onSend: ({ init }) => { sent.push(JSON.parse(init.body).body); notifyAck(); },
      });
      let channel;
      // Matrix uses the room ID as session identity. Create the matching real
      // agent approval before the sync delivers the user's text reply.
      const roomSpecific = `matrix-${ROOM_ID}`;
      const pending = createApproval({ channel: "matrix", sessionId: roomSpecific, description: "write the requested file" });
      try {
        channel = await startMatrix({ info() {}, warn() {} }, {
          settings: SETTINGS,
          fetchImpl,
          syncTimeoutMs: 5_000,
          register() {},
        });
        assert.equal(await withTimeout(pending.promise), expected);
        await withTimeout(ackSent);
        assert.ok(sent.some((text) => expected ? /Allowed/.test(text) : /Denied/.test(text)));
      } finally {
        answerApproval(pending.id, false);
        if (channel) await channel.stop();
      }
    });
  }
});
