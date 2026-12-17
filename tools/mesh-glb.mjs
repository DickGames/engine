import { Document, NodeIO } from "@gltf-transform/core";

const NORMAL_LENGTH_TOLERANCE = 1e-3;

function finite(n) {
  return typeof n === "number" && Number.isFinite(n);
}

function toFloat32(n, label) {
  if (!finite(n)) throw Error(`Expected finite ${label}`);
  const f = Math.fround(n);
  if (!Number.isFinite(f)) throw Error(`${label} overflows Float32`);
  return f;
}

function writeFloat32Vec(out, offset, v, n, label) {
  if (!Array.isArray(v) || v.length !== n)
    throw Error(`Expected finite ${label} of length ${n}`);
  for (let c = 0; c < n; c++) out[offset + c] = toFloat32(v[c], label);
}

function triangleArea2(positions, i0, i1, i2) {
  const o0 = i0 * 3,
    o1 = i1 * 3,
    o2 = i2 * 3;
  const ax = positions[o0],
    ay = positions[o0 + 1],
    az = positions[o0 + 2];
  const abx = positions[o1] - ax,
    aby = positions[o1 + 1] - ay,
    abz = positions[o1 + 2] - az;
  const acx = positions[o2] - ax,
    acy = positions[o2 + 1] - ay,
    acz = positions[o2 + 2] - az;
  const cx = aby * acz - abz * acy,
    cy = abz * acx - abx * acz,
    cz = abx * acy - aby * acx;
  return cx * cx + cy * cy + cz * cz;
}

function validateUnitFactor(value, label) {
  if (!finite(value)) throw Error(`Expected finite ${label}`);
  if (value < 0 || value > 1) throw Error(`${label} must be within [0, 1]`);
}

function validateMaterial(mat, i) {
  if (!mat || typeof mat !== "object")
    throw Error(`materials[${i}] must be an object`);
  if (typeof mat.name !== "string" || !mat.name)
    throw Error(`materials[${i}] requires a non-empty name`);
  const colorLabel = `materials[${i}].color`;
  if (!Array.isArray(mat.color) || mat.color.length !== 4)
    throw Error(`Expected finite ${colorLabel} of length 4`);
  for (let c = 0; c < 4; c++) {
    const v = mat.color[c];
    if (!finite(v)) throw Error(`Expected finite ${colorLabel} of length 4`);
    if (v < 0 || v > 1) throw Error(`${colorLabel} must be within [0, 1]`);
  }
  if (mat.metallicFactor !== undefined)
    validateUnitFactor(mat.metallicFactor, `materials[${i}].metallicFactor`);
  if (mat.roughnessFactor !== undefined)
    validateUnitFactor(mat.roughnessFactor, `materials[${i}].roughnessFactor`);
}

function validatePrimitive(p, materials, index) {
  if (!p || typeof p !== "object")
    throw Error(`primitives[${index}] must be an object`);
  const { material, positions, normals, uvs, indices } = p;
  if (!Number.isInteger(material) || material < 0 || material >= materials.length)
    throw Error(`primitives[${index}] material index out of range`);
  if (!Array.isArray(positions) || !Array.isArray(normals) || !Array.isArray(uvs))
    throw Error(`primitives[${index}] requires positions, normals and uvs arrays`);
  if (!Array.isArray(indices))
    throw Error(`primitives[${index}] requires an indices array`);
  const count = positions.length;
  if (!count)
    throw Error(`primitives[${index}] has empty geometry`);
  if (normals.length !== count || uvs.length !== count)
    throw Error(`primitives[${index}] attribute counts must match`);
  if (!indices.length || indices.length % 3 !== 0)
    throw Error(`primitives[${index}] indices must be a non-empty multiple of three`);

  const positionsF32 = new Float32Array(count * 3);
  const normalsF32 = new Float32Array(count * 3);
  const uvsF32 = new Float32Array(count * 2);

  let lo0 = Infinity,
    lo1 = Infinity,
    lo2 = Infinity;
  let hi0 = -Infinity,
    hi1 = -Infinity,
    hi2 = -Infinity;
  for (let i = 0; i < count; i++) {
    const o3 = i * 3;
    writeFloat32Vec(
      positionsF32,
      o3,
      positions[i],
      3,
      `primitives[${index}].positions[${i}]`,
    );
    writeFloat32Vec(
      normalsF32,
      o3,
      normals[i],
      3,
      `primitives[${index}].normals[${i}]`,
    );
    writeFloat32Vec(
      uvsF32,
      i * 2,
      uvs[i],
      2,
      `primitives[${index}].uvs[${i}]`,
    );

    const nLen = Math.hypot(
      normalsF32[o3],
      normalsF32[o3 + 1],
      normalsF32[o3 + 2],
    );
    if (!Number.isFinite(nLen) || Math.abs(nLen - 1) > NORMAL_LENGTH_TOLERANCE)
      throw Error(
        `primitives[${index}].normals[${i}] must be a unit-length normal`,
      );

    const px = positionsF32[o3],
      py = positionsF32[o3 + 1],
      pz = positionsF32[o3 + 2];
    if (px < lo0) lo0 = px;
    if (px > hi0) hi0 = px;
    if (py < lo1) lo1 = py;
    if (py > hi1) hi1 = py;
    if (pz < lo2) lo2 = pz;
    if (pz > hi2) hi2 = pz;
  }
  if (
    !finite(lo0) ||
    !finite(lo1) ||
    !finite(lo2) ||
    !finite(hi0) ||
    !finite(hi1) ||
    !finite(hi2) ||
    lo0 > hi0 ||
    lo1 > hi1 ||
    lo2 > hi2
  )
    throw Error(`primitives[${index}] bounds are non-finite or inverted`);

  let maxIndex = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t],
      i1 = indices[t + 1],
      i2 = indices[t + 2];
    if (
      !Number.isInteger(i0) ||
      i0 < 0 ||
      i0 >= count ||
      !Number.isInteger(i1) ||
      i1 < 0 ||
      i1 >= count ||
      !Number.isInteger(i2) ||
      i2 < 0 ||
      i2 >= count
    )
      throw Error(`primitives[${index}] index out of range`);
    if (i0 > maxIndex) maxIndex = i0;
    if (i1 > maxIndex) maxIndex = i1;
    if (i2 > maxIndex) maxIndex = i2;
    if (!(triangleArea2(positionsF32, i0, i1, i2) > 0))
      throw Error(`primitives[${index}] has a degenerate triangle`);
  }
  if (maxIndex >= 0xffffffff)
    throw Error(`primitives[${index}] index out of range`);

  const IndexArray = maxIndex >= 65535 ? Uint32Array : Uint16Array;
  return {
    material,
    positions: positionsF32,
    normals: normalsF32,
    uvs: uvsF32,
    indices: new IndexArray(indices),
  };
}

/**
 * Pack a procedural mesh export into a self-contained GLB.
 * `mesh` matches street_mesh export shape: `{ primitives: [{ material, positions, normals, uvs, indices }] }`.
 * `materials` is author-supplied and indexed by each primitive's `material` field.
 * @returns {Promise<Uint8Array>}
 */
export async function packMeshGlb(mesh, materials) {
  if (!mesh || typeof mesh !== "object" || !Array.isArray(mesh.primitives))
    throw Error("mesh requires a primitives array");
  if (!Array.isArray(materials) || !materials.length)
    throw Error("materials must be a non-empty array");
  if (!mesh.primitives.length) throw Error("mesh has no primitives");

  materials.forEach(validateMaterial);
  const validated = [];
  for (let i = 0; i < mesh.primitives.length; i++)
    validated.push(validatePrimitive(mesh.primitives[i], materials, i));

  const doc = new Document(),
    buffer = doc.createBuffer(),
    glMesh = doc.createMesh();
  const mats = materials.map((m) => {
    const glMat = doc
      .createMaterial(m.name)
      .setMetallicFactor(m.metallicFactor ?? 0)
      .setBaseColorFactor(m.color);
    if (m.roughnessFactor !== undefined)
      glMat.setRoughnessFactor(m.roughnessFactor);
    return glMat;
  });
  const attr = (type, array) =>
    doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);

  for (const p of validated) {
    glMesh.addPrimitive(
      doc
        .createPrimitive()
        .setMaterial(mats[p.material])
        .setIndices(attr("SCALAR", p.indices))
        .setAttribute("POSITION", attr("VEC3", p.positions))
        .setAttribute("NORMAL", attr("VEC3", p.normals))
        .setAttribute("TEXCOORD_0", attr("VEC2", p.uvs)),
    );
  }

  doc.createScene().addChild(doc.createNode().setMesh(glMesh));
  return new NodeIO().writeBinary(doc);
}
