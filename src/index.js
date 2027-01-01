#!/usr/bin/env node
/**
 * index.js — boot Quasnooze.
 *
 *   node src/index.js
 *
 * Starts the local web panel + API, then whatever chat channels are
 * configured. Everything else in the repo hangs off this file.
 */
import { config } from "./config.js";
import { startCustomTools } from "./custom-tools.js";
import { startMacros } from "./macros.js";
import { createQuasnoozeServer, lanAddresses, status, workflowStudio } from "./server.js";
import { startChannels } from "./channels/index.js";
import { brain } from "./brain.js";
import { ensureData, pendingReminders } from "./store.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startScheduler, registerWorkflowRunner } from "./scheduler.js";
import { nodeSupport, friendlyStartupError, NODE_MIN } from "./runtime.js";
import { checkForUpdate } from "./update-check.js";
import { maybeUpdateNotice } from "./update-notice.js";
import { resolveStatePaths, setupCommandHint } from "./state-paths.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Resolved once here so every hint names the command valid for THIS install
// shape (`npm run setup` in a source checkout, `quasnooze setup` when the
// package was installed globally) instead of assuming a clone.
const SETUP_HINT = setupCommandHint(resolveStatePaths({ root: ROOT }), ROOT);
import { startMcpTools } from "./mcp.js";
import { startWindowsCompanion } from "./windows-companion.js";
import { registerTool, loadLocalTools, macroTool, TOOL_MAP } from "./tools.js";

const c = {
  coral: (s) => `\x1b[38;5;87m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  teal: (s) => `\x1b[38;5;79m${s}\x1b[0m`,
  gold: (s) => `\x1b[38;5;214m${s}\x1b[0m`,
};

const log = {
  info: (m) => console.log(`${c.teal("●")} ${m}`),
  warn: (m) => console.log(`${c.gold("▲")} ${m}`),
  error: (m) => console.log(`\x1b[31m✖\x1b[0m ${m}`),
};

function banner() {
  console.log(
    c.coral(`
   ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
      ✦  ${c.bold("Q U A S N O O Z E")}  ${c.dim("v1.0")}
   ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀`)
  );
  console.log(c.dim(`   your assistant · running locally · ${new Date().toLocaleString()}\n`));
}

async function main() {
  // Below the supported minimum the honest move is to stop with the reason,
  // not boot anyway and fail obscurely later on an API that is not there.
  // Keyed on the major itself, not the tier label: Node 20 today is labelled
  // "unsupported" (past end-of-life) rather than "below-minimum", and both
  // must refuse. Newer-than-table majors still boot.
  const bootSupport = nodeSupport();
  if (bootSupport.major < NODE_MIN) {
    console.error(`\x1b[31mQuasnooze cannot start on this Node:\x1b[0m ${bootSupport.message}`);
    process.exit(1);
  }
  banner();
  // Opt-in update notice (#541): default-off, consent-gated, at most weekly,
  // and fire-and-forget — boot never waits on the registry, and a dead
  // registry records the attempt so the next boot doesn't pay again.
  void maybeUpdateNotice({ dataDir: config.dataDir, checkForUpdate: () => checkForUpdate() })
    .then((hit) => { if (hit) log.warn(hit.line); })
    .catch(() => {});
  ensureData();

  // ── brain ──────────────────────────────────────────────────────────────
  const probe = await brain.probe();
  const current = probe[config.llm.provider];
  if (config.llm.provider === "ollama") {
    if (current?.ok) {
      const has = (current.models || []).some((m) => m.startsWith(config.llm.ollamaModel.split(":")[0]));
      log.info(`brain: ollama at ${config.llm.ollamaUrl} · ${current.models.length} model(s)`);
      if (!current.models.includes(config.llm.ollamaModel)) {
        log.warn(
          `model "${config.llm.ollamaModel}" not pulled yet → ${c.bold(`ollama pull ${config.llm.ollamaModel}`)}` +
            (has ? "" : " (nothing similar installed either)")
        );
      }
    } else {
      log.warn(
        `brain: ollama unreachable at ${config.llm.ollamaUrl} — start it with ${c.bold("ollama serve")}, ` +
          `or set LLM_PROVIDER=mock to try the plumbing. Quasnooze still boots.`
      );
    }
  } else if (config.llm.provider === "openai") {
    log.info(`brain: ${config.llm.openaiBaseUrl} · ${config.llm.openaiModel}` + (config.llm.openaiKey ? "" : c.gold("  (no API key set!)")));
  } else {
    log.warn(`brain: ${config.llm.provider} — canned replies only. Good for a smoke test, bad for work.`);
  }

  // ── third-party tools (MCP) ────────────────────────────────────────────
  // Before the HTTP server starts, not after.
  //
  // Registering tools *after* listen() looked harmless and was not: /api/health
  // answered immediately, so a message sent in the first second of boot was
  // offered the built-in tools only and the model never learned the others
  // existed. Tools have to be settled before anything can ask for them.
  // A server that fails to start is skipped, not fatal.
  let mcp = { stop: async () => {} };

  const localTools = await loadLocalTools({ log });
  if (localTools.registered.length) log.info(`local tools: ${localTools.registered.join(", ")}`);

  // Your own tools, from a JSON manifest. Registered beside MCP for the same
  // reason: before listen(), so nothing can ask for the tool list before it is
  // final. A bad manifest is logged and skipped, never fatal.
  if (config.customToolsPath) {
    const custom = await startCustomTools({
      registerTool,
      path: config.customToolsPath,
      workspaceRoots: config.workspaceRoots,
      log,
    });
    if (custom.registered.length) {
      log.info(`custom tools: ${custom.registered.length} from ${config.customToolsPath} (each call needs your approval)`);
    }
    if (custom.skipped.length) {
      log.warn(`custom tools: ${custom.skipped.length} entr${custom.skipped.length === 1 ? "y" : "ies"} skipped`);
    }
  }

  if (config.mcpSpec) {
    mcp = await startMcpTools({ registerTool, log });
    if (mcp.registered.length) log.info(`mcp: ${mcp.registered.length} tool(s) from ${mcp.servers.length} server(s)`);
  }

  // Voice macros are data, but preapproved:true is authority-bearing, so load
  // them only after every tool they can name is registered and only from an
  // owner-selected file outside the workspace. No directory is scanned.
  if (config.macrosPath) {
    const macros = await startMacros({
      registerTool,
      tool: macroTool,
      path: config.macrosPath,
      workspaceRoots: config.workspaceRoots,
      tools: TOOL_MAP,
      log,
    });
    if (macros.registered.length) log.info(`macros: ${macros.registered.join(", ")} from ${config.macrosPath}`);
    if (macros.skipped.length) log.warn(`macros: ${macros.skipped.length} entr${macros.skipped.length === 1 ? "y" : "ies"} skipped`);
  }

  // ── http ───────────────────────────────────────────────────────────────
  // An assistant with a shell, bound to 0.0.0.0 and holding no key, is an open
  // shell on the LAN — the state a default install used to boot into.
  //
  // Refusing to start would break every existing install on upgrade, so the
  // default case narrows instead: no key and no deliberate host means we bind
  // loopback only and say exactly how to get the phone back. Someone who typed
  // PINCH_HOST=0.0.0.0 made a decision; they get a warning, not a veto.
  const isLoopback = (h) => h === "127.0.0.1" || h === "::1" || h === "localhost";
  let bindHost = config.host;
  if (!config.authKey && !isLoopback(config.host)) {
    if (config.hostExplicit) {
      console.log("");
      log.warn(`QUASNOOZE_KEY is empty and QUASNOOZE_HOST=${config.host} — anyone who can reach this machine can use Quasnooze.`);
      log.warn("Set QUASNOOZE_KEY, or set QUASNOOZE_HOST=127.0.0.1 to close it off.");
      console.log("");
    } else {
      bindHost = "127.0.0.1";
      console.log("");
      log.warn("No QUASNOOZE_KEY set, so Quasnooze is listening on localhost only.");
      log.warn(c.dim(`   To reach it from your phone: ${SETUP_HINT}   (it generates a key)`));
      console.log("");
    }
  }

  const server = createQuasnoozeServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, bindHost, resolve);
  });

  const addrs = isLoopback(bindHost) ? [] : lanAddresses();
  console.log("");

  // ── runtime ────────────────────────────────────────────────────────────
  // Say it once per install, not on every boot. A warning you see forty times
  // a day is wallpaper; one you see once is information.
  const support = nodeSupport();
  if (support.message) {
    let shown = false;
    try {
      const marker = join(config.dataDir, `notice-node-${support.major}`);
      mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
      // "wx" creates the file only if it is not there, so the write itself
      // answers "have I said this before?" — there is no check to race with.
      try {
        writeFileSync(marker, new Date().toISOString(), { flag: "wx" });
      } catch (err) {
        shown = err.code === "EEXIST";
      }
    } catch {
      shown = false; // unwritable data dir: better to repeat than to stay silent
    }
    if (!shown) log.warn(support.message);
  }
  log.info(`web panel: ${c.bold(`http://localhost:${config.port}`)}`);
  for (const addr of addrs) {
    // No fragment of the key is printed: terminal scrollback ends up in screen
    // shares, bug reports and CI logs. `quasnooze pair` shows the same URL as a QR
    // generated locally, which is the transfer channel that was intended.
    const suffix = config.authKey ? c.dim("  (needs your key — run `quasnooze pair` for a QR)") : "";
    console.log(`  ${c.dim("phone/Mac/PC on same Wi-Fi:")} ${c.bold(`http://${addr.address}:${config.port}`)}${suffix}`);
  }
  if (!config.authKey && !isLoopback(bindHost)) {
    log.warn(`QUASNOOZE_KEY is empty — anyone on your network can use Quasnooze. Run \`${SETUP_HINT}\` to set one.`);
  }
  console.log("");

  // ── scheduler (reminders + scheduled workflows) ───────────────────────
  // Starts before the channels so a reminder that came due while Quasnooze was
  // off fires as soon as there is something to deliver it to.
  registerWorkflowRunner((now) => workflowStudio.runDueWorkflows({ now }));
  const scheduler = startScheduler(log);

  // ── channels ───────────────────────────────────────────────────────────
  const { status: channelStatus, stopAll } = await startChannels(log);
  Object.assign(status.channels, channelStatus);
  const on = Object.entries(channelStatus).filter(([, v]) => v === "on").map(([k]) => k);
  log.info(`channels live: ${on.join(", ") || "web only"}`);
  const pending = pendingReminders().length;
  if (pending) log.info(`reminders pending: ${pending}`);
  console.log(c.dim(`\n   workspace: ${config.workspaceRoots.join(", ")}`));
  console.log(c.dim(`   approvals: ${config.autoApprove ? "AUTO-APPROVE ON (risky)" : "ask in chat"}`));
  console.log(c.dim(`   data: ${config.dataDir}\n   ctrl-c to stop\n`));

  const companion = config.desktopRequested ? startWindowsCompanion({ log }) : null;
  if (companion) log.info("Windows companion launch requested; waiting for readiness. Every connection starts muted.");

  const shutdown = () => {
    companion?.stop();
    console.log(c.dim("\n✦ signing off…"));
    scheduler.stop();
    stopAll();
    mcp.stop().catch(() => {});
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(`\x1b[31mQuasnooze failed to start:\x1b[0m ${friendlyStartupError(err, { port: config.port, host: config.host })}`);
  process.exit(1);
});
