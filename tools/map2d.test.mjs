import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { mapOperation } from "./map2d.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");

function sample(extra = {}) {
  return {
    width: 4,
    height: 3,
    tileWidth: 2,
    tileHeight: 2,
    layers: [{
      name: "ground",
      data: [
        0, 0, 0, 1,
        0, 1, 0, 0,
        0, 0, 0, 0,
      ],
    }],
    tiles: { 0: { cost: 1 }, 1: { solid: true } },
    ...extra,
  };
}

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), "map2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "maps"));
  const path = "maps/isle.tilemap.json";
  const text = JSON.stringify(sample()) + "\n";
  await writeFile(join(root, path), text);
  return { root, path, text, revision: hash(text) };
}

test("inspect validates map and reports cell", async (t) => {
  const { root, path, revision } = await project(t);
  const full = await mapOperation(root, { op: "inspect", path, layer: "ground" });
  assert.equal(full.revision, revision);
  assert.equal(full.map.width, 4);
  const cell = await mapOperation(root, { op: "inspect", path, layer: "ground", index: 5 });
  assert.equal(cell.value, 1);
  assert.deepEqual(cell.tile, { solid: true });
  await assert.rejects(mapOperation(root, { op: "inspect", path, layer: "missing" }), /Unknown layer/);
});

test("edit and undo round-trip restores bytes and rejects stale revision", async (t) => {
  const { root, path, text, revision } = await project(t);
  const inverse = await mapOperation(root, {
    op: "edit", path, layer: "ground", index: 0, value: 1, expectedRevision: revision,
  });
  assert.equal(inverse.op, "undo");
  assert.equal(inverse.value, 0);
  assert.equal(inverse.index, 0);
  const changed = await readFile(join(root, path));
  assert.equal(hash(changed), inverse.expectedRevision);
  assert.notEqual(changed.toString(), text);
  await assert.rejects(mapOperation(root, {
    op: "edit", path, layer: "ground", index: 1, value: 1, expectedRevision: revision,
  }), /Revision conflict/);
  const redo = await mapOperation(root, inverse);
  assert.equal(redo.op, "edit");
  assert.equal(redo.value, 1);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  assert.equal(redo.revision, revision);
});

test("edit and undo preserve hand-formatted source bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "map2d-fmt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "maps"));
  const path = "maps/isle.tilemap.json";
  const text = [
    "{",
    '  "width": 4,',
    '  "height": 3,',
    '  "tileWidth": 2,',
    '  "tileHeight": 2,',
    '  "layers": [',
    "    {",
    '      "name": "ground",',
    '      "data": [',
    "        0, 0, 0, 1,",
    "        0, 1, 0, 0,",
    "        0, 0, 0, 0",
    "      ]",
    "    }",
    "  ],",
    '  "tiles": { "0": { "cost": 1 }, "1": { "solid": true } }',
    "}",
  ].join("\r\n");
  await writeFile(join(root, path), text);
  const revision = hash(text);
  const inverse = await mapOperation(root, {
    op: "edit", path, layer: "ground", index: 5, value: 0, expectedRevision: revision,
  });
  const changed = await readFile(join(root, path), "utf8");
  assert.notEqual(changed, text);
  assert.ok(changed.includes("\r\n"));
  assert.equal(changed.endsWith("}"), true);
  assert.equal(changed.split("\r\n").length, text.split("\r\n").length);
  const redo = await mapOperation(root, inverse);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  assert.equal(redo.revision, revision);
});

test("edit rejects duplicate ambiguous fields", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "map2d-dup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "maps"));
  const path = "maps/isle.tilemap.json";
  const dup = JSON.stringify(sample()).replace(
    '"layers":[',
    `"layers":${JSON.stringify(sample().layers)},"layers":[`,
  );
  await writeFile(join(root, path), dup);
  const revision = hash(dup);
  await assert.rejects(mapOperation(root, {
    op: "edit", path, layer: "ground", index: 0, value: 1, expectedRevision: revision,
  }), /Duplicate field: layers/);
});

test("path uses tile costs and treats solid as blocked", async (t) => {
  const { root, path } = await project(t);
  const open = await mapOperation(root, { op: "path", path, layer: "ground", from: 0, to: 7 });
  assert.deepEqual(open.cells, [0, 1, 2, 6, 7]);
  const blocked = await mapOperation(root, { op: "path", path, layer: "ground", from: 0, to: 5 });
  assert.deepEqual(blocked.cells, []);
  const wall = await mapOperation(root, { op: "path", path, layer: "ground", from: 0, to: 3 });
  assert.deepEqual(wall.cells, []);
});

test("snapshot writes png with optional path overlay", async (t) => {
  const { root, path } = await project(t);
  const out = "captures/map.png";
  const plain = await mapOperation(root, { op: "snapshot", path, layer: "ground", out });
  assert.equal(plain.out, out);
  assert.equal(plain.width, 8);
  assert.equal(plain.height, 6);
  const bytes = await readFile(join(root, out));
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 8);
  assert.equal(info.height, 6);
  const marked = "captures/route.png";
  await mapOperation(root, { op: "snapshot", path, layer: "ground", out: marked, from: 0, to: 2 });
  const overlay = await readFile(join(root, marked));
  assert.notDeepEqual(overlay, bytes);
  assert.equal(data.length, 8 * 6 * 4);
});

test("rejects bad paths, limits, unknown tiles and symlinks", async (t) => {
  const { root, path, revision } = await project(t);
  await assert.rejects(mapOperation(root, { op: "inspect", path: "scene.json", layer: "ground" }), /\.tilemap\.json/);
  await assert.rejects(mapOperation(root, {
    op: "edit", path, layer: "ground", index: 0, value: 9, expectedRevision: revision,
  }), /Unknown tile/);
  await writeFile(join(root, "maps/bad.tilemap.json"), JSON.stringify({
    ...sample(), width: 0,
  }) + "\n");
  await assert.rejects(mapOperation(root, {
    op: "inspect", path: "maps/bad.tilemap.json", layer: "ground",
  }), /width/);
  await writeFile(join(root, "maps/wide.tilemap.json"), JSON.stringify({
    ...sample({ width: 1025, height: 1, layers: [{ name: "ground", data: Array(1025).fill(0) }] }),
  }) + "\n");
  await assert.rejects(mapOperation(root, {
    op: "inspect", path: "maps/wide.tilemap.json", layer: "ground",
  }), /width/);
  const linked = join(root, "maps/link.tilemap.json");
  await symlink(join(root, path), linked);
  await assert.rejects(mapOperation(root, {
    op: "inspect", path: "maps/link.tilemap.json", layer: "ground",
  }), /Symlinks are unsupported/);
});
