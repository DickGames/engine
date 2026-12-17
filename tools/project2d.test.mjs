import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateProject, readProject } from "./project2d.mjs";

function sample(extra = {}) {
  return {
    version: 1,
    id: "harbor",
    title: "Harbor",
    width: 640,
    height: 360,
    entry: "main.mjs",
    renderer: "canvas",
    scenes: { port: "port.scene.json" },
    start: "port",
    assets: { hero: "hero.png" },
    ...extra,
  };
}

async function fixture(t, doc = sample()) {
  const root = await mkdtemp(join(tmpdir(), "project2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "project.2d.json"), JSON.stringify(doc) + "\n");
  await writeFile(join(root, "main.mjs"), "export {};\n");
  await writeFile(join(root, "port.scene.json"), "{}\n");
  await writeFile(join(root, "hero.png"), "png\n");
  return root;
}

test("validateProject accepts the authoring contract", () => {
  const doc = sample({ entry: "src/game.ts", renderer: "webgl2" });
  assert.equal(validateProject(doc), doc);
});

test("validateProject rejects unknown keys and invalid fields", () => {
  assert.throws(() => validateProject(null), /must be an object/);
  assert.throws(() => validateProject(sample({ extra: true })), /unknown key/);
  assert.throws(() => validateProject(sample({ version: 2 })), /version must be 1/);
  assert.throws(() => validateProject(sample({ id: "Harbor" })), /project\.2d\.json id/);
  assert.throws(() => validateProject(sample({ width: 0 })), /width/);
  assert.throws(() => validateProject(sample({ height: 20000 })), /height/);
  assert.throws(() => validateProject(sample({ entry: "main.js" })), /\.mjs or \.ts/);
  assert.throws(() => validateProject(sample({ renderer: "webgl" })), /renderer/);
  assert.throws(
    () => validateProject(sample({ scenes: { badKey: "a.json" } })),
    /scenes key/,
  );
  assert.throws(
    () => validateProject(sample({ assets: { "9bad": "a.png" } })),
    /assets key/,
  );
  assert.throws(
    () => validateProject(sample({ entry: "../evil.mjs" })),
    /must not contain \.\./,
  );
  assert.throws(
    () => validateProject(sample({ start: "missing" })),
    /start must name a scene/,
  );
  assert.throws(
    () =>
      validateProject(
        sample({ entry: "main.mjs", assets: { hero: "main.mjs" } }),
      ),
    /duplicate path/,
  );
});

test("readProject validates bytes and regular files on disk", async (t) => {
  const root = await fixture(t);
  assert.deepEqual(await readProject(root), sample());

  await writeFile(join(root, "alt.ts"), "export {};\n");
  const tsDoc = sample({ entry: "alt.ts", renderer: "webgpu", assets: {} });
  await writeFile(join(root, "project.2d.json"), JSON.stringify(tsDoc) + "\n");
  assert.deepEqual(await readProject(root), tsDoc);

  await writeFile(join(root, "project.2d.json"), JSON.stringify(sample()) + "\n");
  await rm(join(root, "port.scene.json"));
  await assert.rejects(readProject(root), /Missing file: port\.scene\.json/);

  const root2 = await fixture(t);
  await rm(join(root2, "project.2d.json"));
  await assert.rejects(readProject(root2), /Missing project\.2d\.json/);
});

test("readProject rejects symlinks and escapes", async (t) => {
  const root = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), "project2d-out-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "secret.txt"), "secret\n");

  await symlink(join(outside, "secret.txt"), join(root, "leak.png"));
  const linked = sample({ assets: { hero: "leak.png" } });
  await writeFile(join(root, "project.2d.json"), JSON.stringify(linked) + "\n");
  await assert.rejects(readProject(root), /Symlinks are unsupported/);

  await writeFile(
    join(root, "project.2d.json"),
    JSON.stringify(sample({ entry: "../main.mjs" })) + "\n",
  );
  await assert.rejects(readProject(root), /must not contain \.\./);
});