import { Logger, NodeIO } from "@gltf-transform/core";
import {
  copyToDocument,
  joinPrimitives,
  prune,
  unpartition,
} from "@gltf-transform/functions";
import { readFile, writeFile } from "node:fs/promises";

// Compare actual channel data, including spline tangents. Accessor indices and
// buffer offsets can differ between garments exported from the same rig.
function rig(root) {
  const nodes = root.listNodes(),
    index = (n) => nodes.indexOf(n);
  const meshes = nodes.filter((n) => n.getMesh());
  if (
    root.listScenes().length !== 1 ||
    meshes.length !== 1 ||
    !meshes[0].getSkin()
  )
    throw Error("Expected one scene and one skinned mesh node per part");
  const node = meshes[0],
    skin = node.getSkin(),
    scene = root.listScenes()[0];
  const active = new Set();
  scene.traverse((n) => active.add(n));
  if (!active.has(node) || skin.listJoints().some((n) => !active.has(n)))
    throw Error("Detached mesh or joint");
  const data = (a) =>
    a && [
      a.getType(),
      a.getComponentType(),
      a.getNormalized(),
      Array.from(a.getArray()),
    ];
  const signature = JSON.stringify({
    roots: scene.listChildren().map(index),
    mesh: index(node),
    nodes: nodes.map((n) => [
      n === node ? "" : n.getName(),
      n.getTranslation(),
      n.getRotation(),
      n.getScale(),
      n.listChildren().map(index),
    ]),
    joints: skin.listJoints().map(index),
    skeleton: index(skin.getSkeleton()),
    bind: data(skin.getInverseBindMatrices()),
    clips: root.listAnimations().map((a) => [
      a.getName(),
      a.listChannels().map((c) => {
        const s = c.getSampler();
        return [
          index(c.getTargetNode()),
          c.getTargetPath(),
          s.getInterpolation(),
          data(s.getInput()),
          data(s.getOutput()),
        ];
      }),
    ]),
  });
  return { signature, node };
}

function colorize(doc, p, tint) {
  if (
    !Array.isArray(tint) ||
    tint.length !== 3 ||
    !tint.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)
  )
    throw Error("Expected linear RGB tint in [0,1]");
  const old = p.getAttribute("COLOR_0"),
    count = p.getAttribute("POSITION").getCount();
  const colors = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const c = old ? old.getElement(i, []) : [1, 1, 1];
    colors.set(
      [c[0] * tint[0], c[1] * tint[1], c[2] * tint[2], c[3] ?? 1],
      4 * i,
    );
  }
  p.setAttribute(
    "COLOR_0",
    doc
      .createAccessor()
      .setType("VEC4")
      .setArray(colors)
      .setBuffer(doc.getRoot().listBuffers()[0]),
  );
}

export async function packSkinned(parts) {
  if (!Array.isArray(parts) || parts.length < 2)
    throw Error("Provide at least two skinned parts");
  const io = new NodeIO(),
    groups = [];
  let doc,
    base,
    before = 0;
  for (const { bytes, tint = [1, 1, 1] } of parts) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (
      view.getUint32(0, true) !== 0x46546c67 ||
      view.getUint32(16, true) !== 0x4e4f534a
    )
      throw Error("Expected GLB");
    const json = JSON.parse(
      new TextDecoder().decode(
        bytes.subarray(20, 20 + view.getUint32(12, true)),
      ),
    );
    if (
      json.extensionsUsed?.length ||
      json.buffers?.length !== 1 ||
      json.buffers[0].uri ||
      json.images?.some((i) => i.uri)
    )
      throw Error("Requires self-contained GLB without extensions");
    const source = await io.readBinary(bytes),
      current = rig(source.getRoot());
    if (!doc) {
      doc = source;
      base = current;
      doc.setLogger(new Logger(Logger.Verbosity.SILENT));
    }
    if (base.signature !== current.signature)
      throw Error("Incompatible hierarchy, skin or animation");
    const primitives = current.node.getMesh().listPrimitives();
    const copies =
      source === doc ? null : copyToDocument(doc, source, primitives);
    for (const original of primitives) {
      const p = copies ? copies.get(original) : original;
      const material = p.getMaterial();
      if (
        p.getMode() !== 4 ||
        p.listTargets().length ||
        !p.getIndices() ||
        !p.getAttribute("JOINTS_0") ||
        !p.getAttribute("WEIGHTS_0") ||
        (material && material.getAlphaMode() !== "OPAQUE")
      )
        throw Error(
          "Requires indexed opaque skinned triangles without morph targets",
        );
      colorize(doc, p, tint);
      const layout = JSON.stringify(
        p
          .listSemantics()
          .sort()
          .map((k) => {
            const a = p.getAttribute(k);
            return [k, a.getType(), a.getComponentType(), a.getNormalized()];
          }),
      );
      let group = groups.find(
        (g) =>
          g.layout === layout &&
          (g.material === material ||
            (material &&
              g.material &&
              material.equals(g.material, new Set(["name"])))),
      );
      if (!group) {
        group = { layout, material, parts: [] };
        groups.push(group);
      }
      group.parts.push(p.setMaterial(group.material));
      before++;
    }
  }
  const mesh = doc.createMesh("Packed outfit");
  for (const g of groups)
    mesh.addPrimitive(
      g.parts.length === 1 ? g.parts[0] : joinPrimitives(g.parts),
    );
  base.node.setMesh(mesh);
  await doc.transform(
    prune({ keepLeaves: true, keepAttributes: true }),
    unpartition(),
  );
  const output = await io.writeBinary(doc);
  return {
    output,
    stats: {
      before,
      after: groups.length,
      clips: doc.getRoot().listAnimations().length,
      bytes: output.length,
    },
  };
}

export async function packFile(parts, output, resolvePath = async (p) => p) {
  if (!output?.endsWith(".glb") || !Array.isArray(parts))
    throw Error("Provide parts and a new .glb output path");
  const inputs = await Promise.all(
    parts.map(async ({ path, tint }) => ({
      bytes: await readFile(await resolvePath(path)),
      tint,
    })),
  );
  const result = await packSkinned(inputs);
  await writeFile(await resolvePath(output), result.output, { flag: "wx" });
  return result.stats;
}
