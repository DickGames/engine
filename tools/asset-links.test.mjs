import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assetLinks } from "./asset-links.mjs";
import { atomicWrite, exists, projectPath } from "./files.mjs";
import { recoverFiles } from "./file-transaction.mjs";

const digest = (b) => createHash("sha256").update(b).digest("hex");

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "asset-links-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "prefabs"), { recursive: true });
  await mkdir(join(root, ".engine-imports"), { recursive: true });
  await writeFile(join(root, "assets/lamp.glb"), "lamp-bytes");
  const prefab = {
    version: 1,
    entities: [
      {
        id: "mesh",
        shape: "mesh",
        asset: "../assets/lamp.glb",
        lod: { asset: "../assets/lamp.glb", distance: 12 },
      },
    ],
  };
  const sceneA = {
    version: 1,
    entities: [
      {
        id: "note",
        components: { label: "assets/lamp.glb" },
      },
      {
        id: "direct",
        shape: "mesh",
        asset: "assets/lamp.glb",
      },
    ],
    instances: [
      {
        id: "prop",
        source: "prefabs/item.json",
        overrides: {
          mesh: {
            asset: "assets/lamp.glb",
            color: [1, 0, 0, 1],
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
        asset: "../assets/lamp.glb",
      },
    ],
  };
  const receipt = {
    version: 1,
    asset: "assets/lamp.glb",
    source: "sources/lamp.blend",
    sha256: "abc",
    id: "lamp",
    settings: { lod: 0.5 },
  };
  await writeFile(join(root, "prefabs/item.json"), JSON.stringify(prefab));
  await writeFile(join(root, "scene.json"), JSON.stringify(sceneA));
  await writeFile(join(root, "scenes/room.json"), JSON.stringify(sceneB));
  await writeFile(
    join(root, ".engine-imports/lamp.json"),
    JSON.stringify(receipt),
  );
  const read = (path) => readFile(join(root, path), "utf8");
  return { root, read, sceneA, sceneB, prefab, receipt };
}

test("inspect finds two scenes, prefab and import; move updates only model refs", async (t) => {
  const { root, read } = await fixture(t);
  const before = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  assert.equal(before.source, "assets/lamp.glb");
  assert.match(before.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(before.affected, [
    ".engine-imports/lamp.json",
    "prefabs/item.json",
    "scene.json",
    "scenes/room.json",
  ]);

  const preview = await assetLinks(root, {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: before.revision,
    dryRun: true,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.to, "assets/props/lamp.glb");
  assert.equal(await read("assets/lamp.glb"), "lamp-bytes");
  assert.equal(JSON.parse(await read("scene.json")).entities[1].asset, "assets/lamp.glb");

  const moved = await assetLinks(root, {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: before.revision,
  });
  assert.equal(moved.dryRun, false);
  assert.equal(moved.revision, preview.proposedRevision);
  assert.equal(await read("assets/props/lamp.glb"), "lamp-bytes");
  await assert.rejects(read("assets/lamp.glb"), /ENOENT/);

  const scene = JSON.parse(await read("scene.json"));
  assert.equal(scene.entities[0].components.label, "assets/lamp.glb");
  assert.equal(scene.entities[1].asset, "assets/props/lamp.glb");
  assert.equal(scene.instances[0].overrides.mesh.asset, "assets/props/lamp.glb");
  assert.deepEqual(scene.instances[0].overrides.mesh.color, [1, 0, 0, 1]);

  const room = JSON.parse(await read("scenes/room.json"));
  assert.equal(room.entities[0].asset, "../assets/props/lamp.glb");

  const prefab = JSON.parse(await read("prefabs/item.json"));
  assert.equal(prefab.entities[0].asset, "../assets/props/lamp.glb");
  assert.equal(prefab.entities[0].lod.asset, "../assets/props/lamp.glb");
  assert.equal(prefab.entities[0].lod.distance, 12);

  const receipt = JSON.parse(await read(".engine-imports/lamp.json"));
  assert.equal(receipt.asset, "assets/props/lamp.glb");
  assert.equal(receipt.source, "sources/lamp.blend");
  assert.equal(receipt.id, "lamp");
  assert.deepEqual(receipt.settings, { lod: 0.5 });
  assert.equal(receipt.sha256, "abc");

  const after = await assetLinks(root, {
    op: "inspect",
    source: "assets/props/lamp.glb",
  });
  assert.equal(after.revision, moved.revision);
  assert.deepEqual(after.affected, before.affected);
});

test("dry-run leaves files untouched", async (t) => {
  const { root, read } = await fixture(t);
  const { revision } = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  const originals = {
    scene: await read("scene.json"),
    room: await read("scenes/room.json"),
    prefab: await read("prefabs/item.json"),
    receipt: await read(".engine-imports/lamp.json"),
    model: await read("assets/lamp.glb"),
  };
  await assetLinks(root, {
    op: "move",
    source: "assets/lamp.glb",
    to: "assets/props/lamp.glb",
    expectedRevision: revision,
    dryRun: true,
  });
  assert.equal(await read("scene.json"), originals.scene);
  assert.equal(await read("scenes/room.json"), originals.room);
  assert.equal(await read("prefabs/item.json"), originals.prefab);
  assert.equal(await read(".engine-imports/lamp.json"), originals.receipt);
  assert.equal(await read("assets/lamp.glb"), originals.model);
});

test("revision conflict and destination collision", async (t) => {
  const { root } = await fixture(t);
  const { revision } = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "assets/props/lamp.glb",
      expectedRevision: "0".repeat(64),
    }),
    /Revision conflict/,
  );
  await mkdir(join(root, "assets/props"), { recursive: true });
  await writeFile(join(root, "assets/props/lamp.glb"), "taken");
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "assets/props/lamp.glb",
      expectedRevision: revision,
    }),
    /Destination exists/,
  );
  assert.equal(await readFile(join(root, "assets/lamp.glb"), "utf8"), "lamp-bytes");
});

test("missing source and no outside writes", async (t) => {
  const { root, read } = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), "asset-links-out-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "marker.txt"), "keep");
  await assert.rejects(
    assetLinks(root, { op: "inspect", source: "assets/missing.glb" }),
    /Missing model/,
  );
  const { revision } = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "../escape.glb",
      expectedRevision: revision,
    }),
    /outside project|Expected a project/,
  );
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: join(outside, "stolen.glb"),
      expectedRevision: revision,
    }),
    /outside project|Expected a project/,
  );
  try {
    await symlink(outside, join(root, "assets/link-out"));
    await assert.rejects(
      assetLinks(root, {
        op: "move",
        source: "assets/lamp.glb",
        to: "assets/link-out/stolen.glb",
        expectedRevision: revision,
      }),
      /Symlinks|outside project/,
    );
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
  }
  assert.equal(await readFile(join(outside, "marker.txt"), "utf8"), "keep");
  assert.equal(await read("assets/lamp.glb"), "lamp-bytes");
});

test("failure mid-write rolls back document edits", async (t) => {
  const { root, read } = await fixture(t);
  const { revision } = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  const originalScene = await read("scene.json");
  const originalRoom = await read("scenes/room.json");
  const originalPrefab = await read("prefabs/item.json");
  const originalReceipt = await read(".engine-imports/lamp.json");
  await chmod(join(root, "scenes"), 0o555);
  t.after(async () => {
    try {
      await chmod(join(root, "scenes"), 0o755);
    } catch {
      /* ignored */
    }
  });
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "assets/props/lamp.glb",
      expectedRevision: revision,
    }),
    (err) => {
      assert.match(err.message, /; rolled back$/);
      return true;
    },
  );
  await chmod(join(root, "scenes"), 0o755);
  assert.equal(await read("scene.json"), originalScene);
  assert.equal(await read("scenes/room.json"), originalRoom);
  assert.equal(await read("prefabs/item.json"), originalPrefab);
  assert.equal(await read(".engine-imports/lamp.json"), originalReceipt);
  assert.equal(await read("assets/lamp.glb"), "lamp-bytes");
});

test("move preflight pending journal and conflict omit false rollback", async (t) => {
  const { root, read } = await fixture(t);
  const { revision } = await assetLinks(root, {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  const before = Buffer.from(await read("scene.json"), "utf8");
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: false,
        written: [],
        files: [
          {
            path: "scene.json",
            beforeAbsent: false,
            beforeB64: before.toString("base64"),
            beforeHash: digest(before),
            afterAbsent: false,
            afterHash: digest(Buffer.from("other\n")),
          },
        ],
      }),
      "utf8",
    ),
  );
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "assets/props/lamp.glb",
      expectedRevision: revision,
    }),
    (err) => {
      assert.match(err.message, /^Incomplete file transaction$/);
      assert.doesNotMatch(err.message, /rolled back/);
      return true;
    },
  );
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    true,
  );

  await recoverFiles(root);
  await writeFile(join(root, "scene.json"), before);
  await writeFile(join(root, "assets/lamp.glb"), "changed-externally");
  await assert.rejects(
    assetLinks(root, {
      op: "move",
      source: "assets/lamp.glb",
      to: "assets/props/lamp.glb",
      expectedRevision: revision,
    }),
    (err) => {
      assert.match(err.message, /Revision conflict/);
      assert.doesNotMatch(err.message, /rolled back|recovery required|no changes/);
      return true;
    },
  );
  assert.equal(await read("assets/lamp.glb"), "changed-externally");
});
