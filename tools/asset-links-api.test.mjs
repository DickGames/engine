import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, mcpCall, runCli } from "./fixtures/cli-host.mjs";

function parseCliOk(stdout) {
  return JSON.parse(stdout.trim());
}

function mcpErrorText(reply) {
  assert.equal(reply.result?.isError, true);
  return reply.result.content[0].text;
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "asset-links-api-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await writeFile(join(root, "assets/lamp.glb"), "lamp-bytes");
  await writeFile(
    join(root, "scene.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "mesh", shape: "mesh", asset: "assets/lamp.glb" }],
    }),
  );
  await writeFile(
    join(root, "scenes/room.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "copy", shape: "mesh", asset: "../assets/lamp.glb" }],
    }),
  );
  return root;
}

test("CLI asset_links malformed JSON and bad expectedRevision", async (t) => {
  const root = await fixture(t);
  const bad = runCli(root, ["call", "asset_links", root, "{not-json"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /call expects JSON/);

  const missingRev = call(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: "not-a-sha256",
  });
  assert.notEqual(missingRev.status, 0);
  assert.match(missingRev.stderr, /Expected sha256 expectedRevision/);

  const dry = call(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    dryRun: true,
  });
  assert.equal(dry.status, 0, dry.stderr);
  const preview = parseCliOk(dry.stdout);
  assert.equal(preview.dryRun, true);
  assert.equal(await readFile(join(root, "assets/lamp.glb"), "utf8"), "lamp-bytes");
});

test("CLI asset_links inspect, revision conflict, move and traversal", async (t) => {
  const root = await fixture(t);
  const inspectRun = call(root, "asset_links", {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  assert.equal(inspectRun.status, 0, inspectRun.stderr);
  const inspect = parseCliOk(inspectRun.stdout);
  assert.equal(inspect.source, "assets/lamp.glb");
  assert.match(inspect.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(inspect.affected, ["scene.json", "scenes/room.json"]);

  const conflict = call(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: "0".repeat(64),
  });
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Revision conflict/);

  const escape = call(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "../escape.glb",
    expectedRevision: inspect.revision,
  });
  assert.notEqual(escape.status, 0);
  assert.match(
    escape.stderr,
    /reserved project path|unsafe project path|Expected a project|outside project|path traversal/i,
  );

  const movedRun = call(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: inspect.revision,
  });
  assert.equal(movedRun.status, 0, movedRun.stderr);
  const moved = parseCliOk(movedRun.stdout);
  assert.equal(moved.dryRun, false);
  assert.equal(moved.to, "assets/props/lamp.glb");
  assert.equal(
    JSON.parse(await readFile(join(root, "scene.json"), "utf8")).entities[0].asset,
    "assets/props/lamp.glb",
  );
  await assert.rejects(readFile(join(root, "assets/lamp.glb")), /ENOENT/);
});

test("MCP asset_links matches CLI validation and operations", async (t) => {
  const root = await fixture(t);

  const missingRev = mcpCall(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: "not-a-sha256",
  });
  assert.match(mcpErrorText(missingRev), /Expected sha256 expectedRevision/);

  const inspectReply = mcpCall(root, "asset_links", {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  assert.ok(!inspectReply.result?.isError);
  const inspect = JSON.parse(inspectReply.result.content[0].text);
  assert.equal(inspect.source, "assets/lamp.glb");

  const conflict = mcpCall(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: "0".repeat(64),
  });
  assert.match(mcpErrorText(conflict), /Revision conflict/);

  const dryReply = mcpCall(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    dryRun: true,
  });
  assert.ok(!dryReply.result?.isError);
  const dry = JSON.parse(dryReply.result.content[0].text);
  assert.equal(dry.dryRun, true);

  const traverse = mcpCall(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "../escape.glb",
    expectedRevision: inspect.revision,
  });
  assert.match(
    mcpErrorText(traverse),
    /reserved project path|unsafe project path|Expected a project|outside project|path traversal/i,
  );

  const movedReply = mcpCall(root, "asset_links", {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: inspect.revision,
  });
  assert.ok(!movedReply.result?.isError);
  const moved = JSON.parse(movedReply.result.content[0].text);
  assert.equal(moved.dryRun, false);
  assert.equal(
    JSON.parse(await readFile(join(root, "scene.json"), "utf8")).entities[0].asset,
    "assets/props/lamp.glb",
  );
});
