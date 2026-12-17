import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { NodeIO } from "@gltf-transform/core";
import { packSkinned } from "./skinned-outfit.mjs";
import { splitSurveyor } from "../qa/split-surveyor.mjs";
import { nativeBinary } from "./fixtures/mauri.mjs";

const io = new NodeIO(),
  parts = splitSurveyor(
    await readFile(
      new URL("../examples/switchpost/assets/surveyor.glb", import.meta.url),
    ),
  ).map((bytes) => ({ bytes }));
async function change(edit) {
  const d = await io.readBinary(parts[1].bytes);
  edit(d.getRoot());
  return [parts[0], { bytes: await io.writeBinary(d) }];
}
test("one primitive preserves clips, joints and independent linear colors", async () => {
  const { stats, output } = await packSkinned([
    { ...parts[0], tint: [1, 0, 0] },
    { ...parts[1], tint: [0, 1, 0] },
  ]);
  assert.equal(stats.after, 1);
  const root = (await io.readBinary(output)).getRoot();
  assert.equal(root.listAnimations().length, 6);
  assert.equal(root.listSkins().length, 1);
  const p = root.listMeshes()[0].listPrimitives()[0],
    color = p.getAttribute("COLOR_0");
  const used = new Set(
    Array.from(p.getIndices().getArray(), (i) => {
      const [r, g] = color.getElement(i, []);
      return r > 0 && g === 0 ? "red" : g > 0 && r === 0 ? "green" : "other";
    }),
  );
  assert.deepEqual(used, new Set(["red", "green"]));
});
test("different materials remain separate", async () => {
  const input = await change((r) =>
    r.listMaterials()[0].setRoughnessFactor(0.2),
  );
  assert.equal((await packSkinned(input)).stats.after, 2);
});
test("rejects changed joints, bind poses, clip samples, transparency and invalid tint", async () => {
  for (const edit of [
    (r) => r.listSkins()[0].listJoints()[0].setTranslation([9, 0, 0]),
    (r) => (r.listSkins()[0].getInverseBindMatrices().getArray()[0] += 1),
    (r) =>
      (r.listAnimations()[0].listSamplers()[0].getOutput().getArray()[0] += 1),
  ])
    await assert.rejects(packSkinned(await change(edit)), /Incompatible/);
  await assert.rejects(
    packSkinned(
      await change((r) => r.listMaterials()[0].setAlphaMode("BLEND")),
    ),
    /opaque/,
  );
  await assert.rejects(
    packSkinned([parts[0], { ...parts[1], tint: [2, 0, 1] }]),
    /tint/,
  );
});
test("CLI and project-scoped MCP produce identical files without overwriting", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "skin-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const paths = parts.map((_, i) => ({ path: i + ".glb" }));
  for (const [i, p] of paths.entries())
    await writeFile(join(cwd, p.path), parts[i].bytes);
  const bin = nativeBinary();
  const runCall = (args) =>
    spawnSync(
      bin,
      ["call", "asset_pack_skinned", ".", JSON.stringify(args)],
      { cwd, encoding: "utf8", timeout: 120000 },
    );
  const packArgs = { parts: paths, output: "cli.glb" };
  assert.equal(runCall(packArgs).status, 0);
  assert.notEqual(runCall(packArgs).status, 0);
  const input =
    ["mcp.glb", "../escape.glb"]
      .map((output, i) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id: i + 1,
          method: "tools/call",
          params: {
            name: "asset_pack_skinned",
            arguments: { parts: paths, output },
          },
        }),
      )
      .join("\n") + "\n";
  const result = spawnSync(bin, ["mcp", "."], {
    cwd,
    input,
    encoding: "utf8",
    timeout: 120000,
  });
  const error = result.stdout
    .trim()
    .split("\n")
    .map(JSON.parse)
    .find((m) => m.id === 2);
  assert.ok(error.error || error.result.isError);
  assert.deepEqual(
    await readFile(join(cwd, "cli.glb")),
    await readFile(join(cwd, "mcp.glb")),
  );
});
