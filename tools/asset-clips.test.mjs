import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import {
  clipNamesFromEntity,
  preflightModelReimport,
  requiredClipsForModel,
} from "./asset-clips.mjs";
import { modelInfo } from "./cook.mjs";

const fixtureGlb = fileURLToPath(
  new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url),
);
const CLIP = "Walk";

async function glbWithoutClip(bytes, clipName) {
  const io = new NodeIO();
  const doc = await io.readBinary(bytes);
  for (const anim of doc.getRoot().listAnimations()) {
    if (anim.getName() === clipName) anim.dispose();
  }
  const out = Buffer.from(await io.writeBinary(doc));
  assert.ok(!modelInfo(out).clipNames.includes(clipName));
  return out;
}

test("clipNamesFromEntity collects animation and animator state clips", () => {
  assert.deepEqual(
    [...clipNamesFromEntity({
      animation: "Idle",
      animator: { states: { walk: { clip: CLIP } } },
    })].sort(),
    ["Idle", CLIP].sort(),
  );
});

test("preflight allows dropping clips not referenced in the project", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "asset-clips-unref-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  const bytes = await readFile(fixtureGlb);
  await writeFile(join(root, "assets/unused.glb"), bytes);
  await writeFile(
    join(root, "scene.json"),
    JSON.stringify({
      version: 1,
      entities: [
        { id: "prop", shape: "mesh", asset: "assets/other.glb" },
      ],
    }),
  );
  const stripped = await glbWithoutClip(bytes, CLIP);
  await preflightModelReimport(root, "assets/unused.glb", stripped);
});

test("preflight passes when required nested prefab clip remains", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "asset-clips-ok-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "prefabs"), { recursive: true });
  const bytes = await readFile(fixtureGlb);
  await writeFile(
    join(root, "prefabs/actor.json"),
    JSON.stringify({
      version: 1,
      entities: [
        {
          id: "body",
          shape: "mesh",
          asset: "../assets/anim.glb",
          animator: { initial: "walk", states: { walk: { clip: CLIP } } },
        },
      ],
    }),
  );
  const required = await requiredClipsForModel(root, "assets/anim.glb");
  assert.deepEqual([...required.keys()], [CLIP]);
  await preflightModelReimport(root, "assets/anim.glb", bytes);
});

test("preflight rejects missing clip with model path, file and clip", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "asset-clips-miss-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "prefabs"), { recursive: true });
  const bytes = await readFile(fixtureGlb);
  await writeFile(join(root, "assets/anim.glb"), bytes);
  await writeFile(
    join(root, "prefabs/actor.json"),
    JSON.stringify({
      version: 1,
      entities: [
        {
          id: "body",
          shape: "mesh",
          asset: "../assets/anim.glb",
          animator: { initial: "walk", states: { walk: { clip: CLIP } } },
        },
      ],
    }),
  );
  const stripped = await glbWithoutClip(bytes, CLIP);
  await assert.rejects(
    preflightModelReimport(root, "assets/anim.glb", stripped),
    (error) => {
      assert.match(error.message, /prefabs\/actor\.json/);
      assert.match(error.message, /\bbody\b/);
      assert.match(error.message, /missing clip Walk/);
      assert.match(error.message, /assets\/anim\.glb/);
      return true;
    },
  );
});