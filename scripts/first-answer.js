#!/usr/bin/env node
/**
 * scripts/first-answer.js — `npm run first-answer` (#356): the short,
 * local-only path from the canned demo to a verified real answer. Probes
 * Ollama, pulls the configured model only with explicit consent (cached
 * models skip the download), then requires one real completion, read back,
 * before reporting ready. Microphone/cloud stay out; failures keep settings
 * for a retry and never substitute a mock.
 * Exit codes: 0 = verified ready · 1 = not ready (reason printed) ·
 * 2 = configured provider is not the local Ollama path.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { totalmem } from "node:os";

import { config } from "../src/config.js";
import { runFirstAnswerFlow, ollamaCompletion, formatFirstAnswerReport, FIRST_ANSWER_STATUSES } from "../src/first-answer.js";
import { probeOllama } from "../src/onboarding.js";
import { recommendOllamaModel, formatModelDownloadEstimate } from "../src/model-choice.js";

const C = {
  coral: (s) => `\x1b[38;5;87m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  teal: (s) => `\x1b[38;5;79m${s}\x1b[0m`,
  gold: (s) => `\x1b[38;5;214m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
};

const settings = {
  provider: "ollama",
  url: config.llm.ollamaUrl || "http://127.0.0.1:11434",
  model: config.llm.ollamaModel,
};

if (config.llm.provider !== "ollama") {
  console.log(`\n  ${C.gold("▲")} first-answer is the local-only path, but this install is configured for "${config.llm.provider}".`);
  console.log(`  ${C.dim("Run `npm run setup -- --local` to switch to a verified local Ollama setup. Nothing was changed.")}\n`);
  process.exit(2);
}

console.log(`\n${C.coral("✦  first real answer")}  ${C.dim(`ollama · ${settings.model} · ${settings.url}`)}\n`);

const rec = recommendOllamaModel({ totalMemBytes: totalmem() });
const estimate = formatModelDownloadEstimate(settings.model, rec);

const rl = createInterface({ input: process.stdin, output: process.stdout });
// Resolves null when stdin ends without an answer — no person, no consent,
// so an unattended run can never start a multi-GB download.
const askLine = (question) => new Promise((resolve) => {
  let answered = false;
  rl.question(question, (answer) => { answered = true; resolve(answer); });
  rl.once("close", () => { if (!answered) resolve(null); });
});

function pullModel(model) {
  return new Promise((resolve, reject) => {
    const child = spawn("ollama", ["pull", model], { stdio: "inherit" });
    child.on("error", (err) => reject(Object.assign(
      new Error(`could not run \`ollama\` (${err.code || err.message}) — install it from https://ollama.com, then retry`),
      { code: "PULL_FAILED" },
    )));
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(Object.assign(
        new Error(`ollama pull exited with code ${code} — re-running resumes from the partial download`),
        { code: "PULL_FAILED" },
      ));
    });
  });
}

const result = await runFirstAnswerFlow({
  settings,
  estimate,
  probe: (s) => probeOllama(s.url),
  confirmDownload: async ({ model, estimate: est }) => {
    const answer = await askLine(`  ${C.bold(`Download "${model}" now?`)} ${C.dim(`(${est}; interrupted downloads resume)`)} [Y/n] `);
    if (answer === null) return false;
    return !/^n(o)?$/i.test(answer.trim());
  },
  pull: pullModel,
  complete: (prompt, { signal } = {}) => ollamaCompletion({ url: settings.url, model: settings.model, prompt, signal }),
  onEvent: (event) => {
    if (event.type === "backend-reachable") console.log(`  ${C.teal("✔")} Ollama reachable ${C.dim(`(${event.models.length} model(s) installed)`)}`);
    if (event.type === "cached") console.log(`  ${C.teal("✔")} "${event.model}" is already installed — no download`);
    if (event.type === "pulling") console.log(`  ${C.dim(`streaming: ollama pull ${event.model}`)}`);
    if (event.type === "completing") process.stdout.write(`  ${C.dim("asking the model one real question …")}\r`);
  },
});
rl.close();

console.log("");
for (const line of formatFirstAnswerReport(result).split("\n")) console.log(`  ${line}`);
console.log("");

if (result.status === FIRST_ANSWER_STATUSES.READY) {
  console.log(`  ${C.teal("Ready.")} ${C.dim("Next: `npm run brain` for the tool-calling verdict, then `npm start`.")}\n`);
  process.exit(0);
}
console.log(`  ${C.red("Not ready.")} ${C.dim("Your settings were kept — fix the step above and re-run `npm run first-answer` (or `npm run setup -- --local`).")}\n`);
process.exit(1);
