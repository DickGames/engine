import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { importAsset, refreshAssets } from "./assets.mjs";

const recipe = await readFile(new URL("../qa/fixtures/frame.forma", import.meta.url), "utf8");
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
  const path = join(dir, "frame.forma");
  await writeFile(path, recipe);
  await assert.rejects(importAsset(dir, path), /optional Forma CLI/);
});

test("real Forma through MCP, preview, refresh and failure recovery", {
  skip: !process.env.FORMA && "Set FORMA to the installed executable",
}, async (t) => {
  const dir = await project(t);
  const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));
  const child = spawn(process.execPath, [cli, "mcp", dir], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function call(name, args) {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call",
      params: { name, arguments: args } }) + "\n");
    const reply = JSON.parse((await lines.next()).value);
    assert.equal(reply.id, id);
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
  assert.deepEqual(await refreshAssets(dir), []);
  await writeFile(join(dir, path), recipe.replace("1.2", "1.4") + "\nsecond = box(0.2,0.2,0.2)\n");
  const [updated] = await refreshAssets(dir);
  assert.notEqual(updated.sha256, first.sha256);
  assert.equal(updated.metrics.after.triangles, 44);
  const asset = join(dir, first.asset);
  const before = await readFile(asset), record = await readFile(receipt);
  await writeFile(join(dir, path), 'x = load("' + asset.replaceAll("\\", "/") + '")');
  await assert.rejects(refreshAssets(dir));
  await writeFile(join(dir, path), "broken = box(");
  await assert.rejects(refreshAssets(dir));
  assert.deepEqual(await readFile(asset), before);
  assert.deepEqual(await readFile(receipt), record);
  child.stdin.end();
});
