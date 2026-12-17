import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { importAsset, refreshAssets } from "./assets.mjs";
import { nativeBinary } from "./fixtures/mauri.mjs";

const recipe = await readFile(new URL("../qa/fixtures/frame.forma", import.meta.url), "utf8");
const bin = nativeBinary();

async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), "engine-forma-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("missing optional Forma gives installation guidance", async (t) => {
  const dir = await project(t);
  const previous = process.env.FORMA;
  t.after(() => {
    if (previous === undefined) delete process.env.FORMA;
    else process.env.FORMA = previous;
  });
  process.env.FORMA = join(dir, "missing");
  await writeFile(join(dir, "frame.forma"), recipe);
  const result = spawnSync(
    bin,
    ["call", "asset_import", dir, JSON.stringify({ path: "frame.forma" })],
    { encoding: "utf8", env: process.env },
  );
  assert.notEqual(result.status, 0);
  assert.match(`${result.stderr}\n${result.stdout}`, /Cannot run/i);
});

test("JS refreshAssets rebuilds only when dependency bytes change", async (t) => {
  const dir = await project(t);
  const src = join(dir, "sources");
  await mkdir(src, { recursive: true });
  const doc = {
    asset: { version: "2.0" },
    buffers: [{ uri: "p.bin", byteLength: 3 }],
    bufferViews: [{ buffer: 0, byteLength: 3 }],
    images: [{ uri: "texture.png" }],
  };
  await writeFile(join(src, "model.gltf"), JSON.stringify(doc));
  await writeFile(join(src, "p.bin"), Buffer.from([1, 2, 3]));
  await writeFile(join(src, "texture.png"), Buffer.from([137, 80, 78, 71]));
  const imported = await importAsset(dir, join(src, "model.gltf"));
  assert.deepEqual(await refreshAssets(dir), []);
  await writeFile(join(src, "p.bin"), Buffer.from([9, 2, 3]));
  const [updated] = await refreshAssets(dir);
  assert.notEqual(updated.sha256, imported.sha256);
  const asset = join(dir, imported.asset);
  const receipt = join(dir, ".engine-imports/model.json");
  const before = await readFile(asset);
  const record = await readFile(receipt);
  await writeFile(join(src, "model.gltf"), "{invalid");
  await assert.rejects(refreshAssets(dir));
  assert.deepEqual(await readFile(asset), before);
  assert.deepEqual(await readFile(receipt), record);
});

test("real Forma through MCP, preview, reimport and failure recovery", {
  skip: !process.env.FORMA && "Set FORMA to the installed executable",
}, async (t) => {
  const dir = await project(t);
  const child = spawn(bin, ["mcp", dir], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function call(name, args, { fail = false } = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call",
      params: { name, arguments: args } }) + "\n");
    const reply = JSON.parse((await lines.next()).value);
    assert.equal(reply.id, id);
    if (fail) {
      assert.ok(reply.result.isError, reply.result.content[0].text);
      return reply.result.content[0].text;
    }
    assert.ok(!reply.result.isError, reply.result.content[0].text);
    return reply.result.content;
  }
  const path = "sources/frame.forma";
  await call("write_file", { path, content: recipe });
  assert.equal((await call("read_file", { path }))[0].text, recipe);
  const [text, image] = await call("asset_import", { path, preview: true });
  const first = JSON.parse(text.text);
  assert.equal(first.metrics.after.triangles, 32);
  assert.match(first.generator.version, /forma/i);
  assert.equal(image.mimeType, "image/png");
  assert.equal(Buffer.from(image.data, "base64").subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const receipt = join(dir, ".engine-imports/frame.json");
  assert.equal(JSON.parse(await readFile(receipt)).dependencies.length, 1);
  await call("write_file", {
    path,
    content: recipe.replace("1.2", "1.4") + "\nsecond = box(0.2,0.2,0.2)\n",
  });
  const [updatedText] = await call("asset_import", { path });
  const updated = JSON.parse(updatedText.text);
  assert.notEqual(updated.sha256, first.sha256);
  assert.equal(updated.metrics.after.triangles, 44);
  const asset = join(dir, first.asset);
  const before = await readFile(asset), record = await readFile(receipt);
  await call("write_file", {
    path,
    content: 'x = load("' + asset.replaceAll("\\", "/") + '")',
  });
  await call("asset_import", { path }, { fail: true });
  await call("write_file", { path, content: "broken = box(" });
  await call("asset_import", { path }, { fail: true });
  assert.deepEqual(await readFile(asset), before);
  assert.deepEqual(await readFile(receipt), record);
  child.stdin.end();
});
