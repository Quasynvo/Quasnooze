#!/usr/bin/env node
/**
 * bin/verify-mcp.js — standalone verifier MCP server (stdio, zero deps).
 *
 *   quasnooze verify-mcp
 *   # or from a checkout: node bin/verify-mcp.js
 *
 * Speaks MCP over stdin/stdout (newline-delimited JSON-RPC 2.0).
 * Any MCP-compatible agent can point at this server to independently
 * verify whether a tool's claim actually happened.
 *
 * Methods: initialize, tools/list, tools/call, ping
 */
import { VERIFIER_TOOLS, dispatchVerifierTool } from "../src/verifier-mcp.js";

const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "quasnooze-verifier", version: "1.0.0" };

let buffer = "";
let queue = Promise.resolve();
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    // Serialize requests so pipelined initialize/tools/call sequences stay ordered.
    queue = queue.then(() => handleLine(line)).catch(() => {});
  }
});

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

async function handleLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    return;
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notification

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === "notifications/initialized") return;

  if (method === "ping") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools: VERIFIER_TOOLS } });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    try {
      const verdict = await dispatchVerifierTool(name, args);
      const text = `${verdict.status.toUpperCase()} — ${verdict.detail}`;
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text }],
          structuredContent: verdict,
          isError: verdict.status === "contradicted",
        },
      });
    } catch (err) {
      const detail = String(err?.message ?? err);
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `UNVERIFIED — the read-back failed: ${detail}` }],
          structuredContent: { status: "unverified", detail, evidence: null },
          isError: false,
        },
      });
    }
    return;
  }

  send({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `method not found: ${method}` },
  });
}
