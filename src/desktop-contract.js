/**
 * desktop-contract.js — the versioned JS↔companion command contract (#456).
 *
 * This module is the one place that names every command JavaScript may send
 * to the native Windows companion (`desktop/Companion.cs`), the fields each
 * command carries, and the contract version both sides must agree on. The
 * C# companion mirrors the version string and op list; `test/desktop-contract.test.js`
 * enforces parity in both directions — every op JS sends must have a handler,
 * every handler must be named here, and the versions must match — because
 * the failure this prevents is silent: JS sent `{op:"speaking"}` for
 * clarification prompts for a long time while no `speaking` handler existed,
 * so the question was never spoken and tests stayed green.
 *
 * Rules for changing this contract:
 *   - Adding an op: add it here, add the C# case, bump nothing unless the
 *     shape of an existing op changes incompatibly.
 *   - Changing an op's fields incompatibly: bump DESKTOP_CONTRACT_VERSION
 *     and the C# `DesktopContractVersion` together.
 *   - Unknown ops are refused by the companion with an explicit error
 *     (never silently dropped); the JS side surfaces that error in the
 *     command deck instead of assuming delivery.
 *
 * `abort_type` is the one deliberate asymmetry: it is handled by the typing
 * fast-path reader loop in Companion.cs rather than the `Receive` switch,
 * so cancelling keystrokes never queues behind `SendInput` on the UI
 * thread. It is listed here like every other op.
 */

export const DESKTOP_CONTRACT_VERSION = 1;

/** Every JS→companion op, with the fields the companion reads from it. */
export const DESKTOP_OPS = Object.freeze({
  init: { fields: ["contract", "panel", "root", "node", "launcher", "owner", "brainProvider", "brainModel", "brainLocal", "summonModifiers", "summonKey", "summonLabel"] },
  models_local: { fields: ["names"] },
  answer_local: { fields: ["nonce", "text"] },
  computer_reply: { fields: ["nonce", "text"] },
  working: { fields: [] },
  // `state` carries whatever patch DesktopRuntime.update() is given
  // (phase/text/draft/mic/voice/…); text and draft are the fields read.
  state: { fields: ["text", "draft"] },
  approval: { fields: ["id", "text"] },
  reply: { fields: ["text", "speak"] },
  speaking: { fields: ["text"] },
  action: { fields: ["id", "action", "deadline"] },
  os: { fields: ["id", "kind", "deadline"] },
  abort_type: { fields: ["id"] },
  mute: { fields: [] },
  listen: { fields: [] },
  summon: { fields: [] },
  chat: { fields: [] },
  settings: { fields: [] },
  "new-chat": { fields: [] },
  dictate: { fields: [] },
  show: { fields: [] },
  quit: { fields: [] },
  "set-wake": { fields: ["phrase"] },
  timers: { fields: ["items"] },
  "stop-voice": { fields: [] },
  "voice-selection": { fields: ["id", "wake", "stt", "tts", "language", "wakeEndpoint", "sttEndpoint", "ttsEndpoint"] },
});
