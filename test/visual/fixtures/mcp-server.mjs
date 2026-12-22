#!/usr/bin/env node
// A test-only MCP server over stdio. It answers initialize, the tool list request with an empty list, and
// ping, so Pi's built-in MCP support connects in the real-terminal checks. It speaks JSON-RPC, one message
// per line.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  if (request.id === undefined) return; // notifications need no answer
  const results = {
    initialize: {
      protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1.0.0" },
    },
    "tools/list": { tools: [] },
    ping: {},
  };
  if (request.method in results) send({ jsonrpc: "2.0", id: request.id, result: results[request.method] });
  else send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "Method not found" } });
});
