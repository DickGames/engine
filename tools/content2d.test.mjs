import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { indexContent } from "./content2d.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");

function project(extra = {}) {
  return {
    scenes: { port: "scenes/port.scene.json", quay: "scenes/quay.scene.json" },
    assets: {
      hero: "assets/hero.png",
      crate: "assets/crate.png",
      spare: "assets/spare.png",
    },
    ...extra,
  };
}

async function fixture(t, { scenes, assets } = {}) {
  const root = await mkdtemp(join(tmpdir(), "content2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "assets"), { recursive: true });

  const sceneDocs = scenes ?? {
    port: {
      entities: [{ id: "p1", asset: "hero" }],
      prefab_library: {
        box: [{ id: "b1", asset: "crate" }],
      },
    },
    quay: {
      entities: [{ id: "q1", nested: { asset: "hero" } }],
    },
  };
  const assetBodies = assets ?? {
    hero: "hero-bytes",
    crate: "crate-bytes",
    spare: "spare-bytes",
  };

  for (const [id, doc] of Object.entries(sceneDocs)) {
    await writeFile(
      join(root, "scenes", `${id}.scene.json`),
      JSON.stringify(doc) + "\n",
    );
  }
  for (const [id, body] of Object.entries(assetBodies)) {
    await writeFile(join(root, "assets", `${id}.png`), body);
  }
  return root;
}

test("indexes assets, unused, usedBy and prefab refs without writing", async (t) => {
  const root = await fixture(t);
  const report = await indexContent(root, project());
  assert.deepEqual(report.unused, ["spare"]);
  assert.deepEqual(report.assets.hero.usedBy, ["port", "quay"]);
  assert.deepEqual(report.assets.crate.usedBy, ["port"]);
  assert.equal(report.assets.spare.usedBy.length, 0);
  assert.equal(report.assets.hero.sha256, hash("hero-bytes"));
  assert.equal(report.assets.hero.bytes, "hero-bytes".length);
  assert.equal(report.assets.hero.path, "assets/hero.png");
  await assert.rejects(readdir(join(root, ".mauri2d")), /ENOENT/);
});

test("fails with scene context when an asset id is missing", async (t) => {
  const root = await fixture(t, {
    scenes: {
      port: { entities: [{ asset: "ghost" }] },
      quay: { entities: [] },
    },
  });
  await assert.rejects(
    indexContent(root, project()),
    /Missing asset "ghost" referenced from scene "port"/,
  );
});

test("write caches blobs and index; second pass reuses untouched files", async (t) => {
  const root = await fixture(t);
  const first = await indexContent(root, project(), { write: true });
  const index = JSON.parse(
    await readFile(join(root, ".mauri2d/index.json"), "utf8"),
  );
  assert.equal(index.assets.hero.sha256, first.assets.hero.sha256);
  assert.equal(index.scenes.port.sha256, hash(await readFile(join(root, "scenes/port.scene.json"))));
  const heroCache = join(root, ".mauri2d/cache", first.assets.hero.sha256);
  const cached = await readFile(heroCache);
  assert.equal(cached.toString(), "hero-bytes");

  const before = await readdir(join(root, ".mauri2d/cache"));
  const second = await indexContent(root, project(), { write: true });
  assert.deepEqual(second.changed, []);
  assert.deepEqual(second.removed, []);
  assert.deepEqual(second.affected, []);
  assert.deepEqual(await readdir(join(root, ".mauri2d/cache")), before);
});

test("rename keeps id; content and scene edits update changed/affected/removed", async (t) => {
  const root = await fixture(t);
  await indexContent(root, project(), { write: true });

  await mkdir(join(root, "assets/renamed"), { recursive: true });
  await writeFile(join(root, "assets/renamed/hero.png"), "hero-bytes");
  const renamed = project({
    assets: {
      hero: "assets/renamed/hero.png",
      crate: "assets/crate.png",
      spare: "assets/spare.png",
    },
  });
  const same = await indexContent(root, renamed, { write: true });
  assert.ok(!same.changed.includes("hero"));
  assert.equal(same.assets.hero.path, "assets/renamed/hero.png");

  await writeFile(join(root, "assets/renamed/hero.png"), "hero-v2");
  await writeFile(
    join(root, "scenes/port.scene.json"),
    JSON.stringify({ entities: [{ asset: "crate" }] }) + "\n",
  );
  const edited = await indexContent(root, renamed, { write: true });
  assert.deepEqual(edited.changed, ["hero", "port"]);
  assert.deepEqual(edited.affected, ["port", "quay"]);

  const beforeIndex = await readFile(join(root, ".mauri2d/index.json"), "utf8");
  const trimmed = {
    scenes: { quay: "scenes/quay.scene.json" },
    assets: { hero: "assets/renamed/hero.png" },
  };
  const dropped = await indexContent(root, trimmed, { write: false });
  assert.deepEqual(dropped.removed, ["crate", "port", "spare"]);
  assert.deepEqual(dropped.unused, []);
  assert.equal(await readFile(join(root, ".mauri2d/index.json"), "utf8"), beforeIndex);
});

test("rejects asset symlinks via projectPath", async (t) => {
  const root = await fixture(t);
  const outside = await mkdtemp(join(tmpdir(), "content2d-out-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "secret.png"), "secret");
  await symlink(join(outside, "secret.png"), join(root, "assets/leak.png"));
  await assert.rejects(
    indexContent(
      root,
      project({
        assets: {
          hero: "assets/leak.png",
          crate: "assets/crate.png",
          spare: "assets/spare.png",
        },
      }),
    ),
    /Symlinks are unsupported/,
  );
});
