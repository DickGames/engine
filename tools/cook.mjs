import { NodeIO, Logger } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { reorder, simplify, weld } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
io.setLogger(new Logger(Logger.Verbosity.SILENT));
export const cookVersion = 2;
export function modelInfo(bytes) {
  if (
    bytes.length < 20 ||
    bytes.toString("ascii", 0, 4) !== "glTF" ||
    bytes.readUInt32LE(4) !== 2 ||
    bytes.readUInt32LE(8) !== bytes.length
  )
    throw Error("Invalid GLB");
  const json = JSON.parse(
    bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString(),
  );
  if (
    (json.extensionsRequired || []).some((ext) => ext !== "KHR_materials_unlit")
  )
    throw Error(
      "Unsupported required GLB extension: " +
        json.extensionsRequired.join(", "),
    );
  const warnings = new Set();
  for (const ext of json.extensionsUsed || [])
    if (ext !== "KHR_materials_unlit")
      warnings.add("Renderer uses core fallback for " + ext);
  let geometryBytes = 0;
  let vertices = 0,
    indices = 0,
    primitives = 0;
  for (const mesh of json.meshes || [])
    for (const p of mesh.primitives) {
      if ((p.mode ?? 4) !== 4)
        throw Error("Only triangle primitives are supported");
      if (p.extensions?.KHR_draco_mesh_compression)
        throw Error("Decode Draco meshes before import");
      if (p.targets?.length) throw Error("Morph targets are not supported");
      if (
        p.attributes.JOINTS_1 !== undefined ||
        p.attributes.WEIGHTS_1 !== undefined
      )
        throw Error("Only four skin weights are supported");
      const position = json.accessors?.[p.attributes.POSITION];
      if (
        !position ||
        position.type !== "VEC3" ||
        position.componentType !== 5126
      )
        throw Error("A mesh requires float POSITION/VEC3");
      for (const attr of Object.values(p.attributes)) {
        if (json.accessors?.[attr]?.count !== position.count)
          throw Error("Vertex attribute length mismatch");
      }
      const idx =
        p.indices === undefined ? position : json.accessors?.[p.indices];
      if (!idx || idx.count % 3 !== 0)
        throw Error("Invalid triangle index count");
      geometryBytes +=
        position.count * 72 +
        idx.count * ((idx.max?.[0] ?? position.count - 1) <= 65535 ? 2 : 4);
      vertices += position.count;
      indices += idx.count;
      primitives++;
    }
  if (
    (json.bufferViews || []).some(
      (v) =>
        v.extensions?.EXT_meshopt_compression ||
        v.extensions?.KHR_meshopt_compression,
    )
  )
    throw Error("Decode compressed mesh buffers before import");
  for (const skin of json.skins || [])
    if (skin.joints.length > 64) throw Error("Skin exceeds 64 joints");
  for (const image of json.images || [])
    if (!["image/png", "image/jpeg"].includes(image.mimeType))
      throw Error("Use embedded PNG or JPEG textures");
  for (const mat of json.materials || []) {
    const maps = [
      mat.normalTexture,
      mat.pbrMetallicRoughness?.baseColorTexture,
      mat.pbrMetallicRoughness?.metallicRoughnessTexture,
    ].filter(Boolean);
    if (maps.some((m) => (m.texCoord || 0) !== 0))
      throw Error("Only TEXCOORD_0 is supported for material maps");
    if (mat.emissiveTexture || mat.occlusionTexture)
      warnings.add("Emissive and occlusion maps are unused");
  }
  if ((json.samplers || []).length)
    warnings.add("Renderer uses its built-in texture sampler");
  return {
    fileBytes: bytes.length,
    vertices,
    indices,
    triangles: indices / 3,
    primitives,
    geometryUploadEstimateBytes: geometryBytes,
    skins: (json.skins || []).length,
    clips: (json.animations || []).length,
    clipNames: (json.animations || []).map(clip => clip.name ?? ""),
    textures: (json.textures || []).length,
    warnings: [...warnings],
    hasBlend: (json.materials || []).some((m) => m.alphaMode === "BLEND"),
  };
}
export async function cookGLB(bytes, { lod } = {}) {
  const before = modelInfo(bytes);
  if (lod !== undefined && (!Number.isFinite(lod) || lod <= 0 || lod >= 1))
    throw Error("LOD ratio must be between 0 and 1");
  if (lod !== undefined && (before.skins || before.hasBlend))
    throw Error(
      "LOD is supported for rigid opaque meshes; omit --lod for skinned or blended assets",
    );
  if (!before.primitives)
    return { out: bytes, metrics: { before, after: before } };
  const document = await io.readBinary(bytes);
  document.setLogger(new Logger(Logger.Verbosity.SILENT));
  await document.transform(weld({ overwrite: true }));
  // For blended triangles, order is visually significant.
  if (!before.hasBlend)
    await document.transform(
      reorder({ encoder: MeshoptEncoder, target: "performance" }),
    );
  const out = Buffer.from(await io.writeBinary(document));
  const metrics = { before, after: modelInfo(out) };
  let low;
  if (lod !== undefined) {
    await MeshoptSimplifier.ready;
    await document.transform(
      simplify({
        simplifier: MeshoptSimplifier,
        ratio: lod,
        error: 0.005,
        lockBorder: true,
      }),
      reorder({ encoder: MeshoptEncoder, target: "performance" }),
    );
    low = Buffer.from(await io.writeBinary(document));
    metrics.lod = modelInfo(low);
    metrics.lod.targetRatio = lod;
  }
  return { out, low, metrics };
}
