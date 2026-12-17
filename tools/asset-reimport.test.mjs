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
import { createHash } from "node:crypto";
import { importAsset, refreshAssets } from "./assets.mjs";
import { assetLinks } from "./asset-links.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fixtureGlb = fileURLToPath(
  new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url),
);

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), "asset-reimport-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "sources"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  const sourcePath = join(root, "sources/surveyor.glb");
  await writeFile(sourcePath, await readFile(fixtureGlb));
  const sceneA = {
    version: 1,
    entities: [
      {
        id: "hero",
        shape: "mesh",
        asset: "assets/anim.glb",
        animator: { clips: ["Walk"] },
      },
    ],
    instances: [
      {
        id: "prop",
        source: "scenes/prop.json",
        overrides: {
          hero: { color: [0.2, 0.8, 1, 1] },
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
  await writeFile(join(root, "scene.json"), JSON.stringify(sceneA));
  await writeFile(join(root, "scenes/yard.json"), JSON.stringify(sceneB));
  const read = (rel) => readFile(join(root, rel));
  return { root, sourcePath, read, sceneA, sceneB };
}

test("move then refresh keeps target path, id, overrides; bad source rolls back", async (t) => {
  const { root, sourcePath, read } = await project(t);
  const imported = await importAsset(root, sourcePath, "anim", {
    settings: { note: "keep" },
  });
  assert.equal(imported.asset, "assets/anim.glb");
  const receiptPath = ".engine-imports/anim.json";
  let receipt = JSON.parse((await read(receiptPath)).toString("utf8"));
  assert.equal(receipt.id, "anim");
  assert.deepEqual(receipt.settings, { note: "keep" });
  const packedBefore = await read(imported.asset);

  const inspect = await assetLinks(root, {
    op: "inspect",
    source: "assets/anim.glb",
  });
  await assetLinks(root, {
    op: "move",
    source: "assets/anim.glb",
    to: "assets/props/new.glb",
    expectedRevision: inspect.revision,
  });
  await assert.rejects(read("assets/anim.glb"), /ENOENT/);
  assert.ok(
    Buffer.from(await read("assets/props/new.glb")).equals(Buffer.from(packedBefore)),
  );

  const sourceBytes = await readFile(sourcePath);
  const tweaked = Buffer.from(sourceBytes);
  tweaked[tweaked.length - 1] ^= 0xff;
  await writeFile(sourcePath, tweaked);

  const [refreshed] = await refreshAssets(root);
  assert.equal(refreshed.asset, "assets/props/new.glb");
  await assert.rejects(read("assets/anim.glb"), /ENOENT/);
  const packedAfter = await read("assets/props/new.glb");
  assert.notEqual(digest(packedAfter), digest(packedBefore));

  receipt = JSON.parse((await read(receiptPath)).toString("utf8"));
  assert.equal(receipt.id, "anim");
  assert.equal(receipt.asset, "assets/props/new.glb");
  assert.deepEqual(receipt.settings, { note: "keep" });
  assert.ok(receipt.dependencies.some((d) => d.path === "sources/surveyor.glb"));

  const scene = JSON.parse((await read("scene.json")).toString("utf8"));
  assert.equal(scene.entities[0].asset, "assets/props/new.glb");
  assert.deepEqual(scene.instances[0].overrides.hero.color, [0.2, 0.8, 1, 1]);
  const yard = JSON.parse((await read("scenes/yard.json")).toString("utf8"));
  assert.equal(yard.entities[0].asset, "../assets/props/new.glb");

  const shaBeforeBad = digest(await read("assets/props/new.glb"));
  await writeFile(sourcePath, Buffer.from("{not-glb"));
  await assert.rejects(refreshAssets(root));
  assert.equal(digest(await read("assets/props/new.glb")), shaBeforeBad);
  await assert.rejects(read("assets/anim.glb"), /ENOENT/);
});

test("import rejects destination equal to source", async (t) => {
  const { root } = await project(t);
  const glb = join(root, "assets/inline.glb");
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(glb, await readFile(fixtureGlb));
  await assert.rejects(
    importAsset(root, glb, "inline", { asset: "assets/inline.glb" }),
    /outside the generated destination/,
  );
});

test("manual reimport after move keeps cooked clips at moved path", async (t) => {
  const { root, sourcePath, read } = await project(t);
  const first = await importAsset(root, sourcePath, "anim");
  assert.equal(first.asset, "assets/anim.glb");
  assert.ok(first.metrics.after.clipNames.includes("Walk"));
  const packedBefore = await read(first.asset);

  const inspect = await assetLinks(root, {
    op: "inspect",
    source: "assets/anim.glb",
  });
  await assetLinks(root, {
    op: "move",
    source: "assets/anim.glb",
    to: "assets/props/new.glb",
    expectedRevision: inspect.revision,
  });

  const reimported = await importAsset(root, sourcePath, "anim");
  assert.equal(reimported.asset, "assets/props/new.glb");
  assert.ok(reimported.metrics.after.clipNames.includes("Walk"));
  assert.ok(reimported.metrics.after.clips >= 1);
  await assert.rejects(read("assets/anim.glb"), /ENOENT/);
  const packedAfter = await read("assets/props/new.glb");
  assert.ok(Buffer.from(packedAfter).equals(Buffer.from(packedBefore)));
  assert.ok(Buffer.from(packedAfter).includes(Buffer.from('"Walk"')));
  const receipt = JSON.parse(
    (await read(".engine-imports/anim.json")).toString("utf8"),
  );
  assert.equal(receipt.asset, "assets/props/new.glb");
  assert.equal(receipt.id, "anim");
});

test("import rejects competing id and malformed receipt paths", async (t) => {
  const { root, sourcePath, read } = await project(t);
  await importAsset(root, sourcePath, "anim");
  const inspect = await assetLinks(root, {
    op: "inspect",
    source: "assets/anim.glb",
  });
  await assetLinks(root, {
    op: "move",
    source: "assets/anim.glb",
    to: "assets/props/new.glb",
    expectedRevision: inspect.revision,
  });

  await assert.rejects(
    importAsset(root, sourcePath, "other", {
      asset: "assets/props/new.glb",
    }),
    /claimed by import id anim/,
  );
  await assert.rejects(read("assets/anim.glb"), /ENOENT/);
  assert.equal(
    JSON.parse((await read(".engine-imports/anim.json")).toString("utf8"))
      .asset,
    "assets/props/new.glb",
  );

  await writeFile(join(root, ".engine-imports/anim.json"), "{not-json");
  await assert.rejects(
    importAsset(root, sourcePath, "anim"),
    /Malformed import receipt/,
  );

  await writeFile(
    join(root, ".engine-imports/anim.json"),
    JSON.stringify({
      version: 1,
      id: "anim",
      asset: "../outside.glb",
      source: "sources/surveyor.glb",
      dependencies: [],
      sha256: "0".repeat(64),
      cookVersion: 2,
      bytes: 1,
    }) + "\n",
  );
  await assert.rejects(
    importAsset(root, sourcePath, "anim"),
    /Unsafe import receipt asset path/,
  );

  await writeFile(
    join(root, ".engine-imports/broken.json"),
    JSON.stringify({
      version: 1,
      id: "broken",
      asset: "/tmp/escape.glb",
      source: "sources/surveyor.glb",
      dependencies: [],
      sha256: "0".repeat(64),
      cookVersion: 2,
      bytes: 1,
    }) + "\n",
  );
  await assert.rejects(
    importAsset(root, sourcePath, "broken"),
    /Unsafe import receipt asset path/,
  );
});

test("saveReceipt false still imports without reading a receipt dest", async (t) => {
  const { root, sourcePath, read } = await project(t);
  const imported = await importAsset(root, sourcePath, "grid", {
    saveReceipt: false,
  });
  assert.equal(imported.asset, "assets/grid.glb");
  assert.ok(imported.metrics.after.clipNames.includes("Walk"));
  await assert.rejects(read(".engine-imports/grid.json"), /ENOENT/);
  assert.ok((await read("assets/grid.glb")).byteLength > 0);
});