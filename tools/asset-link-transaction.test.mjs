import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assetLinks } from "./asset-links.mjs";
import { asset2dLinks } from "./asset2d-links.mjs";

async function glbProject(t) {
  const root = await mkdtemp(join(tmpdir(), "asset-link-tx-glb-"));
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
  const read = (path) => readFile(join(root, path), "utf8");
  return { root, read };
}

async function mediaProject(t) {
  const root = await mkdtemp(join(tmpdir(), "asset-link-tx-2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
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
      assets: { beacon: "assets/beacon.png" },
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
  const read = (path) => readFile(join(root, path), "utf8");
  return { root, read };
}

test("glb: dependent doc change with source unchanged rejects move; no mixed writes", async (t) => {
  const { root, read } = await glbProject(t);
  const before = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  const originals = {
    scene: await read("scene.json"),
    room: await read("scenes/room.json"),
    model: await read("assets/lamp.glb"),
  };

  const nextScene = JSON.parse(originals.scene);
  nextScene.entities[0].color = [0, 1, 0, 1];
  await writeFile(join(root, "scene.json"), JSON.stringify(nextScene));

  assert.equal(await read("assets/lamp.glb"), originals.model);
  const after = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  assert.notEqual(after.revision, before.revision);

  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "assets/props/lamp.glb",
      expectedRevision: before.revision,
    }),
    /Revision conflict/,
  );

  assert.equal(await read("assets/lamp.glb"), originals.model);
  assert.equal(await read("scene.json"), JSON.stringify(nextScene));
  assert.equal(await read("scenes/room.json"), originals.room);
  await assert.rejects(read("assets/props/lamp.glb"), /ENOENT/);
});

test("2d: dependent doc change with source unchanged rejects move; no mixed writes", async (t) => {
  const { root, read } = await mediaProject(t);
  const before = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/beacon.png",
  });
  const originals = {
    project: await read("project.2d.json"),
    port: await read("scenes/port.scene.json"),
    media: await read("assets/beacon.png"),
  };

  const nextPort = JSON.parse(originals.port);
  nextPort.nodes[0].x = 42;
  await writeFile(
    join(root, "scenes/port.scene.json"),
    JSON.stringify(nextPort) + "\n",
  );

  assert.equal(await read("assets/beacon.png"), originals.media);
  const after = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/beacon.png",
  });
  assert.notEqual(after.revision, before.revision);

  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: "assets/sprites/beacon.png",
      expectedRevision: before.revision,
    }),
    /Revision conflict/,
  );

  assert.equal(await read("assets/beacon.png"), originals.media);
  assert.equal(await read("project.2d.json"), originals.project);
  assert.equal(
    await read("scenes/port.scene.json"),
    JSON.stringify(nextPort) + "\n",
  );
  await assert.rejects(read("assets/sprites/beacon.png"), /ENOENT/);
});

test("glb: symlink to sibling destination is rejected without writes", async (t) => {
  const { root, read } = await glbProject(t);
  const { revision } = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  await mkdir(join(root, "assets/real-props"), { recursive: true });
  try {
    await symlink(
      join(root, "assets/real-props"),
      join(root, "assets/via-sibling"),
    );
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") return;
    throw error;
  }
  const scene = await read("scene.json");
  const room = await read("scenes/room.json");
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "assets/via-sibling/lamp.glb",
      expectedRevision: revision,
    }),
    /Symlinks|outside project/,
  );
  assert.equal(await read("assets/lamp.glb"), "lamp-bytes");
  assert.equal(await read("scene.json"), scene);
  assert.equal(await read("scenes/room.json"), room);
  await assert.rejects(read("assets/real-props/lamp.glb"), /ENOENT/);
});

test("2d: symlink to sibling destination is rejected without writes", async (t) => {
  const { root, read } = await mediaProject(t);
  const { revision } = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/beacon.png",
  });
  const project = await read("project.2d.json");
  const port = await read("scenes/port.scene.json");
  await mkdir(join(root, "assets/real-sprites"), { recursive: true });
  try {
    await symlink(
      join(root, "assets/real-sprites"),
      join(root, "assets/via-sibling"),
    );
  } catch (error) {
    if (error.code === "EPERM" || error.code === "EACCES") return;
    throw error;
  }
  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: "assets/via-sibling/beacon.png",
      expectedRevision: revision,
    }),
    /Symlinks|outside project/,
  );
  assert.equal(await read("assets/beacon.png"), "beacon-bytes");
  assert.equal(await read("project.2d.json"), project);
  assert.equal(await read("scenes/port.scene.json"), port);
  await assert.rejects(read("assets/real-sprites/beacon.png"), /ENOENT/);
});
