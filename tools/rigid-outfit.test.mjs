import test from "node:test";
import assert from "node:assert/strict";
import { Document, NodeIO } from "@gltf-transform/core";
import { packRigid } from "./rigid-outfit.mjs";
import { nativeBinary } from "./fixtures/mauri.mjs";
const io = new NodeIO();
function fixture() {
  const d = new Document(),
    buffer = d.createBuffer();
  const attr = (type, a) =>
    d.createAccessor().setType(type).setArray(a).setBuffer(buffer);
  const mesh = d.createMesh().addPrimitive(
    d
      .createPrimitive()
      .setAttribute(
        "POSITION",
        attr("VEC3", new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])),
      )
      .setAttribute(
        "NORMAL",
        attr("VEC3", new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])),
      )
      .setIndices(attr("SCALAR", new Uint16Array([0, 1, 2])))
      .setMaterial(d.createMaterial("red")),
  );
  const parent = d
    .createNode("root")
    .setScale([2, 2, 2])
    .setTranslation([1, 2, 3]);
  const a = d.createNode("a").setMesh(mesh);
  const b = d
    .createNode("b")
    .setMesh(mesh)
    .setTranslation([1, 0, 0])
    .setRotation([0, 0, Math.SQRT1_2, Math.SQRT1_2]);
  d.createScene().addChild(parent.addChild(a).addChild(b));
  const sampler = d
    .createAnimationSampler()
    .setInput(attr("SCALAR", new Float32Array([0, 1])))
    .setOutput(attr("VEC3", new Float32Array([1, 0, 0, 2, 0, 0])));
  d.createAnimation("move")
    .addSampler(sampler)
    .addChannel(
      d
        .createAnimationChannel()
        .setTargetNode(b)
        .setTargetPath("translation")
        .setSampler(sampler),
    );
  return { d, a, b, mesh };
}
test("shared source geometry gets distinct bind transforms and one draw", async () => {
  const { d } = fixture(),
    { output, stats } = await packRigid(await io.writeBinary(d));
  assert.deepEqual(
    [stats.before, stats.after, stats.clips, stats.joints],
    [2, 1, 1, 2],
  );
  const root = (await io.readBinary(output)).getRoot(),
    skin = root.listSkins()[0];
  assert.deepEqual(
    skin.listJoints().map((n) => n.getName()),
    ["a", "b"],
  );
  assert.equal(
    root.listAnimations()[0].listChannels()[0].getTargetNode(),
    skin.listJoints()[1],
  );
  const p = root.listMeshes()[0].listPrimitives()[0];
  assert.equal(p.getIndices().getCount(), 6);
  const seen = new Set();
  for (let i = 0; i < 6; i++) {
    const joint = p.getAttribute("JOINTS_0").getElement(i, [])[0];
    const v = p.getAttribute("POSITION").getElement(i, []);
    const m = skin.getInverseBindMatrices().getElement(joint, []);
    const local = [0, 1, 2].map((k) =>
      Math.round(m[k] * v[0] + m[k + 4] * v[1] + m[k + 8] * v[2] + m[k + 12]),
    );
    seen.add([joint, ...local].join());
  }
  assert.deepEqual(
    seen,
    new Set(["0,0,0,0", "0,1,0,0", "0,0,1,0", "1,0,0,0", "1,1,0,0", "1,0,1,0"]),
  );
});
test("separate materials stay separate", async () => {
  const { d, b, mesh } = fixture();
  b.setMesh(
    d
      .createMesh()
      .addPrimitive(
        mesh
          .listPrimitives()[0]
          .clone()
          .setMaterial(d.createMaterial().setMetallicFactor(0.2)),
      ),
  );
  assert.equal((await packRigid(await io.writeBinary(d))).stats.after, 2);
});
test("reject unsupported transforms, blending and already packed inputs", async () => {
  const { d, b, mesh } = fixture();
  b.setScale([1, 2, 1]);
  await assert.rejects(
    async () => packRigid(await io.writeBinary(d)),
    /uniform/,
  );
  b.setScale([1, 1, 1]);
  const material = mesh.listPrimitives()[0].getMaterial();
  material.setAlphaMode("BLEND");
  await assert.rejects(
    async () => packRigid(await io.writeBinary(d)),
    /opaque/,
  );
  material.setAlphaMode("OPAQUE");
  await assert.rejects(
    packRigid((await packRigid(await io.writeBinary(d))).output),
    /existing skins/,
  );
});

test("CLI and MCP create new files only and keep project boundaries", async (t) => {
  const { mkdtemp, writeFile, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const dir = await mkdtemp(join(tmpdir(), "pack-rigid-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = nativeBinary();
  const bytes = await io.writeBinary(fixture().d);
  await writeFile(join(dir, "in.glb"), bytes);
  const runCall = (args) =>
    spawnSync(
      bin,
      ["call", "asset_pack_rigid", ".", JSON.stringify(args)],
      { cwd: dir, encoding: "utf8", timeout: 120000 },
    );
  const first = runCall({ path: "in.glb", output: "out.glb" });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).stats.after, 1);
  assert.notEqual(runCall({ path: "in.glb", output: "in.glb" }).status, 0);
  assert.deepEqual(new Uint8Array(await readFile(join(dir, "in.glb"))), bytes);
  const input =
    ["mcp.glb", "../escape.glb"]
      .map((output, id) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id: id + 1,
          method: "tools/call",
          params: {
            name: "asset_pack_rigid",
            arguments: { path: "in.glb", output },
          },
        }),
      )
      .join("\n") + "\n";
  const result = spawnSync(bin, ["mcp", "."], {
    cwd: dir,
    input,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(result.status, 0, result.stderr);
  const messages = result.stdout.trim().split("\n").map(JSON.parse);
  assert.ok(
    messages.find((m) => m.id === 2)?.result?.isError ||
      messages.find((m) => m.id === 2)?.error,
    result.stdout,
  );
  assert.deepEqual(
    await readFile(join(dir, "mcp.glb")),
    await readFile(join(dir, "out.glb")),
  );
});

test("standard asset cooking retains the shadow marker, joints and clips", async () => {
  const { cookGLB } = await import("./cook.mjs");
  const { output } = await packRigid(await io.writeBinary(fixture().d));
  const { out } = await cookGLB(Buffer.from(output));
  const root = (await io.readBinary(out)).getRoot();
  assert.equal(root.listMeshes()[0].getExtras().rigidJointBounds, true);
  assert.equal(root.listSkins()[0].listJoints().length, 2);
  assert.equal(root.listAnimations()[0].getName(), "move");
});
