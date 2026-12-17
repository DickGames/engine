/**
 * Local source-kit staging for independent Rust scene games.
 * Same procedure for examples/zone-trip and examples/blank; sentinel leakage
 * checks; check() detects changed/injected files. No platform packaging.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { fileURLToPath } from "node:url";
import {
  MANIFEST,
  checkRuntimeSource,
  listRuntimeSourceFiles,
  runtimeSourceManifest,
  stageRuntimeSource,
} from "./runtime-export.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const EXAMPLES = ["zone-trip", "blank"];

/** Unique bytes that must never appear in a staged source kit. */
const SENTINEL = Buffer.from([
  0x52, 0x55, 0x4e, 0x54, 0x49, 0x4d, 0x45, 0x5f, 0x45, 0x58, 0x50, 0x4f,
  0x52, 0x54, 0x5f, 0x53, 0x45, 0x4e, 0x54, 0x49, 0x4e, 0x45, 0x4c, 0x00,
  0xff, 0xfe, 0x01,
]);

const EXCLUDED_PREFIXES = [
  ".engine-cache/",
  "build/",
  "credentials/",
  "private/",
  "target/",
  "sources/",
  ".engine-imports/",
  "node_modules/",
  "dist/",
  "captures/",
];

async function temp(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function listFiles(root) {
  const out = [];
  async function walk(dir) {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) await walk(abs);
      else if (ent.isFile())
        out.push(relative(root, abs).replaceAll("\\", "/"));
    }
  }
  await walk(root);
  return out.sort();
}

async function assertNoSentinel(root, files) {
  for (const file of files) {
    assert.equal(
      (await readFile(join(root, file))).includes(SENTINEL),
      false,
      "staged file leaked sentinel: " + file,
    );
  }
}

function assertNoExcludedPaths(files) {
  for (const file of files) {
    for (const prefix of EXCLUDED_PREFIXES) {
      assert.equal(
        file === prefix.slice(0, -1) || file.startsWith(prefix),
        false,
        "staged path must not include " + prefix + ": " + file,
      );
    }
    assert.equal(file === "README.md", false, "unrelated README staged");
    assert.equal(file === ".env", false, ".env must not stage");
  }
}

/** Isolated project with referenced asset + planted excluded noise. */
async function noisyProject(t) {
  const root = await temp(t, "runtime-export-proj-");
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, ".engine-cache"), { recursive: true });
  await mkdir(join(root, "credentials"), { recursive: true });
  await mkdir(join(root, "private"), { recursive: true });
  await mkdir(join(root, "target/debug"), { recursive: true });
  await mkdir(join(root, "build"), { recursive: true });
  await mkdir(join(root, "sources"), { recursive: true });
  await mkdir(join(root, ".engine-imports"), { recursive: true });
  await mkdir(join(root, "node_modules/evil"), { recursive: true });
  await mkdir(join(root, "captures"), { recursive: true });

  await writeFile(
    join(root, "Cargo.toml"),
    `[package]
name = "kit-fixture"
version = "0.1.0"
edition = "2021"
publish = false

[dependencies]
engine-core = { path = "../../crates/core", default-features = false }
`,
  );
  await writeFile(join(root, "Cargo.lock"), "# fixture lock\n");
  await writeFile(join(root, "src/lib.rs"), "pub fn ready() -> bool { true }\n");
  await writeFile(
    join(root, "scene.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "prop", asset: "assets/used.glb" }],
    }),
  );
  await writeFile(
    join(root, "scenes/room.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "lamp", asset: "../assets/used.glb" }],
    }),
  );
  await writeFile(
    join(root, "dock.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "pier", scale: [1, 1, 1] }],
    }),
  );
  await writeFile(join(root, "assets/used.glb"), Buffer.from("USED_GLB"));
  await writeFile(join(root, "assets/unused.glb"), SENTINEL);
  await writeFile(join(root, "README.md"), "do not stage");
  await writeFile(join(root, ".env"), SENTINEL);
  await writeFile(join(root, ".engine-cache/cache.bin"), SENTINEL);
  await writeFile(join(root, "credentials/key"), SENTINEL);
  await writeFile(join(root, "private/secret"), SENTINEL);
  await writeFile(join(root, "target/debug/out"), SENTINEL);
  await writeFile(join(root, "build/out"), SENTINEL);
  await writeFile(join(root, "sources/raw.glb"), SENTINEL);
  await writeFile(join(root, ".engine-imports/used.json"), SENTINEL);
  await writeFile(join(root, "node_modules/evil/index.js"), SENTINEL);
  await writeFile(join(root, "captures/run.json"), SENTINEL);
  return root;
}

test("stages zone-trip and blank with the same procedure; check passes", async (t) => {
  const revisions = [];
  for (const name of EXAMPLES) {
    const project = join(repo, "examples", name);
    const dest = await temp(t, "runtime-export-" + name + "-");
    const staged = await stageRuntimeSource(project, dest);
    assert.ok(staged.files.includes("Cargo.toml"));
    assert.ok(staged.files.includes("Cargo.lock"));
    assert.ok(staged.files.some((file) => file.startsWith("src/")));
    assert.equal(staged.files.includes("README.md"), false);
    assert.equal(staged.files.includes(MANIFEST), false);

    const cargo = await readFile(join(dest, "Cargo.toml"), "utf8");
    assert.match(cargo, /path\s*=\s*"\.\.\/\.\.\/crates\/core"/);

    const onDisk = await listFiles(dest);
    assert.ok(onDisk.includes(MANIFEST));
    assertNoExcludedPaths(onDisk.filter((file) => file !== MANIFEST));

    const report = await checkRuntimeSource(dest);
    assert.equal(report.ok, true);
    assert.equal(report.revision, staged.revision);
    assert.deepEqual(report.missing, []);
    assert.deepEqual(report.changed, []);
    assert.deepEqual(report.injected, []);

    const again = await runtimeSourceManifest(project);
    assert.equal(again.revision, staged.revision);
    revisions.push(staged.revision);
  }

  const zone = await listRuntimeSourceFiles(join(repo, "examples/zone-trip"));
  assert.ok(zone.includes("dock.json"));
  assert.ok(zone.includes("cafe.json"));
  assert.ok(zone.includes("src/main.rs"));

  const blank = await listRuntimeSourceFiles(join(repo, "examples/blank"));
  assert.ok(blank.includes("scene.json"));
  assert.ok(blank.includes("src/lib.rs"));
  assert.ok(blank.includes("src/logic.rs"));

  assert.equal(revisions[0] === revisions[1], false);
});

test("excludes cache/build/credentials/private/target and unreferenced assets; no sentinel leak", async (t) => {
  const root = await noisyProject(t);
  const dest = await temp(t, "runtime-export-stage-");
  const staged = await stageRuntimeSource(root, dest);

  assert.deepEqual(
    staged.files,
    [
      "Cargo.lock",
      "Cargo.toml",
      "assets/used.glb",
      "dock.json",
      "scene.json",
      "scenes/room.json",
      "src/lib.rs",
    ],
  );

  const onDisk = await listFiles(dest);
  assertNoExcludedPaths(onDisk.filter((file) => file !== MANIFEST));
  await assertNoSentinel(
    dest,
    onDisk.filter((file) => file !== MANIFEST),
  );
  assert.equal(onDisk.includes("assets/unused.glb"), false);
  assert.equal(onDisk.includes("README.md"), false);

  const cargo = await readFile(join(dest, "Cargo.toml"), "utf8");
  assert.match(cargo, /path\s*=\s*"\.\.\/\.\.\/crates\/core"/);

  assert.equal((await checkRuntimeSource(dest)).ok, true);
});

test("check detects changed and injected files", async (t) => {
  const root = await noisyProject(t);
  const dest = await temp(t, "runtime-export-check-");
  await stageRuntimeSource(root, dest);

  await writeFile(join(dest, "src/lib.rs"), "pub fn ready() -> bool { false }\n");
  let report = await checkRuntimeSource(dest);
  assert.equal(report.ok, false);
  assert.deepEqual(report.changed, ["src/lib.rs"]);
  assert.deepEqual(report.injected, []);

  await writeFile(join(dest, "injected.txt"), "nope");
  report = await checkRuntimeSource(dest);
  assert.equal(report.ok, false);
  assert.ok(report.changed.includes("src/lib.rs"));
  assert.deepEqual(report.injected, ["injected.txt"]);
});

test("rejects missing Cargo.toml, missing assets, symlinks, and non-empty dest", async (t) => {
  const empty = await temp(t, "runtime-export-empty-");
  await assert.rejects(listRuntimeSourceFiles(empty), /Cargo\.toml/);

  const root = await noisyProject(t);
  await writeFile(
    join(root, "scene.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "gone", asset: "assets/missing.glb" }],
    }),
  );
  await assert.rejects(
    stageRuntimeSource(root, await temp(t, "runtime-export-miss-")),
    /Missing referenced asset/,
  );

  const linked = await temp(t, "runtime-export-link-proj-");
  await mkdir(join(linked, "src"), { recursive: true });
  await writeFile(
    join(linked, "Cargo.toml"),
    `[package]\nname="x"\nversion="0.1.0"\nedition="2021"\n`,
  );
  await writeFile(join(linked, "src/real.rs"), "fn main(){}\n");
  await symlink(join(linked, "src/real.rs"), join(linked, "src/link.rs"));
  await assert.rejects(
    listRuntimeSourceFiles(linked),
    /Symlinks are unsupported/,
  );

  const good = await noisyProject(t);
  const dest = await temp(t, "runtime-export-reuse-");
  await stageRuntimeSource(good, dest);
  await assert.rejects(stageRuntimeSource(good, dest), /Destination must be empty/);

  const bare = await temp(t, "runtime-export-bare-");
  await assert.rejects(checkRuntimeSource(bare), new RegExp(MANIFEST));
});

test("manifest revision is deterministic SHA256 over sorted path digests", async (t) => {
  const root = await noisyProject(t);
  const a = await runtimeSourceManifest(root);
  const b = await runtimeSourceManifest(root);
  assert.deepEqual(a, b);
  assert.match(a.revision, /^[a-f0-9]{64}$/);
  assert.equal(a.files.map((f) => f.path).join("\n"), a.files.map((f) => f.path).sort().join("\n"));

  const hash = createHash("sha256");
  for (const { path, sha256 } of a.files) {
    hash.update(JSON.stringify([path, sha256]));
  }
  assert.equal(a.revision, hash.digest("hex"));
});
