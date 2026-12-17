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
  const root = await mkdtemp(join(tmpdir(), "asset2d-integration-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "atlas"), { recursive: true });
  await writeFile(join(root, "assets/beacon.png"), "beacon-bytes");
  await writeFile(join(root, "main.mjs"), "export {};\n");
  await writeFile(
    join(root, "project.2d.json"),
    JSON.stringify({
      version: 1,
      id: "harbor",
      title: "Harbor",
      width: 320,
      height: 180,
      entry: "main.mjs",
      renderer: "canvas",
      start: "port",
      scenes: { port: "scenes/port.scene.json" },
      assets: {
        beacon: "assets/beacon.png",
        sheet: "atlas/sheet.json",
      },
    }) + "\n",
  );
  await writeFile(
    join(root, "scenes/port.scene.json"),
    JSON.stringify({
      version: 1,
      prefabs: {},
      nodes: [
        {
          id: "beacon",
          components: { sprite: { src: "assets/beacon.png" } },
        },
      ],
    }) + "\n",
  );
  await writeFile(
    join(root, "atlas/sheet.json"),
    JSON.stringify({
      size: 16,
      padding: 1,
      extrude: 0,
      pages: [],
      frames: [
        {
          id: "beacon",
          path: "assets/beacon.png",
          page: 0,
          x: 0,
          y: 0,
          w: 8,
          h: 8,
          sourceW: 8,
          sourceH: 8,
          offsetX: 0,
          offsetY: 0,
          pivot: [0.5, 0.5],
          duration: null,
          uv: [0, 0, 0.5, 0.5],
        },
      ],
    }) + "\n",
  );
  return root;
}

test("CLI asset_links2d malformed JSON and bad expectedRevision", async (t) => {
  const root = await fixture(t);
  const bad = runCli(root, ["call", "asset_links2d", root, "{not-json"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /call expects JSON/);

  const missingRev = call(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: "not-a-sha256",
  });
  assert.notEqual(missingRev.status, 0);
  assert.match(missingRev.stderr, /Expected sha256 expectedRevision/);

  const dry = call(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    dryRun: true,
  });
  assert.equal(dry.status, 0, dry.stderr);
  const preview = parseCliOk(dry.stdout);
  assert.equal(preview.dryRun, true);
  assert.equal(
    await readFile(join(root, "assets/beacon.png"), "utf8"),
    "beacon-bytes",
  );
});

test("CLI asset_links2d inspect, stale revision, dry-run and move", async (t) => {
  const root = await fixture(t);
  const inspectRun = call(root, "asset_links2d", {
    op: "inspect",
    source: "assets/beacon.png",
  });
  assert.equal(inspectRun.status, 0, inspectRun.stderr);
  const inspect = parseCliOk(inspectRun.stdout);
  assert.equal(inspect.source, "assets/beacon.png");
  assert.match(inspect.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(inspect.affected, [
    "atlas/sheet.json",
    "project.2d.json",
    "scenes/port.scene.json",
  ]);

  const conflict = call(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: "0".repeat(64),
  });
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Revision conflict/);

  const dryRun = call(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: inspect.revision,
    dryRun: true,
  });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const dry = parseCliOk(dryRun.stdout);
  assert.equal(dry.dryRun, true);
  assert.equal(
    JSON.parse(await readFile(join(root, "project.2d.json"), "utf8")).assets
      .beacon,
    "assets/beacon.png",
  );

  const movedRun = call(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: inspect.revision,
  });
  assert.equal(movedRun.status, 0, movedRun.stderr);
  const moved = parseCliOk(movedRun.stdout);
  assert.equal(moved.dryRun, false);
  assert.equal(moved.to, "assets/sprites/beacon.png");
  assert.equal(
    JSON.parse(await readFile(join(root, "project.2d.json"), "utf8")).assets
      .beacon,
    "assets/sprites/beacon.png",
  );
  assert.equal(
    JSON.parse(await readFile(join(root, "scenes/port.scene.json"), "utf8"))
      .nodes[0].components.sprite.src,
    "assets/sprites/beacon.png",
  );
  await assert.rejects(readFile(join(root, "assets/beacon.png")), /ENOENT/);
});

test("MCP asset_links2d matches CLI validation and operations", async (t) => {
  const root = await fixture(t);

  const missingRev = mcpCall(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: "not-a-sha256",
  });
  assert.match(mcpErrorText(missingRev), /Expected sha256 expectedRevision/);

  const inspectReply = mcpCall(root, "asset_links2d", {
    op: "inspect",
    source: "assets/beacon.png",
  });
  assert.ok(!inspectReply.result?.isError);
  const inspect = JSON.parse(inspectReply.result.content[0].text);
  assert.equal(inspect.source, "assets/beacon.png");
  assert.match(inspect.revision, /^[a-f0-9]{64}$/);

  const conflict = mcpCall(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: "0".repeat(64),
  });
  assert.match(mcpErrorText(conflict), /Revision conflict/);

  const dryReply = mcpCall(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    dryRun: true,
  });
  assert.ok(!dryReply.result?.isError);
  const dry = JSON.parse(dryReply.result.content[0].text);
  assert.equal(dry.dryRun, true);

  const movedReply = mcpCall(root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: inspect.revision,
  });
  assert.ok(!movedReply.result?.isError);
  const moved = JSON.parse(movedReply.result.content[0].text);
  assert.equal(moved.dryRun, false);
  assert.equal(
    JSON.parse(await readFile(join(root, "project.2d.json"), "utf8")).assets
      .beacon,
    "assets/sprites/beacon.png",
  );
});
