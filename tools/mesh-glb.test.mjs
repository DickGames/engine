import test from "node:test";
import assert from "node:assert/strict";
import { NodeIO } from "@gltf-transform/core";
import { packMeshGlb } from "./mesh-glb.mjs";

const stone = { name: "stone", color: [0.55, 0.52, 0.48, 1] };
const asphalt = { name: "asphalt", color: [0.12, 0.12, 0.14, 1] };

function quad(material = 0) {
  return {
    material,
    positions: [
      [-0.5, 0.25, -0.5],
      [0.5, 0.25, -0.5],
      [0.5, 0.25, 0.5],
      [-0.5, 0.25, 0.5],
    ],
    normals: [
      [0, 1, 0],
      [0, 1, 0],
      [0, 1, 0],
      [0, 1, 0],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

function mesh(...primitives) {
  return { primitives };
}

test("packMeshGlb writes a round-trippable GLB with materials and attributes", async () => {
  const bytes = await packMeshGlb(mesh(quad(0), quad(1)), [stone, asphalt]);
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.byteLength > 0);

  const root = (await new NodeIO().readBinary(bytes)).getRoot();
  assert.equal(root.listScenes().length, 1);
  assert.equal(root.listMeshes().length, 1);
  const prims = root.listMeshes()[0].listPrimitives();
  assert.equal(prims.length, 2);

  const colors = prims.map((p) => p.getMaterial().getBaseColorFactor());
  assert.deepEqual(colors[0], stone.color);
  assert.deepEqual(colors[1], asphalt.color);
  assert.equal(prims[0].getMaterial().getName(), "stone");
  assert.equal(prims[1].getMaterial().getName(), "asphalt");

  const p = prims[0];
  assert.deepEqual(Array.from(p.getAttribute("POSITION").getArray()), [
    -0.5, 0.25, -0.5, 0.5, 0.25, -0.5, 0.5, 0.25, 0.5, -0.5, 0.25, 0.5,
  ]);
  assert.deepEqual(Array.from(p.getAttribute("NORMAL").getArray()), [
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
  ]);
  assert.deepEqual(Array.from(p.getAttribute("TEXCOORD_0").getArray()), [
    0, 0, 1, 0, 1, 1, 0, 1,
  ]);
  assert.deepEqual(Array.from(p.getIndices().getArray()), [0, 1, 2, 0, 2, 3]);
});

test("packMeshGlb rejects non-finite attributes", async () => {
  const bad = quad();
  bad.positions[1] = [1, NaN, 0];
  await assert.rejects(
    () => packMeshGlb(mesh(bad), [stone]),
    /finite.*positions/,
  );
  const badUv = quad();
  badUv.uvs[0] = [Infinity, 0];
  await assert.rejects(() => packMeshGlb(mesh(badUv), [stone]), /finite.*uvs/);
});

test("packMeshGlb rejects mismatched attribute counts", async () => {
  const bad = quad();
  bad.normals.pop();
  await assert.rejects(
    () => packMeshGlb(mesh(bad), [stone]),
    /attribute counts must match/,
  );
});

test("packMeshGlb rejects empty geometry and bad indices", async () => {
  await assert.rejects(
    () =>
      packMeshGlb(
        mesh({
          material: 0,
          positions: [],
          normals: [],
          uvs: [],
          indices: [],
        }),
        [stone],
      ),
    /empty geometry/,
  );
  const short = quad();
  short.indices = [0, 1];
  await assert.rejects(
    () => packMeshGlb(mesh(short), [stone]),
    /multiple of three/,
  );
  const oob = quad();
  oob.indices = [0, 1, 99];
  await assert.rejects(
    () => packMeshGlb(mesh(oob), [stone]),
    /index out of range/,
  );
});

test("packMeshGlb rejects degenerate triangles", async () => {
  const bad = {
    material: 0,
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
    ],
    normals: [
      [0, 1, 0],
      [0, 1, 0],
      [0, 1, 0],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [0.5, 1],
    ],
    indices: [0, 1, 2],
  };
  await assert.rejects(
    () => packMeshGlb(mesh(bad), [stone]),
    /degenerate triangle/,
  );
});

test("packMeshGlb rejects bad materials and empty mesh", async () => {
  await assert.rejects(() => packMeshGlb(mesh(quad()), []), /non-empty array/);
  await assert.rejects(
    () => packMeshGlb({ primitives: [] }, [stone]),
    /no primitives/,
  );
  await assert.rejects(
    () => packMeshGlb(mesh(quad(1)), [stone]),
    /material index out of range/,
  );
  await assert.rejects(
    () => packMeshGlb(mesh(quad()), [{ name: "", color: [1, 1, 1, 1] }]),
    /non-empty name/,
  );
  await assert.rejects(
    () =>
      packMeshGlb(mesh(quad()), [
        { name: "x", color: [1, 1, NaN, 1] },
      ]),
    /finite.*color/,
  );
});

test("packMeshGlb packs large meshes with >150k indices using Uint32Array", async () => {
  const quads = 33000;
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= quads; i++) {
    const u = i / quads;
    positions.push([i, 0, 0], [i, 0, 1]);
    normals.push([0, 1, 0], [0, 1, 0]);
    uvs.push([u, 0], [u, 1]);
  }
  for (let i = 0; i < quads; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }

  assert.ok(indices.length > 150000);
  const bytes = await packMeshGlb(
    mesh({ material: 0, positions, normals, uvs, indices }),
    [stone],
  );
  const root = (await new NodeIO().readBinary(bytes)).getRoot();
  const prim = root.listMeshes()[0].listPrimitives()[0];
  const packedIndices = prim.getIndices().getArray();
  assert.ok(packedIndices instanceof Uint32Array);
  assert.equal(packedIndices.length, quads * 6);
  assert.equal(prim.getAttribute("POSITION").getCount(), (quads + 1) * 2);
  assert.equal(packedIndices[packedIndices.length - 2], quads * 2 + 1);
});

test("packMeshGlb rejects finite values that overflow Float32", async () => {
  const badPos = quad();
  badPos.positions[0] = [1e39, 0, 0];
  await assert.rejects(
    () => packMeshGlb(mesh(badPos), [stone]),
    /positions.*overflows Float32/,
  );

  const badNorm = quad();
  badNorm.normals[0] = [0, -1e39, 0];
  await assert.rejects(
    () => packMeshGlb(mesh(badNorm), [stone]),
    /normals.*overflows Float32/,
  );

  const badUv = quad();
  badUv.uvs[0] = [0, 1e39];
  await assert.rejects(
    () => packMeshGlb(mesh(badUv), [stone]),
    /uvs.*overflows Float32/,
  );
});

test("packMeshGlb rejects material factors outside [0, 1]", async () => {
  await assert.rejects(
    () => packMeshGlb(mesh(quad()), [{ name: "neg", color: [-0.1, 0, 0, 1] }]),
    /color.*\[0, 1\]/,
  );
  await assert.rejects(
    () => packMeshGlb(mesh(quad()), [{ name: "high", color: [0, 1.2, 0, 1] }]),
    /color.*\[0, 1\]/,
  );
  await assert.rejects(
    () => packMeshGlb(mesh(quad()), [{ name: "alpha", color: [0, 0, 0, 1.5] }]),
    /color.*\[0, 1\]/,
  );
  await assert.rejects(
    () =>
      packMeshGlb(mesh(quad()), [
        { name: "metal", color: [0.5, 0.5, 0.5, 1], metallicFactor: -0.01 },
      ]),
    /metallicFactor.*\[0, 1\]/,
  );
  await assert.rejects(
    () =>
      packMeshGlb(mesh(quad()), [
        { name: "rough", color: [0.5, 0.5, 0.5, 1], roughnessFactor: 1.01 },
      ]),
    /roughnessFactor.*\[0, 1\]/,
  );
  await assert.rejects(
    () =>
      packMeshGlb(mesh(quad()), [
        { name: "nanMetal", color: [0.5, 0.5, 0.5, 1], metallicFactor: NaN },
      ]),
    /finite.*metallicFactor/,
  );

  const bytes = await packMeshGlb(mesh(quad()), [
    {
      name: "pbr",
      color: [0.25, 0.5, 0.75, 1],
      metallicFactor: 0.2,
      roughnessFactor: 0.8,
    },
  ]);
  const root = (await new NodeIO().readBinary(bytes)).getRoot();
  const mat = root.listMeshes()[0].listPrimitives()[0].getMaterial();
  assert.equal(mat.getMetallicFactor(), 0.2);
  assert.equal(mat.getRoughnessFactor(), 0.8);
});

test("packMeshGlb rejects invalid normals", async () => {
  const zeroNorm = quad();
  zeroNorm.normals[0] = [0, 0, 0];
  await assert.rejects(
    () => packMeshGlb(mesh(zeroNorm), [stone]),
    /unit-length normal/,
  );

  const underflowNorm = quad();
  underflowNorm.normals[0] = [1e-50, 0, 0];
  await assert.rejects(
    () => packMeshGlb(mesh(underflowNorm), [stone]),
    /unit-length normal/,
  );

  const scaledNorm = quad();
  scaledNorm.normals[0] = [0, 2, 0];
  await assert.rejects(
    () => packMeshGlb(mesh(scaledNorm), [stone]),
    /unit-length normal/,
  );

  const diagNorm = quad();
  diagNorm.normals[0] = [1, 1, 1];
  await assert.rejects(
    () => packMeshGlb(mesh(diagNorm), [stone]),
    /unit-length normal/,
  );
});

test("packMeshGlb rejects geometry that becomes degenerate in Float32", async () => {
  const collapsed = {
    material: 0,
    positions: [
      [1e7, 0, 0],
      [1e7 + 1e-3, 0, 0],
      [1e7, 1, 0],
    ],
    normals: [
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [0, 1],
    ],
    indices: [0, 1, 2],
  };
  await assert.rejects(
    () => packMeshGlb(mesh(collapsed), [stone]),
    /degenerate triangle/,
  );

  const collinearAfterUnderflow = {
    material: 0,
    positions: [
      [0, 0, 0],
      [1, 0, 0],
      [2, 1e-46, 0],
    ],
    normals: [
      [0, 1, 0],
      [0, 1, 0],
      [0, 1, 0],
    ],
    uvs: [
      [0, 0],
      [1, 0],
      [0.5, 1],
    ],
    indices: [0, 1, 2],
  };
  await assert.rejects(
    () => packMeshGlb(mesh(collinearAfterUnderflow), [stone]),
    /degenerate triangle/,
  );
});
