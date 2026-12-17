import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeBinary } from "../tools/fixtures/mauri.mjs";

const bin = nativeBinary();
const fixtureGlb = fileURLToPath(
  new URL("../crates/viewer/tests/fixtures/animated-texture.glb", import.meta.url),
);

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function runMauri(root, args) {
  return spawnSync(bin, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 60000,
  });
}

function parseOk(result) {
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
}

function callTool(root, name, args) {
  return parseOk(
    runMauri(root, ["call", name, ".", JSON.stringify(args)]),
  );
}

/** Read the JSON chunk from a real glTF 2.0 GLB (no synthetic formats). */
function glbDocument(bytes) {
  const buf = Buffer.from(bytes);
  assert.ok(buf.length >= 20, "truncated GLB");
  assert.equal(buf.toString("ascii", 0, 4), "glTF");
  assert.equal(buf.readUInt32LE(4), 2);
  assert.equal(buf.readUInt32LE(8), buf.length);
  for (let at = 12; at < buf.length; ) {
    assert.ok(at + 8 <= buf.length, "truncated GLB chunk header");
    const size = buf.readUInt32LE(at);
    const type = buf.readUInt32LE(at + 4);
    const end = at + 8 + size;
    assert.ok(end <= buf.length && end % 4 === 0, "invalid GLB chunk");
    if (type === 0x4e4f534a) {
      const doc = JSON.parse(buf.subarray(at + 8, end).toString("utf8"));
      assert.equal(doc?.asset?.version, "2.0");
      return doc;
    }
    at = end;
  }
  throw Error("GLB missing JSON chunk");
}

function animationChannelCount(doc) {
  return (doc.animations || []).reduce(
    (n, clip) => n + (clip.channels || []).length,
    0,
  );
}

async function authorWorkspace(t) {
  const root = await mkdtemp(join(tmpdir(), "zone-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "sources"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await copyFile(fixtureGlb, join(root, "sources/animated-texture.glb"));

  const sceneA = {
    version: 1,
    entities: [
      {
        id: "panel",
        shape: "mesh",
        asset: "assets/zone.glb",
        animator: { clips: ["Slide"] },
      },
    ],
    instances: [
      {
        id: "prop",
        source: "scenes/prop.json",
        overrides: {
          panel: { color: [0.2, 0.8, 1, 1] },
        },
      },
    ],
  };
  const sceneB = {
    version: 1,
    entities: [
      {
        id: "copy",
        shape: "mesh",
        asset: "../assets/zone.glb",
      },
    ],
  };
  await writeFile(join(root, "scenes/prop.json"), JSON.stringify({
    version: 1, entities: [{ id: "panel", shape: "box" }],
  }));
  await writeFile(join(root, "scene.json"), JSON.stringify(sceneA));
  await writeFile(join(root, "scenes/yard.json"), JSON.stringify(sceneB));
  const read = (rel) => readFile(join(root, rel));
  return { root, read };
}

test("CLI import + asset-links + reimport keeps two scene refs, overrides, animation channels and SHA", async (t) => {
  const { root, read } = await authorWorkspace(t);

  const sourceBytes = await read("sources/animated-texture.glb");
  const sourceDoc = glbDocument(sourceBytes);
  const sourceChannels = animationChannelCount(sourceDoc);
  assert.ok(sourceChannels > 0, "fixture must contain glTF animation channels");
  assert.ok(
    (sourceDoc.animations || []).some((a) => a.name === "Slide"),
    "fixture must expose Slide clip",
  );

  const imported = callTool(root, "asset_import", {
    path: "sources/animated-texture.glb",
    name: "zone",
  });
  assert.equal(imported.asset, "assets/zone.glb");
  assert.match(imported.sha256, /^[a-f0-9]{64}$/);
  assert.ok(imported.metrics.after.clips >= 1);
  assert.ok(imported.metrics.after.clipNames.includes("Slide"));
  assert.equal(digest(await read(imported.asset)), imported.sha256);

  const cookedDoc = glbDocument(await read(imported.asset));
  assert.equal(animationChannelCount(cookedDoc), sourceChannels);
  assert.ok(cookedDoc.animations.some((a) => a.name === "Slide"));

  const receipt = JSON.parse(
    (await read(".engine-imports/zone.json")).toString("utf8"),
  );
  assert.equal(receipt.id, "zone");
  assert.equal(receipt.asset, "assets/zone.glb");
  assert.equal(receipt.sha256, imported.sha256);
  assert.equal(receipt.source, "sources/animated-texture.glb");
  assert.ok(
    receipt.dependencies.some((d) => d.path === "sources/animated-texture.glb"),
  );

  const inspect = callTool(root, "asset_links", {
    op: "inspect",
    source: "assets/zone.glb",
  });
  assert.equal(inspect.source, "assets/zone.glb");
  assert.match(inspect.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(inspect.affected, [
    ".engine-imports/zone.json",
    "scene.json",
    "scenes/yard.json",
  ]);

  const conflict = runMauri(root, [
    "call",
    "asset_links",
    ".",
    JSON.stringify({
      op: "move",
      source: "assets/zone.glb",
      to: "assets/props/zone.glb",
      expectedRevision: "0".repeat(64),
    }),
  ]);
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Revision conflict/);

  const badRevision = runMauri(root, [
    "call",
    "asset_links",
    ".",
    JSON.stringify({
      op: "move",
      source: "assets/zone.glb",
      to: "assets/props/zone.glb",
      expectedRevision: "not-a-revision",
    }),
  ]);
  assert.notEqual(badRevision.status, 0);
  assert.match(badRevision.stderr, /Expected sha256 expectedRevision/);

  const moved = callTool(root, "asset_links", {
    op: "move",
    source: "assets/zone.glb",
    to: "assets/props/zone.glb",
    expectedRevision: inspect.revision,
  });
  assert.equal(moved.dryRun, false);
  assert.equal(moved.to, "assets/props/zone.glb");
  await assert.rejects(read("assets/zone.glb"), /ENOENT/);

  const scene = JSON.parse((await read("scene.json")).toString("utf8"));
  assert.equal(scene.entities[0].asset, "assets/props/zone.glb");
  assert.deepEqual(scene.instances[0].overrides.panel.color, [0.2, 0.8, 1, 1]);
  const yard = JSON.parse((await read("scenes/yard.json")).toString("utf8"));
  assert.equal(yard.entities[0].asset, "../assets/props/zone.glb");

  const receiptMoved = JSON.parse(
    (await read(".engine-imports/zone.json")).toString("utf8"),
  );
  assert.equal(receiptMoved.asset, "assets/props/zone.glb");
  assert.equal(receiptMoved.id, "zone");
  assert.equal(receiptMoved.sha256, imported.sha256);

  const packedBefore = await read("assets/props/zone.glb");
  const reimported = callTool(root, "asset_import", {
    path: "sources/animated-texture.glb",
    name: "zone",
  });
  assert.equal(reimported.asset, "assets/props/zone.glb");
  assert.ok(reimported.metrics.after.clipNames.includes("Slide"));
  assert.ok(reimported.metrics.after.clips >= 1);
  assert.equal(digest(await read(reimported.asset)), reimported.sha256);
  assert.equal(
    animationChannelCount(glbDocument(await read(reimported.asset))),
    sourceChannels,
  );
  await assert.rejects(read("assets/zone.glb"), /ENOENT/);
  assert.ok(Buffer.from(await read("assets/props/zone.glb")).equals(Buffer.from(packedBefore)));

  const sceneAfter = JSON.parse((await read("scene.json")).toString("utf8"));
  assert.equal(sceneAfter.entities[0].asset, "assets/props/zone.glb");
  assert.deepEqual(sceneAfter.instances[0].overrides.panel.color, [
    0.2, 0.8, 1, 1,
  ]);
});

test("CLI asset-links JSON errors and invalid source reimport rolls back cooked GLB", async (t) => {
  const { root, read } = await authorWorkspace(t);

  callTool(root, "asset_import", {
    path: "sources/animated-texture.glb",
    name: "zone",
  });
  const inspect = callTool(root, "asset_links", {
    op: "inspect",
    source: "assets/zone.glb",
  });
  callTool(root, "asset_links", {
    op: "move",
    source: "assets/zone.glb",
    to: "assets/props/zone.glb",
    expectedRevision: inspect.revision,
  });

  const badJson = runMauri(root, ["call", "asset_links", ".", "{not-json"]);
  assert.notEqual(badJson.status, 0);
  assert.match(badJson.stderr, /call expects JSON/);

  const shaBefore = digest(await read("assets/props/zone.glb"));
  const channelsBefore = animationChannelCount(
    glbDocument(await read("assets/props/zone.glb")),
  );
  assert.ok(channelsBefore > 0);

  await writeFile(join(root, "sources/animated-texture.glb"), Buffer.from("{not-glb"));
  const failed = runMauri(root, [
    "call",
    "asset_import",
    ".",
    JSON.stringify({
      path: "sources/animated-texture.glb",
      name: "zone",
    }),
  ]);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Invalid GLB header|Expected glTF|glTF|Invalid GLB/i);

  assert.equal(digest(await read("assets/props/zone.glb")), shaBefore);
  assert.equal(
    animationChannelCount(glbDocument(await read("assets/props/zone.glb"))),
    channelsBefore,
  );
  await assert.rejects(read("assets/zone.glb"), /ENOENT/);
  const receipt = JSON.parse(
    (await read(".engine-imports/zone.json")).toString("utf8"),
  );
  assert.equal(receipt.asset, "assets/props/zone.glb");
  assert.equal(receipt.sha256, shaBefore);

  const scene = JSON.parse((await read("scene.json")).toString("utf8"));
  assert.equal(scene.entities[0].asset, "assets/props/zone.glb");
  assert.deepEqual(scene.instances[0].overrides.panel.color, [0.2, 0.8, 1, 1]);
});
