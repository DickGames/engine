import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editScene2d } from "./edit2d.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");

function sample() {
  return {
    version: 1,
    prefabs: {
      sprite: { x: 1, y: 2, children: [{ id: "glow", x: 0, y: 0 }] },
    },
    nodes: [
      {
        id: "root",
        x: 0,
        y: 0,
        children: [
          { id: "hero", prefab: "sprite", x: 10, y: 4 },
          { id: "tree", x: 5, y: 5 },
        ],
      },
    ],
  };
}

async function project(t, doc = sample()) {
  const root = await mkdtemp(join(tmpdir(), "edit2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "scenes"));
  const path = "scenes/isle.scene.json";
  const text = JSON.stringify(doc) + "\n";
  await writeFile(join(root, path), text);
  return { root, path, text, revision: hash(text) };
}

test("inspect expands nodes and filters by path", async (t) => {
  const { root, path, revision } = await project(t);
  const full = await editScene2d(root, path, { op: "inspect" });
  assert.equal(full.revision, revision);
  assert.deepEqual(
    full.nodes.map((n) => n.path),
    ["root", "root/hero", "root/hero/glow", "root/tree"],
  );
  assert.equal(full.nodes[1].x, 10);
  assert.equal(full.nodes[1].y, 4);
  assert.equal(full.nodes[2].parent, "root/hero");
  const one = await editScene2d(root, path, { op: "inspect", node: "root/tree" });
  assert.equal(one.nodes.length, 1);
  assert.equal(one.nodes[0].path, "root/tree");
  await assert.rejects(
    editScene2d(root, path, { op: "inspect", node: "missing" }),
    /Unknown node/,
  );
});

test("apply and undo round-trip restores exact bytes", async (t) => {
  const { root, path, text, revision } = await project(t);
  const applied = await editScene2d(root, path, {
    op: "apply",
    expectedRevision: revision,
    changes: [{ node: "root/tree", set: { x: 9, y: 8 } }],
  });
  assert.equal(applied.undo.op, "undo");
  assert.equal(applied.undo.source, text);
  assert.equal(applied.undo.expectedRevision, applied.revision);
  const changed = await readFile(join(root, path), "utf8");
  assert.notEqual(changed, text);
  assert.equal(hash(changed), applied.revision);
  const seen = await editScene2d(root, path, { op: "inspect", node: "root/tree" });
  assert.equal(seen.nodes[0].x, 9);
  assert.equal(seen.nodes[0].y, 8);
  const undone = await editScene2d(root, path, applied.undo);
  assert.equal(await readFile(join(root, path), "utf8"), text);
  assert.equal(undone.revision, revision);
  assert.equal(undone.undo.expectedRevision, revision);
  assert.equal(undone.undo.source, changed);
  const redo = await editScene2d(root, path, undone.undo);
  assert.equal(await readFile(join(root, path), "utf8"), changed);
  assert.equal(redo.revision, applied.revision);
});

test("apply rejects stale revision, forbidden fields and expanded-only nodes", async (t) => {
  const { root, path, revision } = await project(t);
  await assert.rejects(
    editScene2d(root, path, {
      op: "apply",
      expectedRevision: "0".repeat(64),
      changes: [{ node: "root/tree", set: { x: 1 } }],
    }),
    /Revision conflict/,
  );
  await assert.rejects(
    editScene2d(root, path, {
      op: "apply",
      expectedRevision: revision,
      changes: [{ node: "root/tree", set: { id: "other" } }],
    }),
    /Cannot set id/,
  );
  await assert.rejects(
    editScene2d(root, path, {
      op: "apply",
      expectedRevision: revision,
      changes: [{ node: "root/tree", set: { children: [] } }],
    }),
    /Cannot set children/,
  );
  await assert.rejects(
    editScene2d(root, path, {
      op: "apply",
      expectedRevision: revision,
      changes: [{ node: "root/tree", set: { proto: "sprite" } }],
    }),
    /Cannot set proto/,
  );
  await assert.rejects(
    editScene2d(root, path, {
      op: "apply",
      expectedRevision: revision,
      changes: [{ node: "root/hero/glow", set: { x: 3 } }],
    }),
    /Unknown node/,
  );
  assert.equal(await readFile(join(root, path), "utf8"), JSON.stringify(sample()) + "\n");
});

test("dryRun validates without writing", async (t) => {
  const { root, path, text, revision } = await project(t);
  const preview = await editScene2d(root, path, {
    op: "apply",
    expectedRevision: revision,
    dryRun: true,
    changes: [{ node: "root/hero", set: { x: 42 } }],
  });
  assert.equal(preview.dryRun, true);
  assert.notEqual(preview.revision, revision);
  assert.equal(preview.undo.source, text);
  assert.equal(await readFile(join(root, path), "utf8"), text);
});

test("rejects bad paths, invalid docs and symlinks", async (t) => {
  const { root, path, revision } = await project(t);
  await assert.rejects(
    editScene2d(root, "scene.json", { op: "inspect" }),
    /\.scene\.json/,
  );
  await writeFile(join(root, "scenes/bad.scene.json"), JSON.stringify({ version: 2, nodes: [] }) + "\n");
  await assert.rejects(
    editScene2d(root, "scenes/bad.scene.json", { op: "inspect" }),
    /version/,
  );
  const linked = join(root, "scenes/link.scene.json");
  await symlink(join(root, path), linked);
  await assert.rejects(
    editScene2d(root, "scenes/link.scene.json", { op: "inspect" }),
    /Symlinks are unsupported/,
  );
  await assert.rejects(
    editScene2d(root, path, {
      op: "apply",
      expectedRevision: revision,
      changes: [{ node: "root/tree", set: { x: Number.NaN } }],
    }),
    /finite number/,
  );
});
