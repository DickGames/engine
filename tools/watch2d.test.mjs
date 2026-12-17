import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectPath } from "./files.mjs";
import { watchProject2d } from "./watch2d.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");

const PORT_SCENE = {
  version: 1,
  nodes: [{ id: "hero", components: { sprite: { asset: "hero" } } }],
};

function sample(extra = {}) {
  return {
    version: 1,
    id: "harbor",
    title: "Harbor",
    width: 640,
    height: 360,
    entry: "main.mjs",
    renderer: "canvas",
    scenes: { port: "scenes/port.scene.json" },
    start: "port",
    assets: { hero: "assets/hero.png" },
    ...extra,
  };
}

async function fixture(t, doc = sample()) {
  const root = await mkdtemp(join(tmpdir(), "watch2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "project.2d.json"), JSON.stringify(doc) + "\n");
  await writeFile(join(root, "main.mjs"), "export {};\n");
  await writeFile(
    join(root, "scenes/port.scene.json"),
    JSON.stringify(PORT_SCENE) + "\n",
  );
  await writeFile(join(root, "assets/hero.png"), "hero-bytes");
  return root;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("manual scan indexes project and reports revisions", async (t) => {
  const root = await fixture(t);
  const watcher = await watchProject2d(root);
  t.after(() => watcher.close());

  const snap = await watcher.scan({ force: true });
  assert.equal(snap.project.id, "harbor");
  assert.deepEqual(snap.changed.sort(), ["hero", "port"].sort());
  assert.deepEqual(snap.affected, ["port"]);
  assert.equal(snap.revisions.assets.hero, hash("hero-bytes"));
  assert.equal(
    snap.revisions.scenes.port,
    hash(
      await readFile(await projectPath(root, "scenes/port.scene.json")),
    ),
  );

  const heroPath = await projectPath(root, "assets/hero.png");
  await writeFile(heroPath, "hero-v2");
  const again = await watcher.scan({ force: true });
  assert.deepEqual(again.changed, ["hero"]);
  assert.deepEqual(again.affected, ["port"]);
  assert.equal(again.revisions.assets.hero, hash("hero-v2"));
});

test("broken json preserves last good snapshot", async (t) => {
  const root = await fixture(t);
  const errors = [];
  const watcher = await watchProject2d(root, { onError: (e) => errors.push(e.message) });
  t.after(() => watcher.close());

  const good = await watcher.scan({ force: true });
  const scenePath = await projectPath(root, "scenes/port.scene.json");
  await writeFile(scenePath, "{ not json\n");
  const after = await watcher.scan({ force: true });
  assert.ok(errors.some((m) => /not valid JSON|Scene/.test(m)));
  assert.equal(after.revisions.assets.hero, good.revisions.assets.hero);
  assert.equal(after.revisions.scenes.port, good.revisions.scenes.port);

  await writeFile(scenePath, JSON.stringify(PORT_SCENE) + "\n");
  const recovered = await watcher.scan({ force: true });
  assert.equal(recovered.revisions.scenes.port, hash(JSON.stringify(PORT_SCENE) + "\n"));
});

test("timer coalesces writes and close stops polling", async (t) => {
  const root = await fixture(t);
  const changes = [];
  const errors = [];
  const watcher = await watchProject2d(root, {
    intervalMs: 40,
    onChange: (s) => changes.push(s),
    onError: (e) => errors.push(e),
  });
  t.after(() => watcher.close());
  await watcher.scan({ force: true });
  changes.length = 0;

  const heroPath = await projectPath(root, "assets/hero.png");
  await writeFile(heroPath, "burst-1");
  await writeFile(heroPath, "burst-2");
  await wait(250);

  assert.equal(errors.length, 0);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].changed, ["hero"]);
  assert.equal(changes[0].revisions.assets.hero, hash("burst-2"));

  changes.length = 0;
  watcher.close();
  await writeFile(heroPath, "after-close");
  await wait(150);
  assert.equal(changes.length, 0);
  assert.equal(await watcher.scan({ force: true }), null);
});

test("rejects invalid interval", async () => {
  await assert.rejects(() => watchProject2d("/tmp", { intervalMs: 0 }), /Invalid interval/);
  await assert.rejects(() => watchProject2d("/tmp", { intervalMs: -1 }), /Invalid interval/);
  await assert.rejects(() => watchProject2d("/tmp", { intervalMs: NaN }), /Invalid interval/);
});
