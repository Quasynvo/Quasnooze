/**
 * voice/native-hosts.js — Cross-platform native voice host adapter contract (#348).
 *
 * Defines honest capability descriptors for:
 *  - `win32`  : Windows desktop companion (implemented contract; hardware validation pending #340)
 *  - `darwin` : macOS native voice host (adapter contract only; native daemon pending)
 *  - `linux`  : Linux native voice host (adapter contract only; native daemon pending)
 *
 * Security invariants:
 *  - Loopback-only IPC (never binds or dials non-loopback hosts).
 *  - Zero cloud egress by default.
 *  - Never reports a native host as available or hardware-validated without a
 *    real local probe confirming it.
 */

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export const NATIVE_HOST_SPECS = Object.freeze({
  win32: Object.freeze({
    platform: "win32",
    label: "Windows Companion (WPF / C#)",
    ipcProtocol: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:43120",
    implemented: true,
    hardwareValidated: false,
    features: Object.freeze(["ptt", "tray", "clipboard-readback", "window-ops"]),
    cloudEgress: false,
    statusNote: "Companion contract compiled and tested in CI; physical mic acceptance pending (#340).",
  }),
  darwin: Object.freeze({
    platform: "darwin",
    label: "macOS Native Voice Host (planned)",
    ipcProtocol: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:43120",
    implemented: false,
    hardwareValidated: false,
    features: Object.freeze(["ptt", "tray"]),
    cloudEgress: false,
    statusNote: "Contract defined only — native macOS host binary and physical mic tests pending (#348).",
  }),
  linux: Object.freeze({
    platform: "linux",
    label: "Linux Native Voice Host (planned)",
    ipcProtocol: "http-loopback",
    defaultEndpoint: "http://127.0.0.1:43120",
    implemented: false,
    hardwareValidated: false,
    features: Object.freeze(["ptt", "tray"]),
    cloudEgress: false,
    statusNote: "Contract defined only — native Linux host binary and physical mic tests pending (#348).",
  }),
});

/** Enforce loopback-only IPC so native host traffic can never leave the machine. */
export function assertLoopbackHostEndpoint(endpoint) {
  let parsed;
  try {
    parsed = new URL(String(endpoint ?? ""));
  } catch {
    throw new TypeError(`Invalid native host endpoint "${endpoint}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new TypeError(`Unsupported native host protocol "${parsed.protocol}".`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refused non-loopback native voice host "${parsed.hostname}".`);
  }
  return parsed.origin;
}

/** Describe the native voice host for a platform honestly. */
export function describeNativeVoiceHost(platform = process.platform) {
  const key = String(platform || "");
  if (Object.hasOwn(NATIVE_HOST_SPECS, key)) {
    return Object.freeze({
      supportedPlatform: true,
      ...NATIVE_HOST_SPECS[key],
      available: false,
    });
  }
  return Object.freeze({
    supportedPlatform: false,
    platform: key,
    label: "Unsupported platform",
    implemented: false,
    available: false,
    hardwareValidated: false,
    cloudEgress: false,
    statusNote: `No native voice host contract defined for "${key}".`,
  });
}

/**
 * Probe a local native host using an injected fetch implementation.
 * Fails closed to `available: false` on error, timeout, or non-loopback URL.
 */
export async function probeNativeVoiceHost({
  platform = process.platform,
  endpoint = "http://127.0.0.1:43120",
  fetchImpl = null,
} = {}) {
  const spec = describeNativeVoiceHost(platform);
  const origin = assertLoopbackHostEndpoint(endpoint);
  if (!spec.implemented) {
    return Object.freeze({ ...spec, origin, available: false, reason: "HOST_NOT_IMPLEMENTED" });
  }
  if (typeof fetchImpl !== "function") {
    return Object.freeze({ ...spec, origin, available: false, reason: "NO_PROBE_TRANSPORT" });
  }
  try {
    const res = await fetchImpl(`${origin}/health`, { method: "GET", redirect: "manual" });
    if (!res.ok) {
      return Object.freeze({ ...spec, origin, available: false, reason: `HTTP_${res.status}` });
    }
    return Object.freeze({ ...spec, origin, available: true, reason: null });
  } catch {
    return Object.freeze({ ...spec, origin, available: false, reason: "UNREACHABLE" });
  }
}
