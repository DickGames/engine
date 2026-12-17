/**
 * Archive/export boundary for authored game contents via tools/project.mjs
 * prepareSceneContent (the explicit scenes/assets staging used by web + native
 * exporters). Mirrors tools/web-library.test.mjs: isolated temps, allowlisted
 * outputs only, sentinel leakage checks, focused error cases.
 *
 * Full buildProject → dist needs cargo/wasm and is not exercised here.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { prepareSceneContent } from "../tools/project.mjs";
import { LIBRARY_MODULES, webLibrary } from "../tools/web-library.mjs";

/** Unique bytes that must never appear in exported game contents. */
const SENTINEL = Buffer.from([
  0x5a, 0x4f, 0x4e, 0x45, 0x5f, 0x45, 0x58, 0x50, 0x4f, 0x52, 0x54, 0x5f,
  0x53, 0x45, 0x4e, 0x54, 0x49, 0x4e, 0x45, 0x4c, 0x00, 0xff, 0xfe, 0x01,
]);

const EXCLUDED_PREFIXES = [
  ".engine-cache/",
  "sources/",
  ".engine-imports/",
  "node_modules/",
];

async function temp(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function listFiles(root) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const ent of entries) {
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) await walk(abs);
      else if (ent.isFile()) out.push(relative(root, abs).replaceAll("\\", "/"));
    }
  }
  await walk(root);
  return out.sort();
}

async function assertNoSentinel(root, files) {
  for (const file of files) {
    const bytes = await readFile(join(root, file));
    assert.equal(
      bytes.includes(SENTINEL),
      false,
      "exported file leaked sentinel: " + file,
    );
  }
}

function assertNoExcludedPaths(files) {
  for (const file of files) {
    for (const prefix of EXCLUDED_PREFIXES) {
      assert.equal(
        file === prefix.slice(0, -1) || file.startsWith(prefix),
        false,
        "exported path must not include " + prefix + ": " + file,
      );
    }
  }
}

/** Minimal isolated author project with planted editor/cache/source noise. */
async function authorProject(t) {
  const root = await temp(t, "zone-export-proj-");
  const stage = await temp(t, "zone-export-stage-");

  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "sources"), { recursive: true });
  await mkdir(join(root, ".engine-cache"), { recursive: true });
  await mkdir(join(root, ".engine-imports"), { recursive: true });
  await mkdir(join(root, "node_modules/evil-pkg"), { recursive: true });

  await writeFile(
    join(root, "scene.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "floor", shape: "box", scale: [2, 0.2, 2] }],
    }),
  );
  await writeFile(
    join(root, "scenes/room.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "wall", shape: "box", scale: [1, 2, 0.2] }],
    }),
  );
  await writeFile(
    join(root, "scenes/fragment.json"),
    JSON.stringify({
      version: 1,
      fragment: true,
      entities: [{ id: "only-editor" }],
    }),
  );
  // Legitimate game asset bytes (must stage).
  await writeFile(join(root, "assets/prop.bin"), Buffer.from("PROP_OK"));

  // Sensitive / editor-only material that must stay out of the export stage.
  await writeFile(
    join(root, ".engine-cache/mauri.lock"),
    SENTINEL,
  );
  await writeFile(
    join(root, ".engine-cache/file-transaction.journal"),
    Buffer.concat([
      Buffer.from('{"version":1,"complete":false,"files":[]}\n'),
      SENTINEL,
    ]),
  );
  await writeFile(join(root, ".engine-cache/other-cache.bin"), SENTINEL);
  await writeFile(join(root, "sources/raw-secret.glb"), SENTINEL);
  await writeFile(
    join(root, ".engine-imports/prop.json"),
    Buffer.concat([
      Buffer.from(
        JSON.stringify({
          id: "prop",
          asset: "assets/prop.bin",
          source: "sources/raw-secret.glb",
          sha256: "deadbeef",
        }) + "\n",
      ),
      SENTINEL,
    ]),
  );
  await writeFile(
    join(root, "node_modules/evil-pkg/index.js"),
    Buffer.concat([
      Buffer.from("import fs from 'node:fs';\nexport default fs;\n"),
      SENTINEL,
    ]),
  );
  await writeFile(
    join(root, "node_modules/evil-pkg/package.json"),
    JSON.stringify({ name: "evil-pkg", type: "module" }),
  );

  return { root, stage };
}

test("prepareSceneContent stages only scenes/assets; excludes cache, sources, receipts, node_modules", async (t) => {
  const { root, stage } = await authorProject(t);

  const entries = await prepareSceneContent(root, stage);
  assert.deepEqual(entries.sort(), ["scene.json", "scenes/room.json"]);

  const staged = await listFiles(stage);
  assert.ok(staged.includes("scene.json"));
  assert.ok(staged.includes("scenes/room.json"));
  assert.ok(staged.includes("assets/prop.bin"));
  assert.equal(
    await readFile(join(stage, "assets/prop.bin"), "utf8"),
    "PROP_OK",
  );
  // Fragments are authoring-only and must not remain in the export stage.
  assert.equal(staged.includes("scenes/fragment.json"), false);

  assertNoExcludedPaths(staged);
  await assertNoSentinel(stage, staged);

  // Project still holds the planted sensitive bytes; only the stage is the boundary.
  assert.ok(
    Buffer.from(
      await readFile(join(root, ".engine-cache/mauri.lock")),
    ).equals(SENTINEL),
  );
  assert.ok(
    (await readFile(join(root, "sources/raw-secret.glb"))).includes(SENTINEL),
  );
  assert.ok(
    (await readFile(join(root, ".engine-imports/prop.json"))).includes(SENTINEL),
  );
  assert.ok(
    (await readFile(join(root, "node_modules/evil-pkg/index.js"))).includes(
      SENTINEL,
    ),
  );
});

test("staged scene JSON never embeds editor receipts, sources paths, or node: imports", async (t) => {
  const { root, stage } = await authorProject(t);
  await prepareSceneContent(root, stage);

  for (const name of ["scene.json", "scenes/room.json"]) {
    const text = await readFile(join(stage, name), "utf8");
    assert.equal(text.includes("ZONE_EXPORT_SENTINEL"), false);
    assert.equal(text.includes(".engine-cache"), false);
    assert.equal(text.includes("file-transaction"), false);
    assert.equal(text.includes(".engine-imports"), false);
    assert.equal(text.includes("node_modules"), false);
    assert.equal(text.includes("node:fs"), false);
    assert.equal(text.includes("sources/raw-secret"), false);
    const doc = JSON.parse(text);
    assert.equal(doc.version, 1);
    assert.ok(Array.isArray(doc.entities));
  }
});

test("prepareSceneContent rejects asset symlinks and malformed scene JSON", async (t) => {
  const { root, stage } = await authorProject(t);

  await symlink(join(root, "assets/prop.bin"), join(root, "assets/link.bin"));
  await assert.rejects(
    prepareSceneContent(root, stage),
    /Asset symlinks are unsupported/,
  );
  // Failed export must not leave a partial allowlisted tree that includes noise.
  assertNoExcludedPaths(await listFiles(stage));

  await rm(join(root, "assets/link.bin"), { force: true });
  await writeFile(join(root, "scenes/broken.json"), "{not-json");
  await assert.rejects(
    prepareSceneContent(root, stage),
    /scenes\/broken\.json:/,
  );
});

test("webLibrary allowlist staging stays free of project cache/source/node_modules noise", async (t) => {
  // Coordinate with tools/web-library.test.mjs: library staging is a separate
  // explicit allowlist and must not pull author-project editor paths.
  const out = await temp(t, "zone-export-lib-");
  assert.ok(LIBRARY_MODULES.every((name) => !name.includes("node:")));
  assert.ok(LIBRARY_MODULES.every((name) => !name.includes("engine-cache")));

  const result = await webLibrary(out, ["frame-pacing"]);
  assert.deepEqual(result.files, ["frame-pacing.mjs"]);
  const staged = await listFiles(out);
  assert.deepEqual(staged, ["frame-pacing.mjs"]);
  assertNoExcludedPaths(staged);
  const body = await readFile(join(out, "frame-pacing.mjs"), "utf8");
  assert.equal(body.includes("node:fs"), false);
  assert.equal(body.includes(".engine-cache"), false);
  assert.equal(body.includes("file-transaction"), false);
});
