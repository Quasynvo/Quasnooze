import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ONBOARDING_STEPS,
  defaultOnboardingState,
  validateOnboardingPatch,
  detectVoiceProviders,
  collectSystemDiagnostics,
} from "../src/onboarding.js";

test("onboarding state validation clamps steps, enforces telemetry off, rejects bad models/providers", () => {
  const base = defaultOnboardingState();
  assert.equal(ONBOARDING_STEPS.length, 8);
  assert.equal(base.privacy.localOnly, true);
  assert.equal(base.privacy.telemetry, false);

  const next = validateOnboardingPatch({
    currentStep: 99,
    completedSteps: ["welcome", "not-a-real-step", "welcome"],
    skippedSteps: ["voice", "fake"],
    privacy: { localOnly: false, telemetry: true },
    permissions: { fileAccess: true },
    selectedModel: "qwen3:4b",
    selectedVoiceProvider: "local-whisper",
    firstCommandVerified: true,
    firstCommandSummary: "Task created",
  }, base);

  assert.equal(next.currentStep, 7);
  assert.deepEqual(next.completedSteps, ["welcome"]);
  assert.deepEqual(next.skippedSteps, ["voice"]);
  assert.equal(next.privacy.localOnly, false);
  assert.equal(next.privacy.telemetry, false, "telemetry must stay off");
  assert.equal(next.permissions.fileAccess, true);
  assert.equal(next.selectedModel, "qwen3:4b");
  assert.equal(next.selectedVoiceProvider, "local-whisper");
  assert.equal(next.firstCommandVerified, true);

  assert.throws(() => validateOnboardingPatch({ selectedModel: "rm -rf /" }, base), /Invalid model name/);
  assert.throws(() => validateOnboardingPatch({ selectedVoiceProvider: "cloud-hack" }, base), /Unsupported voice provider/);
});

test("detectVoiceProviders enforces localOnly on browser-sr and reports typed fallback always ready", () => {
  const strict = detectVoiceProviders({
    config: { voiceStream: false, voiceStreamUrl: "", whisperUrl: "" },
    calibration: { localOnly: true },
    rootDir: process.cwd(),
  });
  assert.equal(strict.localOnly, true);
  const browserStrict = strict.providers.find((p) => p.id === "browser-sr");
  assert.equal(browserStrict.available, false);
  assert.equal(strict.providers.find((p) => p.id === "typed").available, true);

  const withWhisper = detectVoiceProviders({
    config: { voiceStream: false, voiceStreamUrl: "", whisperUrl: "http://127.0.0.1:8080/inference" },
    calibration: { localOnly: true },
    // No desktop companion here, so Windows does not prefer its native recogniser.
    rootDir: tmpdir(),
  });
  assert.equal(withWhisper.activeLocalProvider, "local-whisper");
});

test("collectSystemDiagnostics returns real host info without fabricating GPU or Ollama", async () => {
  const diag = await collectSystemDiagnostics({
    config: { dataDir: tmpdir(), ollamaUrl: "http://127.0.0.1:19999", voiceStream: false, voiceStreamUrl: "", whisperUrl: "" },
    calibration: { localOnly: true },
    rootDir: process.cwd(),
  });
  assert.ok(diag.os.platform);
  assert.ok(diag.cpu.cores >= 1);
  assert.ok(diag.memory.totalGb > 0);
  assert.equal(diag.ollama.reachable, false);
  assert.equal(diag.deterministicReady, true);
  assert.ok(diag.recommendation.model);
});

test("collectSystemDiagnostics({ includeGpu: false }) skips cold GPU probe cleanly", async () => {
  const fresh = await import(`../src/onboarding.js?nogpu=${Date.now()}`);
  const diag = await fresh.collectSystemDiagnostics({
    config: { dataDir: tmpdir(), ollamaUrl: "http://127.0.0.1:19999", voiceStream: false, voiceStreamUrl: "", whisperUrl: "" },
    calibration: { localOnly: true },
    rootDir: process.cwd(),
    includeGpu: false,
  });
  assert.equal(diag.gpu.skipped, true);
  assert.equal(diag.gpu.detected, false);
  assert.equal(diag.deterministicReady, true);
});

test("onboarding HTTP endpoints persist state, sync privacy, and refuse unconsented model pulls", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qz-onb-"));
  const prevData = process.env.PINCH_DATA;
  const prevKey = process.env.PINCH_KEY;
  const prevProvider = process.env.LLM_PROVIDER;
  process.env.PINCH_DATA = tmp;
  process.env.PINCH_KEY = "";
  process.env.LLM_PROVIDER = "mock";

  // Dynamic import after setting env so config picks up temp data dir.
  const { createQuasnoozeServer } = await import(`../src/server.js?onb=${Date.now()}`);
  const server = createQuasnoozeServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Voice providers endpoint
    const provRes = await fetch(`${base}/api/voice/providers`);
    assert.equal(provRes.status, 200);
    const prov = await provRes.json();
    assert.ok(Array.isArray(prov.providers));
    assert.ok(prov.providers.some((p) => p.id === "typed" && p.available));

    // 2. Diagnostics endpoint
    const diagRes = await fetch(`${base}/api/system/diagnostics`);
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    assert.equal(diag.deterministicReady, true);

    // 3. Onboarding GET/POST persistence
    const get1 = await (await fetch(`${base}/api/onboarding`)).json();
    assert.equal(get1.steps.length, 8);
    const postRes = await fetch(`${base}/api/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        currentStep: 3,
        completedSteps: ["welcome", "privacy", "diagnostics"],
        privacy: { localOnly: true },
      }),
    });
    assert.equal(postRes.status, 200);
    const get2 = await (await fetch(`${base}/api/onboarding`)).json();
    assert.equal(get2.state.currentStep, 3);
    assert.deepEqual(get2.state.completedSteps, ["welcome", "privacy", "diagnostics"]);

    // 4. Unconsented model pull MUST be rejected (HTTP 400)
    const pullNoConsent = await fetch(`${base}/api/onboarding/ollama/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "qwen3:4b", consent: false }),
    });
    assert.equal(pullNoConsent.status, 400);
    const errBody = await pullNoConsent.json();
    assert.match(errBody.error, /consent/i);
  } finally {
    await new Promise((r) => server.close(r));
    if (prevData === undefined) delete process.env.PINCH_DATA; else process.env.PINCH_DATA = prevData;
    if (prevKey === undefined) delete process.env.PINCH_KEY; else process.env.PINCH_KEY = prevKey;
    if (prevProvider === undefined) delete process.env.LLM_PROVIDER; else process.env.LLM_PROVIDER = prevProvider;
    rmSync(tmp, { recursive: true, force: true });
  }
});
