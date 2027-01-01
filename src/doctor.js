/**
 * doctor.js — what this install can actually do right now.
 *
 * `pinch doctor` (scripts/setup.js --check) verifies an install in prose, for a person setting
 * Quasnooze up. This is the other half: the same questions asked so that a machine can read the
 * answers, plus the two things setup.js never looked at —
 *
 *   • a provider matrix built from real requests, with status codes and latencies. Note that
 *     `brain.probe()` cannot answer this: openai's probe only checks that a key is configured, so a
 *     dead cloud endpoint reads as healthy there. Here the endpoint is actually called.
 *   • whether this install would survive its provider failing. The plan a turn will use is printed,
 *     and a single-provider setup says so plainly instead of looking fine until the day it is not.
 *
 * The `regressed` flag is borrowed from agent-reach's doctor: the previous run is kept, so a check
 * that used to pass and now fails is called out as a regression rather than as a status quo.
 */
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, accessSync, constants } from "node:fs";
import { join } from "node:path";
import { classify } from "./failure.js";
import { deriveReadiness } from "./readiness.js";
import { localEngineDoctorLine } from "./voice/local-stt.js";
import { openRouterAttributionHeaders } from "./providers.js";

export const SCHEMA_VERSION = 1;

export const STATUS = Object.freeze({ OK: "ok", WARN: "warn", FAIL: "fail", SKIP: "skip" });

const TIMEOUT_MS = 2500;

/** Small fetch wrapper: never throws, always reports what happened and how long it took. */
async function probe(url, { headers = {}, timeout = TIMEOUT_MS } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, { method: "GET", redirect: "error", headers, signal: AbortSignal.timeout(timeout) });
    const ms = Date.now() - started;
    const text = res.ok ? await res.text().catch(() => "") : "";
    return { ok: res.ok, status: res.status, ms, body: text };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - started, error: classify(err), failure: String(err?.message || err) };
  }
}

/** The requests the doctor makes, isolated so tests can answer them without a network. */
export function defaultProbes() {
  return {
    async ollama(cfg) {
      const result = await probe(`${cfg.llm.ollamaUrl}/api/tags`);
      if (!result.ok) return result;
      let models = [];
      let modelDetails = [];
      try {
        const listed = JSON.parse(result.body).models || [];
        models = listed.map((m) => m.name);
        // Digest/quantisation for the latency baseline artifact (src/baseline.js):
        // two runs on "the same model name" are not comparable if the digests differ.
        modelDetails = listed.map((m) => ({
          name: m.name,
          digest: typeof m.digest === "string" ? m.digest : null,
          quantization: m.details?.quantization_level || null,
          parameter_size: m.details?.parameter_size || null,
          family: m.details?.family || null,
        }));
      } catch {
        return { ...result, ok: false, parseError: true };
      }
      return { ...result, models, modelDetails };
    },

    async openai(cfg) {
      if (!cfg.llm.openaiKey) return { ok: false, status: 0, configured: false };
      const result = await probe(`${cfg.llm.openaiBaseUrl}/models`, {
        headers: {
          authorization: `Bearer ${cfg.llm.openaiKey}`,
          ...openRouterAttributionHeaders(cfg.llm.openaiBaseUrl),
        },
      });
      // An OpenAI-compatible server is not required to implement /models. A 404 there means
      // "reachable, but this endpoint does not answer that question" — not a broken endpoint.
      if (result.status === 404 || result.status === 405) {
        return { ...result, ok: true, modelsUnsupported: true };
      }
      if (!result.ok) return result;
      let models = [];
      try {
        models = (JSON.parse(result.body).data || []).map((m) => m.id);
      } catch {
        models = [];
      }
      return { ...result, models };
    },

    async voice(cfg) {
      if (!cfg.whisperUrl) return { configured: false };
      const result = await probe(`${cfg.whisperUrl}/`, { timeout: 1500 });
      return { configured: true, ...result };
    },
  };
}

/**
 * Is another writer holding the data directory right now?
 *
 * The terminal, the panel and the Windows host share one store, so "someone is
 * writing" is a normal state that is worth naming rather than a fault. What is
 * worth a warning is a lock file left by a process that no longer exists: the
 * next write reclaims it, but a person looking at an unexpected lock should be
 * told which pid it belonged to instead of guessing (issue #320).
 */
function storeLockCheck(cfg) {
  const lockFile = join(cfg.dataDir, ".writer.lock");
  let raw;
  try {
    raw = readFileSync(lockFile, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return check("writers", "Writer lock", STATUS.OK, "no other process is writing");
    return check("writers", "Writer lock", STATUS.WARN, `${lockFile} is unreadable: ${err.message}`, "Nothing is lost; the next write recreates it. Delete the file if writes keep failing.");
  }
  let holder = null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") holder = parsed;
  } catch { /* reported below as an unreadable lock */ }
  if (!holder) {
    return check("writers", "Writer lock", STATUS.WARN, `${lockFile} exists but cannot be read`, "A writer that died mid-create leaves this. Delete it; the next write continues.");
  }
  const alive = (() => {
    if (typeof holder.pid !== "number") return false;
    try { process.kill(holder.pid, 0); return true; } catch (err) { return err && err.code === "EPERM"; }
  })();
  const since = holder.startedAt ? ` since ${holder.startedAt}` : "";
  return alive
    ? check("writers", "Writer lock", STATUS.OK, `pid ${holder.pid}${since} is writing${holder.label ? ` (${holder.label})` : ""} — a second writer waits, it does not overwrite`, "Normal when two surfaces are open at once. Nothing to do.")
    : check(
        "writers",
        "Writer lock",
        STATUS.WARN,
        `${lockFile} is left over from pid ${holder.pid}${since}, which is gone`,
        "The next write reclaims it automatically and says so; delete the file if you would rather not wait.",
        { code: "STALE_LOCK" },
      );
}

function check(id, title, status, detail, hint = null, extra = {}) {
  return { id, title, status, detail, hint, ...extra };
}

/** Node major version this package supports, read from the engines field lazily. */
function nodeFloor(pkg) {
  const raw = pkg?.engines?.node || ">=22";
  const major = Number((/>=?\s*(\d+)/.exec(raw) || [])[1] || 22);
  return Number.isFinite(major) ? major : 22;
}

function readState(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && parsed.checks ? parsed : { checks: {} };
  } catch {
    return { checks: {} };
  }
}

function writeState(path, report) {
  try {
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
    const checks = {};
    for (const row of report.checks) if (row.status !== STATUS.SKIP) checks[row.id] = { status: row.status, at: report.generated_at };
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ schema_version: SCHEMA_VERSION, checks }, null, 2)}\n`, { mode: 0o600 });
    try {
      renameSync(tmp, path);
    } catch (err) {
      try { unlinkSync(tmp); } catch { /* best-effort cleanup */ }
      throw err;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Run every check.
 *
 * @param cfg      the frozen config object (injected in tests)
 * @param probes   the request layer (injected in tests)
 * @param network  false makes the provider checks SKIP, for an offline machine
 * @param statePath where the previous run is remembered; null disables regression tracking
 * @param companion a DesktopRuntime snapshot from an in-process caller, when one can see
 *                  it. Left null, voice readiness is reported as not-verified — the
 *                  companion's state is never guessed from outside its process.
 */
export async function runDoctor({
  cfg,
  pkg = null,
  probes = defaultProbes(),
  plan = null,
  network = true,
  companion = null,
  statePath = cfg?.dataDir ? join(cfg.dataDir, "doctor-state.json") : null,
  now = Date.now(),
  nodeVersion = process.version,
} = {}) {
  if (!cfg) throw new Error("runDoctor needs a config object");
  const checks = [];
  const previous = statePath ? readState(statePath) : { checks: {} };

  /* ── runtime ─────────────────────────────────────────────────────────── */
  const nodeMajor = Number(String(nodeVersion).replace(/^v/, "").split(".")[0]);
  const floor = nodeFloor(pkg);
  checks.push(
    nodeMajor >= floor
      ? check("runtime", "Node runtime", STATUS.OK, `${nodeVersion} (needs >=${floor})`)
      : check("runtime", "Node runtime", STATUS.FAIL, `${nodeVersion} is older than the supported >=${floor}`, `Upgrade Node; Quasnooze uses APIs that do not exist in ${nodeVersion}.`),
  );

  /* ── security posture: the two settings that bite ────────────────────── */
  const keySet = Boolean(cfg.authKey);
  const autoApprove = Boolean(cfg.autoApprove);
  // Name the variables the way .env.example and `npm run setup` spell them.
  // config.js reads the legacy PINCH_* names, so both work (brand-config.js
  // mirrors them), but a hint the user cannot find in their own .env is a hint
  // that costs them a search.
  const accessProblems = [
    keySet ? null : "QUASNOOZE_KEY is empty, so anything that can reach the port can use the assistant. Set one in .env.",
    autoApprove ? "QUASNOOZE_AUTO_APPROVE=true lets the assistant act without asking. Turn it off unless you are watching." : null,
  ].filter(Boolean);
  checks.push(
    accessProblems.length
      ? check(
          "security",
          "Access control",
          STATUS.WARN,
          [keySet ? "access key set" : "no access key", autoApprove ? "actions auto-approved" : "actions ask first"].join(" · "),
          accessProblems.join(" "),
        )
      : check("security", "Access control", STATUS.OK, "access key required, actions ask first"),
  );

  /* ── data directory: writable, and not world-readable ────────────────── */
  try {
    mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
    accessSync(cfg.dataDir, constants.W_OK);
    const mode = statSync(cfg.dataDir).mode & 0o777;
    // Mode bits are a POSIX idea. On Windows, Node reports 0o666 for essentially
    // anything on NTFS regardless of its ACL, so this check warned on every
    // Windows machine and then advised `chmod 700` — a command that platform
    // does not have. Reporting "cannot tell" is honest; a permanent false alarm
    // teaches people to ignore the doctor.
    const posix = process.platform !== "win32";
    const open = posix && (mode & 0o077) !== 0;
    checks.push(
      open
        ? check("data", "Data directory", STATUS.WARN, `${cfg.dataDir} is mode ${mode.toString(8)}`, `Sessions and memory are readable by other users on this machine. chmod 700 ${cfg.dataDir}`)
        : posix
          ? check("data", "Data directory", STATUS.OK, `${cfg.dataDir} writable, mode ${mode.toString(8)}`)
          : check("data", "Data directory", STATUS.OK, `${cfg.dataDir} writable · permissions are NTFS ACLs here, not mode bits`),
    );
  } catch (err) {
    checks.push(check("data", "Data directory", STATUS.FAIL, `${cfg.dataDir} is not writable: ${err.message}`, "Fix the path or its permissions in .env (PINCH_DATA); nothing can be saved until this works."));
  }

  checks.push(storeLockCheck(cfg));

  /* ── the brain: configured, then actually reachable ──────────────────── */
  const provider = cfg.llm.provider;
  const model = provider === "openai" ? cfg.llm.openaiModel : provider === "cli" ? (cfg.llm.cliPreset?.id || "cli") : provider === "mock" ? "mock" : cfg.llm.ollamaModel;
  checks.push(check("brain", "Selected brain", STATUS.OK, `${provider} / ${model}`));
  // Selected model's digest/quantisation when the probe reported it, for the baseline.
  let modelInfo = null;

  if (!network) {
    checks.push(check("provider.ollama", "Ollama endpoint", STATUS.SKIP, "network checks disabled (--no-network)"));
    checks.push(check("provider.openai", "Cloud endpoint", STATUS.SKIP, "network checks disabled (--no-network)"));
  } else {
    const local = await probes.ollama(cfg);
    if (local.ok) {
      modelInfo = (local.modelDetails || []).find(
        (m) => m.name === cfg.llm.ollamaModel || m.name === `${cfg.llm.ollamaModel}:latest`,
      ) || null;
      const has = (local.models || []).includes(cfg.llm.ollamaModel) || (local.models || []).includes(`${cfg.llm.ollamaModel}:latest`);
      checks.push(
        has
          ? check("provider.ollama", "Ollama endpoint", STATUS.OK, `HTTP ${local.status} in ${local.ms}ms · ${local.models.length} model(s) · ${cfg.llm.ollamaModel} present`)
          : check("provider.ollama", "Ollama endpoint", STATUS.WARN, `HTTP ${local.status} in ${local.ms}ms · ${local.models.length} model(s), but ${cfg.llm.ollamaModel} is not one of them`, `ollama pull ${cfg.llm.ollamaModel}`, { code: "MODEL_MISSING" }),
      );
    } else {
      const why = local.parseError ? `HTTP ${local.status} but the body was not JSON` : `no answer from ${cfg.llm.ollamaUrl} (${local.error?.code || local.failure || `HTTP ${local.status}`})`;
      checks.push(check("provider.ollama", "Ollama endpoint", STATUS.FAIL, why, "Start it with `ollama serve`, or point OLLAMA_URL somewhere that is running."));
    }

    const cloud = await probes.openai(cfg);
    if (!cloud.configured) {
      checks.push(check("provider.openai", "Cloud endpoint", STATUS.SKIP, "no OPENAI_API_KEY configured"));
    } else if (cloud.ok) {
      const detail = cloud.modelsUnsupported
        ? `HTTP ${cloud.status} in ${cloud.ms}ms · reachable (this endpoint has no /models list)`
        : `HTTP ${cloud.status} in ${cloud.ms}ms · ${cloud.models.length} model(s)`;
      checks.push(check("provider.openai", "Cloud endpoint", STATUS.OK, detail));
    } else {
      const failure = cloud.error || classify(new Error(cloud.failure || "unknown"));
      checks.push(check("provider.openai", "Cloud endpoint", STATUS.FAIL, `HTTP ${cloud.status || "—"} in ${cloud.ms}ms → ${failure.code}`, failure.hint, { code: failure.code }));
    }
  }

  /* ── routing: would a turn survive losing its provider? ───────────────── */
  const hops = plan || [{ provider, model, role: "primary" }];
  const second = hops.find((hop) => hop.role !== "primary");
  checks.push(
    second
      ? check("routing", "Turn resilience", STATUS.OK, `${hops.map((h) => h.provider).join(" → ")} (fallback: ${second.provider})`)
      : check(
          "routing",
          "Turn resilience",
          STATUS.WARN,
          `single provider (${provider}) — a 429, 5xx or refused connection has nowhere to go`,
          provider === "ollama"
            ? "Set LLM_FALLBACK=openai to survive an Ollama outage. That sends the turn's history to the cloud endpoint, so it stays off by default."
            : "Set LLM_FALLBACK=ollama to fall back to a local model when the cloud fails.",
          { code: "SINGLE_PROVIDER" },
        ),
  );

  /* ── voice, if it is configured at all ───────────────────────────────── */
  if (!network) {
    checks.push(check("voice", "Voice transcription", STATUS.SKIP, "network checks disabled (--no-network)"));
  } else if (!cfg.whisperUrl) {
    // No HTTP transcription configured: report the on-device engine from
    // filesystem detection alone (never launched); selected-but-missing warns
    // with the fix named, unselected stays a quiet skip.
    const [voiceStatus, voiceMessage] = localEngineDoctorLine({
      engine: cfg.localSttEngine || "",
      binary: cfg.localSttBinary || null,
      model: cfg.localSttModel || null,
    });
    checks.push(check(
      "voice",
      "Voice transcription",
      voiceStatus === "ok" ? STATUS.OK : voiceStatus === "warn" ? STATUS.WARN : STATUS.SKIP,
      voiceStatus === "skip" ? "no WHISPER_URL configured (optional)" : voiceMessage,
      voiceStatus === "warn" ? "Falls back to buffered/typed until the engine is installed." : undefined,
    ));
  } else {
    const voice = await probes.voice(cfg);
    checks.push(
      voice.ok
        ? check("voice", "Voice transcription", STATUS.OK, `${cfg.whisperUrl} answered in ${voice.ms}ms`)
        : check("voice", "Voice transcription", STATUS.WARN, `${cfg.whisperUrl} did not answer (${voice.failure || `HTTP ${voice.status}`})`, "Voice notes fall back to text until this service is up."),
    );
  }

  /* ── channel configuration, presence only ────────────────────────────── */
  const channels = [
    ["telegram", Boolean(cfg.telegram?.token)],
    ["discord", Boolean(cfg.discord?.token)],
    ["slack", Boolean(cfg.slack?.token)],
    ["matrix", Boolean(cfg.matrix?.accessToken)],
    ["whatsapp", Boolean(cfg.whatsapp?.enabled)],
  ].filter(([, on]) => on).map(([name]) => name);
  checks.push(
    channels.length
      ? check("channels", "Messaging channels", STATUS.OK, `${channels.length} configured: ${channels.join(", ")}`)
      : check("channels", "Messaging channels", STATUS.SKIP, "none configured — the web panel still works"),
  );

  /* ── instruction-only skills (issue #151) ─────────────────────────────── */
  // Presence only: the doctor reports where the registry is and whether the
  // owner has enabled anything, and names every refused file by reason. It does
  // not load notes, does not evaluate them and cannot enable anything — the
  // report is a description of a directory, and the directory is data.
  const skillsDir = String(cfg.skillsDir ?? "").trim();
  if (!skillsDir) {
    checks.push(check("skills", "Instruction skills", STATUS.SKIP, "none configured (QUASNOOZE_SKILLS_DIR is empty)"));
  } else if (cfg.skillsMode === "off") {
    checks.push(check("skills", "Instruction skills", STATUS.OK, `${skillsDir} configured, mode off — nothing loads`));
  } else {
    try {
      const { scanSkills } = await import("./skills/loader.js");
      const scan = scanSkills({ value: skillsDir, workspaceRoots: cfg.workspaceRoots });
      if (!scan.dir) {
        checks.push(check("skills", "Instruction skills", STATUS.WARN, `${skillsDir} is not usable (${scan.reason})`, scan.detail ?? undefined, { code: "SKILLS_UNUSABLE" }));
      } else {
        const enabled = scan.skills.filter((s) => s.state === "enabled").length;
        const changed = scan.skills.filter((s) => s.state === "changed").length;
        const detail = `${scan.skills.length} manifest(s) · ${enabled} enabled · mode ${cfg.skillsMode || "auto"}`;
        if (scan.rejected.length || scan.duplicates.length) {
          checks.push(check(
            "skills",
            "Instruction skills",
            STATUS.WARN,
            `${detail} · ${scan.rejected.length} refused, ${scan.duplicates.length} duplicate id(s)`,
            `quasnooze skills scan — ${scan.rejected[0]?.file ?? scan.duplicates[0]?.kept}: ${(scan.rejected[0]?.reason ?? "duplicate id").slice(0, 160)}`,
          ));
        } else if (changed) {
          checks.push(check("skills", "Instruction skills", STATUS.WARN, `${detail} · ${changed} changed since they were enabled`, "quasnooze skills scan, then re-read and enable the ones you still want."));
        } else {
          checks.push(check("skills", "Instruction skills", STATUS.OK, detail));
        }
      }
    } catch (err) {
      checks.push(check("skills", "Instruction skills", STATUS.WARN, `could not read ${skillsDir}`, String(err?.message ?? err)));
    }
  }

  /* ── regression: a check that used to pass and now does not ───────────── */
  for (const row of checks) {
    const before = previous.checks[row.id];
    row.regressed = Boolean(before && before.status !== STATUS.FAIL && row.status === STATUS.FAIL);
  }
  const regressed = checks.filter((row) => row.regressed).map((row) => row.id);
  if (regressed.length) {
    const first = checks.find((row) => row.regressed);
    checks.push(check("regressions", "Since the last run", STATUS.WARN, `now failing: ${regressed.join(", ")}`, first.hint || "This passed on the previous run; something changed since then.", { code: "REGRESSED" }));
  }

  const summary = {
    [STATUS.OK]: checks.filter((r) => r.status === STATUS.OK).length,
    [STATUS.WARN]: checks.filter((r) => r.status === STATUS.WARN).length,
    [STATUS.FAIL]: checks.filter((r) => r.status === STATUS.FAIL).length,
    [STATUS.SKIP]: checks.filter((r) => r.status === STATUS.SKIP).length,
  };

  const report = {
    schema_version: SCHEMA_VERSION,
    ok: summary[STATUS.FAIL] === 0,
    generated_at: now,
    version: pkg?.version || null,
    node: nodeVersion,
    routing: { plan: hops, resilient: Boolean(second), provider },
    summary,
    checks,
    // Additive in schema 1: structured readiness derived from the checks above
    // (src/readiness.js owns no probes of its own), and the selected local model's
    // digest details when the provider probe reported them.
    model_info: modelInfo,
  };
  report.readiness = deriveReadiness(report, { companion });

  if (statePath) report.state_written = writeState(statePath, report);
  return report;
}

/* ─────────────────────────────── rendering ─────────────────────────────── */

const PAINT = {
  [STATUS.OK]: (s) => `\x1b[32m${s}\x1b[0m`,
  [STATUS.WARN]: (s) => `\x1b[38;5;214m${s}\x1b[0m`,
  [STATUS.FAIL]: (s) => `\x1b[31m${s}\x1b[0m`,
  [STATUS.SKIP]: (s) => `\x1b[2m${s}\x1b[0m`,
};
const MARK = { ok: "✔", warn: "▲", fail: "✖", skip: "·" };
const fmt = (value) => (value === null || value === undefined ? "—" : `${value}`);

/** Human output: one line per check, status first, hint underneath. */
export function renderDoctor(report) {
  const lines = [];
  lines.push(`\x1b[38;5;209m∿ Quasnooze Doctor\x1b[0m  ${report.version ? `v${report.version} · ` : ""}${report.node}`);
  lines.push(`   ${report.routing.plan.map((hop) => `${hop.provider}/${hop.model}`).join(" → ")}${report.routing.resilient ? "" : "  (single provider)"}`);
  lines.push("");
  for (const row of report.checks) {
    const mark = PAINT[row.status](MARK[row.status]);
    lines.push(`  ${mark} ${row.id.padEnd(17)} ${row.detail}${row.regressed ? "  ← regressed" : ""}`);
    if (row.hint && row.status !== STATUS.OK) lines.push(`      ${"\x1b[2m"}${row.hint}\x1b[0m`);
  }
  // The per-stage waterfall (issue #173), when the caller collected it
  // (scripts/doctor.js does). Rows run in pipeline order, every percentile
  // carries its sample count — a p95 over four turns is four turns — and the
  // slowest stage is named, because a waterfall that does not say where to
  // look is a table.
  if (report.latency?.stages) {
    const rows = Object.entries(report.latency.stages).filter(([, row]) => row.samples > 0);
    lines.push("");
    if (!rows.length) {
      lines.push(`  latency waterfall  no turns recorded yet — run something, then re-run`);
    } else {
      const window = report.latency.window ?? "50";
      const marked = Number.isFinite(report.latency.marked) ? report.latency.marked : rows.length;
      lines.push(`  latency waterfall  last ${window} turns (${marked} with marks)`);
      for (const [stage, row] of rows) {
        const target = row.targetMs === null ? "no target" : `target ${row.targetMs} ms`;
        const missed = row.overTarget ? ` — ${row.overTarget}/${row.samples} over` : "";
        lines.push(`      ${"\x1b[2m"}${stage.padEnd(14)} n=${row.samples}  p50 ${fmt(row.p50)}  p95 ${fmt(row.p95)}  ${target}${missed}\x1b[0m`);
      }
      if (report.latency.slowest) {
        const { stage, p50, samples } = report.latency.slowest;
        lines.push(`      slowest: ${stage} — p50 ${fmt(p50)} ms over ${samples} turns`);
      }
    }
    // Speculative prefill (issue #179): printed only once it has run — silence
    // here means the feature never started on this machine, not that it is
    // broken. The discard rate is the honest cost; the capped count is the
    // per-minute ceiling refusing a start.
    const spec = report.latency.speculative;
    if (spec && (spec.speculativeStarted > 0 || spec.speculativeCapped > 0)) {
      const pctRate = (rate) => (rate === null ? "n/a" : `${Math.round(rate * 100)}%`);
      lines.push(
        `      speculative prefill  started ${spec.speculativeStarted} · adopted ${spec.speculativeAdopted} (${pctRate(spec.adoptionRate)}) · discarded ${spec.speculativeDiscarded} (${pctRate(spec.discardRate)}) · capped ${spec.speculativeCapped}`,
      );
    }
  }
  if (report.readiness) {
    const { text, voice } = report.readiness.surfaces;
    lines.push("");
    lines.push(`  readiness  text: ${text.state} · voice: ${voice.state}`);
    if (!text.ready) lines.push(`      ${"\x1b[2m"}next: ${text.next_action}\x1b[0m`);
    if (!voice.ready && voice.next_action !== text.next_action) lines.push(`      ${"\x1b[2m"}voice next: ${voice.next_action}\x1b[0m`);
  }
  // Speech accuracy, when the caller collected it (scripts/doctor.js does). It is
  // printed as a corpus size and a permission — "synthetic hypotheses, no
  // microphone" — because a line like "accuracy 97%" on a text fixture would be
  // the exact claim docs/VOICE.md refuses to make.
  if (report.speech) {
    const speech = report.speech;
    const counts = Object.entries(speech.conditions).map(([name, samples]) => `${name} ${samples}`).join(" · ");
    lines.push("");
    lines.push(`  speech accuracy  corpus v${speech.version} n=${speech.utterances} (${counts})`);
    const headline = speech.headline.reported
      ? `wer ${(speech.headline.wer * 100).toFixed(1)}% · commands ${(speech.headline.commandAccuracy * 100).toFixed(1)}% (n=${speech.headline.samples})`
      : speech.headline.reason;
    lines.push(`      ${"\x1b[2m"}${headline} — synthetic hypotheses, no microphone; ${speech.misses} named command miss${speech.misses === 1 ? "" : "es"}; baseline ${speech.baseline}\x1b[0m`);
  }
  // Physical-microphone acceptance, when the caller collected it
  // (scripts/doctor.js does). A not-run report prints its state, not a
  // number: the withheld rule is the product of issue #161.
  if (report.voiceHardware) {
    const hw = report.voiceHardware;
    lines.push("");
    const headline = hw.performed
      ? `n=${hw.trials} spoken trials · wake ${hw.wake.reported ? `${hw.wake.falseAccepts} false accepts / ${hw.wake.ambientMinutes} min` : "withheld"} · baseline ${hw.baseline}`
      : `not run — every number withheld; baseline ${hw.baseline}`;
    lines.push(`  hardware acceptance  ${headline}`);
    if (!hw.performed) lines.push(`      ${"\x1b[2m"}record one with \`npm run desktop:voice-hardware -- --room quiet\` on Windows\x1b[0m`);
  }
  // Semantic end-of-turn detection (issue #177): the labelled-corpus contract.
  // The rates are published side by side because a layer that only lowers
  // latency by ending turns early is the exact failure this issue refuses.
  if (report.semanticTurn) {
    const st = report.semanticTurn;
    const { baseline, semantic } = st.modes;
    lines.push("");
    lines.push(`  semantic turns  corpus v${st.corpusVersion} n=${st.turns.length} (synthetic frames, no microphone)`);
    const pct = (v) => (v === null ? "withheld" : `${(v * 100).toFixed(1)}%`);
    lines.push(`      cut-off  baseline ${pct(baseline.cutOff.value)} → semantic ${pct(semantic.cutOff.value)} · false-end ${pct(semantic.falseEnd.value)} · median ${semantic.medianEndpointMs.value ?? "withheld"} ms`);
    const failed = Object.entries(st.invariants).filter(([, v]) => !v.ok).map(([k]) => k);
    lines.push(`      ${"\x1b[2m"}${failed.length ? `contract FAILED: ${failed.join(", ")}` : "contract ok — false-end < 8%, median ≤ 250 ms, cut-off not regressed"}\x1b[0m`);
  }
  const s = report.summary;
  lines.push("");
  lines.push(
    `  ${PAINT[STATUS.OK](MARK.ok)} ${s.ok} ok · ${PAINT[STATUS.WARN](MARK.warn)} ${s.warn} warn · ` +
      `${PAINT[STATUS.FAIL](MARK.fail)} ${s.fail} fail · ${s.skip} skipped`,
  );
  lines.push(`  verdict: ${report.ok ? PAINT[STATUS.OK]("healthy") : PAINT[STATUS.FAIL]("needs attention")}${report.ok && s.warn ? PAINT[STATUS.WARN](" (with warnings)") : ""}`);
  return lines.join("\n");
}

/** Machine output: the same report, stable keys, meant to be branched on rather than read. */
export function renderJson(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}
