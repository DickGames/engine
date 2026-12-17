import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildRust2d, validateHost } from "./rust2d.mjs";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const EMPTY_WASM = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

const BASE_HOST = {
  id: "island-demo",
  title: "island-demo",
  help: "help text",
  width: 320,
  height: 240,
  atlasWidth: 16,
  atlasHeight: 1,
  keys: { Space: 64, Enter: 64, Escape: 65, KeyR: 66, Tab: 67 },
};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "rust2d-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "tools"), { recursive: true });
  await mkdir(join(root, "web/2d"), { recursive: true });
  await mkdir(join(root, "examples/rust2d"), { recursive: true });
  await writeFile(
    join(root, "tools/rust2d-host.mjs"),
    await readFile(join(REPO_ROOT, "tools/rust2d-host.mjs")),
  );
  for (const [name, fn] of [
    ["canvas.mjs", "createCanvas"],
    ["webgl2.mjs", "createWebGL2"],
    ["webgpu.mjs", "createWebGPU"],
  ]) {
    await writeFile(
      join(root, "web/2d", name),
      `export function ${fn}(){return{draw(){},dispose(){}}}\n`,
    );
  }
  await writeFile(join(root, "game.wasm"), EMPTY_WASM);
  return root;
}

test("validateHost accepts current game manifest and rejects invalid fields", async () => {
  const disk = JSON.parse(
    await readFile(join(REPO_ROOT, "examples/rust2d/host.json"), "utf8"),
  );
  const ok = validateHost(disk);
  assert.equal(ok.id, "island-demo");
  assert.equal(ok.width, 320);
  assert.equal(ok.height, 240);
  assert.equal(ok.atlasWidth, 16);
  assert.equal(ok.atlasHeight, 1);
  assert.equal(ok.keys.Space, 64);
  assert.equal(ok.keys.KeyR, 66);

  assert.deepEqual(validateHost(BASE_HOST).keys.Tab, 67);

  for (const bad of [
    null,
    [],
    { ...BASE_HOST, id: "" },
    { ...BASE_HOST, id: "../escape" },
    { ...BASE_HOST, width: 0 },
    { ...BASE_HOST, atlasHeight: 1.5 },
    { ...BASE_HOST, keys: null },
    { ...BASE_HOST, keys: { Space: -1 } },
    { ...BASE_HOST, keys: { "": 1 } },
    { ...BASE_HOST, extra: 1 },
    { ...BASE_HOST, title: 1 },
  ]) {
    assert.throws(() => validateHost(bad));
  }
});

test("buildRust2d embeds host config, reports host input/size, escapes title", async (t) => {
  const root = await fixture(t);
  const host = {
    ...BASE_HOST,
    id: "alt-demo",
    title: `</title><script>alert(1)</script>`,
    help: "<script>x</script>",
    width: 160,
    height: 90,
    atlasWidth: 8,
    atlasHeight: 2,
    keys: { KeyA: 1, Space: 2 },
  };
  await writeFile(join(root, "examples/rust2d/host.json"), JSON.stringify(host) + "\n");
  await writeFile(join(root, "examples/rust2d/alt.json"), JSON.stringify(host) + "\n");

  const report = await buildRust2d(root, {
    wasm: "game.wasm",
    out: "dist/alt",
    backend: "canvas",
    host: "examples/rust2d/alt.json",
  });

  assert.equal(report.host, "examples/rust2d/alt.json");
  assert.ok(report.inputs.includes("examples/rust2d/alt.json"));
  assert.ok(report.inputs.includes("game.wasm"));
  assert.equal(report.sizes.host, Buffer.byteLength(JSON.stringify(host) + "\n"));
  assert.ok(report.sizes.wasm > 0);
  assert.ok(report.sizes.html > 0);

  const html = await readFile(join(root, "dist/alt/index.html"), "utf8");
  assert.match(html, /<canvas id="game" width="160" height="90"><\/canvas>/);
  assert.match(html, /aspect-ratio:160\/90/);
  assert.match(
    html,
    /<title>&lt;\/title&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/,
  );
  assert.doesNotMatch(html, /<title><\/title><script>/);
  assert.match(html, /"?id"?:"alt-demo"/);
  assert.match(html, /"?atlasWidth"?:8/);
  assert.match(html, /"?KeyA"?:1/);
  assert.match(html, /<script>x<\\\/script>/);
  assert.doesNotMatch(html, /<script>x<\/script>/);
});

test("buildRust2d resolves host via projectPath and rejects symlinks", async (t) => {
  const root = await fixture(t);
  await writeFile(
    join(root, "examples/rust2d/host.json"),
    JSON.stringify(BASE_HOST) + "\n",
  );
  await assert.rejects(
    buildRust2d(root, {
      wasm: "game.wasm",
      out: "dist/a",
      backend: "canvas",
      host: "../outside.json",
    }),
    /outside project|Expected a project-relative path/,
  );

  const outside = join(root, "host-fixture.json");
  await writeFile(outside, JSON.stringify(BASE_HOST) + "\n");
  t.after(() => rm(outside, { force: true }));
  await symlink(outside, join(root, "examples/rust2d/link.json"));
  await assert.rejects(
    buildRust2d(root, {
      wasm: "game.wasm",
      out: "dist/b",
      backend: "canvas",
      host: "examples/rust2d/link.json",
    }),
    /Symlinks are unsupported/,
  );
});
