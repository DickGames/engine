import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { exists, projectPath } from "./files.mjs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { batchEdit2d } from "./batch2d.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");

function sceneDoc(extra = {}) {
  return {
    version: 1,
    prefabs: {
      sprite: { width: 16, height: 16, components: { sprite: {} } },
    },
    nodes: [
      {
        id: "root",
        x: 0,
        y: 0,
        children: [
          { id: "hero", prefab: "sprite", x: 10, components: { marker: { n: 1 } } },
          { id: "tree", x: 5, y: 5 },
        ],
      },
    ],
    ...extra,
  };
}

function project2d(scenes) {
  return {
    version: 1,
    id: "batch",
    title: "Batch",
    width: 320,
    height: 180,
    entry: "main.mjs",
    renderer: "canvas",
    scenes,
    start: Object.keys(scenes)[0],
    assets: {},
  };
}

async function fixture(t, scenes) {
  const root = await mkdtemp(join(tmpdir(), "batch2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "project.2d.json"), JSON.stringify(project2d(scenes)) + "\n");
  await writeFile(join(root, "main.mjs"), "export {};\n");
  const files = {};
  for (const [id, rel] of Object.entries(scenes)) {
    const doc = id === "two" ? sceneDoc({ nodes: [{ id: "only", x: 0, y: 0 }] }) : sceneDoc();
    const text = JSON.stringify(doc, null, 2) + "\n";
    const dir = dirname(rel);
    if (dir !== ".") await mkdir(join(root, dir), { recursive: true });
    const path = join(root, rel);
    await writeFile(path, text);
    files[rel] = { text, revision: hash(text) };
  }
  return { root, files };
}

test("applies multi-scene batch with components, insert and remove", async (t) => {
  const scenes = { one: "a.scene.json", two: "scenes/b.scene.json" };
  const { root, files } = await fixture(t, scenes);
  const result = await batchEdit2d(root, {
    edits: [
      {
        scene: "a.scene.json",
        expectedRevision: files["a.scene.json"].revision,
        changes: [
          { node: "root/tree", set: { x: 9 } },
          { parent: "root", insert: { id: "bush", x: 1, y: 2 } },
          { node: "root/hero", components: { merge: { marker: { n: 2 } } } },
        ],
      },
      {
        scene: "scenes/b.scene.json",
        expectedRevision: files["scenes/b.scene.json"].revision,
        changes: [{ node: "only", remove: true }, { insert: { id: "repl", x: 3, y: 4 } }],
      },
    ],
  });
  assert.equal(result.revisions["a.scene.json"], hash(await readFile(join(root, "a.scene.json"))));
  const a = JSON.parse(await readFile(join(root, "a.scene.json"), "utf8"));
  assert.equal(a.nodes[0].children.find((n) => n.id === "tree").x, 9);
  assert.ok(a.nodes[0].children.some((n) => n.id === "bush"));
  assert.equal(a.nodes[0].children.find((n) => n.id === "hero").components.marker.n, 2);
  const b = JSON.parse(await readFile(join(root, "scenes/b.scene.json"), "utf8"));
  assert.deepEqual(b.nodes.map((n) => n.id), ["repl"]);
});

test("conflict on second scene leaves first file unchanged", async (t) => {
  const scenes = { one: "a.scene.json", two: "b.scene.json" };
  const { root, files } = await fixture(t, scenes);
  const aBefore = await readFile(join(root, "a.scene.json"), "utf8");
  const bBefore = await readFile(join(root, "b.scene.json"), "utf8");
  await writeFile(join(root, "b.scene.json"), bBefore + " ");
  await assert.rejects(
    batchEdit2d(root, {
      edits: [
        {
          scene: "a.scene.json",
          expectedRevision: files["a.scene.json"].revision,
          changes: [{ node: "root/tree", set: { x: 1 } }],
        },
        {
          scene: "b.scene.json",
          expectedRevision: files["b.scene.json"].revision,
          changes: [{ node: "only", set: { x: 2 } }],
        },
      ],
    }),
    /Revision conflict: b\.scene\.json/,
  );
  assert.equal(await readFile(join(root, "a.scene.json"), "utf8"), aBefore);
  assert.equal(await readFile(join(root, "b.scene.json"), "utf8"), bBefore + " ");
});

test("invalid prefab is rejected before any write", async (t) => {
  const scenes = { one: "a.scene.json", two: "b.scene.json" };
  const { root, files } = await fixture(t, scenes);
  const beforeA = await readFile(join(root, "a.scene.json"), "utf8");
  const beforeB = await readFile(join(root, "b.scene.json"), "utf8");
  await assert.rejects(
    batchEdit2d(root, {
      edits: [
        {
          scene: "a.scene.json",
          expectedRevision: files["a.scene.json"].revision,
          changes: [{ node: "root/tree", set: { x: 1 } }],
        },
        {
          scene: "b.scene.json",
          expectedRevision: files["b.scene.json"].revision,
          changes: [{ parent: "", insert: { id: "bad", prefab: "missing" } }],
        },
      ],
    }),
    /missing prefab/,
  );
  assert.equal(await readFile(join(root, "a.scene.json"), "utf8"), beforeA);
  assert.equal(await readFile(join(root, "b.scene.json"), "utf8"), beforeB);
});

test("undo and redo restore exact bytes", async (t) => {
  const scenes = { one: "a.scene.json" };
  const { root, files } = await fixture(t, scenes);
  const original = files["a.scene.json"].text;
  const applied = await batchEdit2d(root, {
    edits: [
      {
        scene: "a.scene.json",
        expectedRevision: files["a.scene.json"].revision,
        changes: [
          { node: "root/hero", components: { remove: ["marker"] } },
          { node: "root/tree", set: { y: 7 } },
        ],
      },
    ],
  });
  const changed = await readFile(join(root, "a.scene.json"), "utf8");
  assert.notEqual(changed, original);
  const undone = await batchEdit2d(root, applied.undo);
  assert.equal(await readFile(join(root, "a.scene.json"), "utf8"), original);
  assert.equal(undone.revisions["a.scene.json"], hash(original));
  const redone = await batchEdit2d(root, undone.undo);
  assert.equal(await readFile(join(root, "a.scene.json"), "utf8"), changed);
  assert.equal(redone.revisions["a.scene.json"], hash(changed));
});

test("dryRun validates without writing", async (t) => {
  const scenes = { one: "a.scene.json" };
  const { root, files } = await fixture(t, scenes);
  const text = files["a.scene.json"].text;
  const preview = await batchEdit2d(root, {
    dryRun: true,
    edits: [
      {
        scene: "a.scene.json",
        expectedRevision: files["a.scene.json"].revision,
        changes: [{ node: "root/tree", set: { x: 99 } }],
      },
    ],
  });
  assert.equal(preview.dryRun, true);
  assert.equal(await readFile(join(root, "a.scene.json"), "utf8"), text);
});

test("batch write leaves no file-transaction journal", async (t) => {
  const scenes = { one: "a.scene.json" };
  const { root, files } = await fixture(t, scenes);
  await batchEdit2d(root, {
    edits: [
      {
        scene: "a.scene.json",
        expectedRevision: files["a.scene.json"].revision,
        changes: [{ node: "root/tree", set: { x: 42 } }],
      },
    ],
  });
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    false,
  );
});

test("rejects unsafe paths and forbidden set keys", async (t) => {
  const scenes = { one: "a.scene.json" };
  const { root, files } = await fixture(t, scenes);
  const rev = files["a.scene.json"].revision;
  await assert.rejects(
    batchEdit2d(root, {
      edits: [{ scene: "../evil.scene.json", expectedRevision: rev, changes: [{ node: "root", set: { x: 1 } }] }],
    }),
    /outside project|not registered/,
  );
  await assert.rejects(
    batchEdit2d(root, {
      edits: [{ scene: "a.scene.json", expectedRevision: rev, changes: [{ node: "root", set: { children: [] } }] }],
    }),
    /Cannot set children/,
  );
  await assert.rejects(
    batchEdit2d(root, {
      edits: [{ scene: "a.scene.json", expectedRevision: rev, changes: [{ node: "root/hero/glow", set: { x: 1 } }] }],
    }),
    /Unknown node/,
  );
});