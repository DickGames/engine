// Test-only CLI/MCP subprocess host. Never imported by production tools.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { nativeBinary } from "./mauri.mjs";

/** Spawn the Rust mauri binary with argv (no Node/Bun host selection). */
export function runCli(root, args, input) {
  return spawnSync(nativeBinary(), args, {
    cwd: root,
    input,
    encoding: "utf8",
    timeout: 15000,
  });
}

/** `mauri call NAME PROJECT JSON` — one-shot catalog operation. */
export function call(root, name, args = {}) {
  return runCli(root, ["call", name, root, JSON.stringify(args)]);
}

/** `mauri mcp PROJECT` — single tools/call over stdio JSON-RPC. */
export function mcpCall(root, name, args = {}) {
  const result = runCli(
    root,
    ["mcp", root],
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }) + "\n",
  );
  assert.equal(result.status, 0, result.stderr);
  const reply = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(reply.id, 1);
  return reply;
}
