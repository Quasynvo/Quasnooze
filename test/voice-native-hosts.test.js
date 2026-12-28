import test from "node:test";
import assert from "node:assert/strict";

import {
  assertLoopbackHostEndpoint,
  describeNativeVoiceHost,
  probeNativeVoiceHost,
} from "../src/voice/native-hosts.js";

test("#348: native voice hosts enforce loopback IPC and honest platform availability", async () => {
  assert.equal(assertLoopbackHostEndpoint("http://127.0.0.1:43120"), "http://127.0.0.1:43120");
  assert.throws(() => assertLoopbackHostEndpoint("https://example.com:43120"), /non-loopback/);

  const mac = describeNativeVoiceHost("darwin");
  assert.equal(mac.supportedPlatform, true);
  assert.equal(mac.implemented, false);
  assert.equal(mac.available, false);
  assert.equal(mac.hardwareValidated, false);
  assert.equal(mac.cloudEgress, false);

  const linuxProbe = await probeNativeVoiceHost({ platform: "linux" });
  assert.equal(linuxProbe.available, false);
  assert.equal(linuxProbe.reason, "HOST_NOT_IMPLEMENTED");

  const winOk = await probeNativeVoiceHost({
    platform: "win32",
    fetchImpl: async () => ({ ok: true, status: 200 }),
  });
  assert.equal(winOk.available, true);
  assert.equal(winOk.hardwareValidated, false);

  const winDown = await probeNativeVoiceHost({
    platform: "win32",
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.equal(winDown.available, false);
  assert.equal(winDown.reason, "UNREACHABLE");
});
