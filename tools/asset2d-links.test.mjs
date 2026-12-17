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
import { asset2dLinks } from "./asset2d-links.mjs";
import { readProject } from "./project2d.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "asset2d-links-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "atlas"), { recursive: true });
  await writeFile(join(root, "assets/beacon.png"), "beacon-bytes");
  await writeFile(join(root, "assets/chime.ogg"), "chime-bytes");
  await writeFile(join(root, "main.mjs"), "export {};\n");

  const project = {
    version: 1,
    id: "harbor",
    title: "Harbor",
    width: 320,
    height: 180,
    entry: "main.mjs",
    renderer: "canvas",
    start: "port",
    scenes: {
      port: "scenes/port.scene.json",
      quay: "scenes/quay.scene.json",
    },
    assets: {
      beacon: "assets/beacon.png",
      chime: "assets/chime.ogg",
      sheet: "atlas/sheet.json",
    },
  };
  const port = {
    version: 1,
    prefabs: {
      marker: {
        width: 16,
        height: 16,
        components: {
          sprite: { src: "assets/beacon.png" },
        },
      },
    },
    nodes: [
      {
        id: "note",
        components: { label: { text: "assets/beacon.png" } },
      },
      {
        id: "beacon",
        prefab: "marker",
        x: 8,
        y: 8,
        components: {
          sprite: { src: "assets/beacon.png", frame: 0 },
        },
      },
    ],
  };
  const quay = {
    version: 1,
    prefabs: {},
    nodes: [
      {
        id: "copy",
        width: 16,
        height: 16,
        components: {
          sprite: { path: "../assets/beacon.png" },
          sound: { src: "assets/chime.ogg" },
        },
      },
    ],
  };
  const atlas = {
    size: 16,
    padding: 1,
    extrude: 0,
    pages: [{ path: "atlas/sheet-0.png", sha256: "abc", width: 16, height: 16 }],
    frames: [
      {
        id: "beacon",
        path: "assets/beacon.png",
        page: 0,
        x: 1,
        y: 1,
        w: 8,
        h: 8,
        sourceW: 8,
        sourceH: 8,
        offsetX: 0,
        offsetY: 0,
        pivot: [0.5, 0.5],
        duration: null,
        uv: [0.0625, 0.0625, 0.5, 0.5],
      },
      {
        id: "other",
        path: "assets/other.png",
        page: 0,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        sourceW: 1,
        sourceH: 1,
        offsetX: 0,
        offsetY: 0,
        pivot: [0.5, 0.5],
        duration: null,
        uv: [0, 0, 0.0625, 0.0625],
      },
    ],
  };

  await writeFile(join(root, "project.2d.json"), JSON.stringify(project) + "\n");
  await writeFile(join(root, "scenes/port.scene.json"), JSON.stringify(port) + "\n");
  await writeFile(join(root, "scenes/quay.scene.json"), JSON.stringify(quay) + "\n");
  await writeFile(join(root, "atlas/sheet.json"), JSON.stringify(atlas) + "\n");

  const read = (path) => readFile(join(root, path), "utf8");
  return { root, read, project, port, quay, atlas };
}

test("inspect finds project, two scenes and atlas; move updates only media refs", async (t) => {
  const { root, read } = await fixture(t);
  const before = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/beacon.png",
  });
  assert.equal(before.source, "assets/beacon.png");
  assert.match(before.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(before.affected, [
    "atlas/sheet.json",
    "project.2d.json",
    "scenes/port.scene.json",
    "scenes/quay.scene.json",
  ]);

  const preview = await asset2dLinks(root, {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: before.revision,
    dryRun: true,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.to, "assets/sprites/beacon.png");
  assert.equal(await read("assets/beacon.png"), "beacon-bytes");
  assert.equal(
    JSON.parse(await read("project.2d.json")).assets.beacon,
    "assets/beacon.png",
  );

  const moved = await asset2dLinks(root, {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: before.revision,
  });
  assert.equal(moved.dryRun, false);
  assert.equal(moved.revision, preview.proposedRevision);
  assert.equal(await read("assets/sprites/beacon.png"), "beacon-bytes");
  await assert.rejects(read("assets/beacon.png"), /ENOENT/);

  const project = JSON.parse(await read("project.2d.json"));
  assert.equal(project.assets.beacon, "assets/sprites/beacon.png");
  assert.equal(project.assets.chime, "assets/chime.ogg");
  assert.equal(project.assets.sheet, "atlas/sheet.json");

  const port = JSON.parse(await read("scenes/port.scene.json"));
  assert.equal(port.nodes[0].components.label.text, "assets/beacon.png");
  assert.equal(port.prefabs.marker.components.sprite.src, "assets/sprites/beacon.png");
  assert.equal(port.nodes[1].components.sprite.src, "assets/sprites/beacon.png");
  assert.equal(port.nodes[1].components.sprite.frame, 0);

  const quay = JSON.parse(await read("scenes/quay.scene.json"));
  assert.equal(quay.nodes[0].components.sprite.path, "../assets/sprites/beacon.png");
  assert.equal(quay.nodes[0].components.sound.src, "assets/chime.ogg");

  const atlas = JSON.parse(await read("atlas/sheet.json"));
  assert.equal(atlas.frames[0].path, "assets/sprites/beacon.png");
  assert.equal(atlas.frames[1].path, "assets/other.png");
  assert.equal(atlas.pages[0].path, "atlas/sheet-0.png");
  assert.equal(atlas.frames[0].w, 8);

  const loaded = await readProject(root);
  assert.equal(loaded.assets.beacon, "assets/sprites/beacon.png");

  const after = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/sprites/beacon.png",
  });
  assert.equal(after.revision, moved.revision);
  assert.deepEqual(after.affected, before.affected);
});

test("dry-run leaves files untouched; stale revision is rejected", async (t) => {
  const { root, read } = await fixture(t);
  const { revision } = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/beacon.png",
  });
  const originals = {
    project: await read("project.2d.json"),
    port: await read("scenes/port.scene.json"),
    quay: await read("scenes/quay.scene.json"),
    atlas: await read("atlas/sheet.json"),
    media: await read("assets/beacon.png"),
  };
  const preview = await asset2dLinks(root, {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: revision,
    dryRun: true,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(await read("project.2d.json"), originals.project);
  assert.equal(await read("scenes/port.scene.json"), originals.port);
  assert.equal(await read("scenes/quay.scene.json"), originals.quay);
  assert.equal(await read("atlas/sheet.json"), originals.atlas);
  assert.equal(await read("assets/beacon.png"), originals.media);

  await writeFile(join(root, "assets/beacon.png"), "beacon-v2");
  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: "assets/sprites/beacon.png",
      expectedRevision: preview.revision,
    }),
    /Revision conflict/,
  );
  assert.equal(await read("assets/beacon.png"), "beacon-v2");
  assert.equal(await read("project.2d.json"), originals.project);
});

test("revision conflict and destination collision", async (t) => {
  const { root } = await fixture(t);
  const { revision } = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/beacon.png",
  });
  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: "assets/sprites/beacon.png",
      expectedRevision: "0".repeat(64),
    }),
    /Revision conflict/,
  );
  await mkdir(join(root, "assets/sprites"), { recursive: true });
  await writeFile(join(root, "assets/sprites/beacon.png"), "taken");
  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: "assets/sprites/beacon.png",
      expectedRevision: revision,
    }),
    /Destination exists/,
  );
  assert.equal(await readFile(join(root, "assets/beacon.png"), "utf8"), "beacon-bytes");
});

test("missing source and no outside writes", async (t) => {
  const { root, read } = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), "asset2d-links-out-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "marker.txt"), "keep");
  await assert.rejects(
    asset2dLinks(root, { op: "inspect", source: "assets/missing.png" }),
    /Missing texture\/sound/,
  );
  const { revision } = await asset2dLinks(root, {
    op: "inspect",
    source: "assets/beacon.png",
  });
  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: "../escape.png",
      expectedRevision: revision,
    }),
    /outside project|Expected a project/,
  );
  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: join(outside, "stolen.png"),
      expectedRevision: revision,
    }),
    /outside project|Expected a project/,
  );
  try {
    await symlink(outside, join(root, "assets/link-out"));
    await assert.rejects(
      asset2dLinks(root, {
        op: "move",
        source: "assets/beacon.png",
        to: "assets/link-out/stolen.png",
        expectedRevision: revision,
      }),
      /Symlinks|outside project/,
    );
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
  }
  assert.equal(await readFile(join(outside, "marker.txt"), "utf8"), "keep");
  assert.equal(await read("assets/beacon.png"), "beacon-bytes");
});

test("rejects bad ops and non-media paths", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(asset2dLinks(root, null), /Expected options object/);
  await assert.rejects(
    asset2dLinks(root, { op: "inspect" }),
    /Expected source path/,
  );
  await assert.rejects(
    asset2dLinks(root, { op: "rename", source: "assets/beacon.png" }),
    /Expected op inspect or move/,
  );
  await assert.rejects(
    asset2dLinks(root, { op: "inspect", source: "assets/beacon.glb" }),
    /Expected a project texture\/sound/,
  );
  await assert.rejects(
    asset2dLinks(root, {
      op: "inspect",
      source: "assets/beacon.png",
      to: "assets/x.png",
    }),
    /inspect does not take to/,
  );
  await assert.rejects(
    asset2dLinks(root, {
      op: "move",
      source: "assets/beacon.png",
      to: "assets/beacon.png",
    }),
    /Source and destination are the same/,
  );
});
