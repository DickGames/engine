/**
 * Hot change across two 3D scene refs via importAsset + assetLinks.
 * Proves last-good rollback when a valid replacement GLB drops a named clip
 * referred through a nested prefab (invalid-source rollback is covered elsewhere).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { importAsset, refreshAssets } from "../tools/assets.mjs";
import { assetLinks } from "../tools/asset-links.mjs";
import { modelInfo } from "../tools/cook.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fixtureGlb = fileURLToPath(
  new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url),
);
const CLIP = "Walk";

/** Rebuild a valid GLB whose JSON omits one named animation; BIN chunk reused. */
function glbWithoutClip(bytes, clipName) {
  const buf = Buffer.from(bytes);
  assert.ok(buf.length >= 20, "truncated GLB");
  assert.equal(buf.toString("ascii", 0, 4), "glTF");
  assert.equal(buf.readUInt32LE(4), 2);
  assert.equal(buf.readUInt32LE(8), buf.length);
  let doc;
  let binChunk = null;
  for (let at = 12; at < buf.length; ) {
    assert.ok(at + 8 <= buf.length, "truncated GLB chunk header");
    const size = buf.readUInt32LE(at);
    const type = buf.readUInt32LE(at + 4);
    const end = at + 8 + size;
    assert.ok(end <= buf.length && end % 4 === 0, "invalid GLB chunk");
    if (type === 0x4e4f534a) {
      doc = JSON.parse(buf.subarray(at + 8, end).toString("utf8"));
    } else if (type === 0x004e4942) {
      binChunk = buf.subarray(at, end);
    }
    at = end;
  }
  assert.equal(doc?.asset?.version, "2.0");
  const names = (doc.animations || []).map((a) => a.name ?? "");
  assert.ok(names.includes(clipName), "fixture must expose " + clipName);
  doc.animations = (doc.animations || []).filter((a) => a.name !== clipName);
  if (!doc.animations.length) delete doc.animations;
  assert.equal(
    (doc.animations || []).some((a) => a.name === clipName),
    false,
  );
  const json = Buffer.from(JSON.stringify(doc));
  const jsonSize = Math.ceil(json.length / 4) * 4;
  const total = 12 + 8 + jsonSize + (binChunk ? binChunk.length : 0);
  const out = Buffer.alloc(total);
  out.write("glTF");
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonSize, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  out.fill(0x20, 20, 20 + jsonSize);
  json.copy(out, 20);
  if (binChunk) binChunk.copy(out, 20 + jsonSize);
  assert.ok(!modelInfo(out).clipNames.includes(clipName));
  return out;
}

async function nestedWorkspace(t) {
  const root = await mkdtemp(join(tmpdir(), "zone-asset-refresh-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "sources"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "prefabs"), { recursive: true });
  const sourcePath = join(root, "sources/surveyor.glb");
  await writeFile(sourcePath, await readFile(fixtureGlb));

  const prefab = {
    version: 1,
    entities: [
      {
        id: "body",
        shape: "mesh",
        asset: "../assets/anim.glb",
        animator: {
          initial: "walk",
          states: { walk: { clip: CLIP } },
        },
      },
    ],
  };
  // Nested: scene → bay fragment → actor prefab (color override on leaf).
  const bay = {
    version: 1,
    fragment: true,
    instances: [
      {
        id: "npc",
        source: "../prefabs/actor.json",
        overrides: {
          body: { color: [0.2, 0.8, 1, 1] },
        },
      },
    ],
  };
  const sceneA = {
    version: 1,
    instances: [
      {
        id: "west",
        source: "scenes/bay.json",
        overrides: {
          "npc/body": {
            asset: "assets/anim.glb",
            color: [0.2, 0.8, 1, 1],
          },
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
        asset: "../assets/anim.glb",
      },
    ],
  };
  await writeFile(join(root, "prefabs/actor.json"), JSON.stringify(prefab));
  await writeFile(join(root, "scenes/bay.json"), JSON.stringify(bay));
  await writeFile(join(root, "scene.json"), JSON.stringify(sceneA));
  await writeFile(join(root, "scenes/yard.json"), JSON.stringify(sceneB));
  const read = (rel) => readFile(join(root, rel));
  return { root, sourcePath, read };
}

test("nested prefab + two scenes: drop referred clip rolls back last-good import and overrides", async (t) => {
  const { root, sourcePath, read } = await nestedWorkspace(t);

  const imported = await importAsset(root, sourcePath, "anim", {
    settings: { note: "keep" },
  });
  assert.equal(imported.asset, "assets/anim.glb");
  assert.ok(imported.metrics.after.clipNames.includes(CLIP));
  assert.equal(digest(await read(imported.asset)), imported.sha256);

  const inspect = await assetLinks(root, {
    op: "inspect",
    source: "assets/anim.glb",
  });
  assert.deepEqual(inspect.affected, [
    ".engine-imports/anim.json",
    "prefabs/actor.json",
    "scene.json",
    "scenes/yard.json",
  ]);

  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/anim.glb",
      to: "assets/props/anim.glb",
      expectedRevision: "0".repeat(64),
    }),
    /Revision conflict/,
  );

  await assetLinks(root, {
    op: "move",
    source: "assets/anim.glb",
    to: "assets/props/anim.glb",
    expectedRevision: inspect.revision,
  });
  await assert.rejects(read("assets/anim.glb"), /ENOENT/);

  const scene = JSON.parse((await read("scene.json")).toString("utf8"));
  assert.equal(scene.instances[0].overrides["npc/body"].asset, "assets/props/anim.glb");
  assert.deepEqual(scene.instances[0].overrides["npc/body"].color, [
    0.2, 0.8, 1, 1,
  ]);
  const yard = JSON.parse((await read("scenes/yard.json")).toString("utf8"));
  assert.equal(yard.entities[0].asset, "../assets/props/anim.glb");
  const prefab = JSON.parse((await read("prefabs/actor.json")).toString("utf8"));
  assert.equal(prefab.entities[0].asset, "../assets/props/anim.glb");
  assert.equal(prefab.entities[0].animator.states.walk.clip, CLIP);
  const bay = JSON.parse((await read("scenes/bay.json")).toString("utf8"));
  assert.deepEqual(bay.instances[0].overrides.body.color, [0.2, 0.8, 1, 1]);

  const packedBefore = await read("assets/props/anim.glb");
  const shaBefore = digest(packedBefore);
  const receiptBefore = (await read(".engine-imports/anim.json")).toString("utf8");
  assert.ok(modelInfo(packedBefore).clipNames.includes(CLIP));

  // Valid GLB (cookable) that drops the clip referred by the nested prefab.
  await writeFile(sourcePath, glbWithoutClip(await readFile(fixtureGlb), CLIP));
  assert.ok(!modelInfo(await readFile(sourcePath)).clipNames.includes(CLIP));

  await assert.rejects(
    importAsset(root, sourcePath, "anim"),
    /clip|Walk|animation|referred|animator/i,
    "importAsset must reject when replacement drops a scene-referred clip",
  );

  assert.equal(digest(await read("assets/props/anim.glb")), shaBefore);
  assert.ok(modelInfo(await read("assets/props/anim.glb")).clipNames.includes(CLIP));
  assert.equal(
    (await read(".engine-imports/anim.json")).toString("utf8"),
    receiptBefore,
  );
  const sceneAfter = JSON.parse((await read("scene.json")).toString("utf8"));
  assert.equal(
    sceneAfter.instances[0].overrides["npc/body"].asset,
    "assets/props/anim.glb",
  );
  assert.deepEqual(sceneAfter.instances[0].overrides["npc/body"].color, [
    0.2, 0.8, 1, 1,
  ]);
  const yardAfter = JSON.parse((await read("scenes/yard.json")).toString("utf8"));
  assert.equal(yardAfter.entities[0].asset, "../assets/props/anim.glb");
  const prefabAfter = JSON.parse(
    (await read("prefabs/actor.json")).toString("utf8"),
  );
  assert.equal(prefabAfter.entities[0].asset, "../assets/props/anim.glb");
  assert.equal(prefabAfter.entities[0].animator.states.walk.clip, CLIP);
  await assert.rejects(read("assets/anim.glb"), /ENOENT/);

  await assert.rejects(
    refreshAssets(root),
    /clip|Walk|animation|referred|animator/i,
  );
  assert.equal(digest(await read("assets/props/anim.glb")), shaBefore);
});
