// Opt-in offline conversion. Keep every transform node and animation channel.
// Each former mesh node becomes a joint with full weight on its own vertices.
import { Logger, NodeIO } from "@gltf-transform/core";
import {
  joinPrimitives,
  transformPrimitive,
  prune,
} from "@gltf-transform/functions";
import { readFile, writeFile } from "node:fs/promises";

function uniform([x, y, z]) {
  if (!(x > 0 && Number.isFinite(x) && x === y && x === z))
    throw Error("Requires positive uniform scales");
}
// Column-major inverse of a similarity transform.
function inverse(m) {
  const s = m[0] ** 2 + m[1] ** 2 + m[2] ** 2;
  if (!(s > 0 && Number.isFinite(s))) throw Error("Invalid bind transform");
  const a = Array(16).fill(0);
  a[15] = 1;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) a[4 * c + r] = m[4 * r + c] / s;
    a[12 + r] = -a[r] * m[12] - a[4 + r] * m[13] - a[8 + r] * m[14];
  }
  return a;
}
export async function packRigid(bytes) {
  const io = new NodeIO();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(16, true) !== 0x4e4f534a
  )
    throw Error("Expected GLB");
  const json = JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true))),
  );
  if (
    json.extensionsUsed?.length ||
    json.buffers?.length !== 1 ||
    json.buffers[0].uri ||
    json.images?.some((i) => i.uri)
  )
    throw Error("Requires a self-contained GLB without extensions");
  const doc = await io.readBinary(bytes),
    root = doc.getRoot();
  doc.setLogger(new Logger(Logger.Verbosity.SILENT));
  const scenes = root.listScenes(),
    nodes = root.listNodes(),
    parts = nodes.filter((n) => n.getMesh());
  if (
    scenes.length !== 1 ||
    root.listSkins().length ||
    !parts.length ||
    parts.length > 64
  )
    throw Error(
      "Expected one scene with 1–64 rigid mesh nodes and no existing skins",
    );
  const scene = scenes[0],
    active = new Set();
  scene.traverse((n) => active.add(n));
  if (nodes.some((n) => !active.has(n)))
    throw Error("Detached nodes are unsupported");
  for (const node of nodes) uniform(node.getScale());
  for (const clip of root.listAnimations())
    for (const channel of clip.listChannels()) {
      const path = channel.getTargetPath();
      if (path === "weights") throw Error("Morph animation is unsupported");
      if (path === "scale") {
        const sampler = channel.getSampler(),
          values = sampler.getOutput();
        if (sampler.getInterpolation() === "CUBICSPLINE")
          throw Error("Cubic scale curves are unsupported");
        for (let i = 0; i < values.getCount(); i++)
          uniform(values.getElement(i, []));
      }
    }
  const buffer = root.listBuffers()[0];
  const attr = (type, data) =>
    doc.createAccessor().setType(type).setArray(data).setBuffer(buffer);
  const skin = doc.createSkin("Rigid parts"),
    bind = [],
    groups = [];
  const mesh = doc
    .createMesh("Packed outfit")
    .setExtras({ rigidJointBounds: true });
  let before = 0;
  for (const [joint, node] of parts.entries()) {
    const matrix = node.getWorldMatrix();
    skin.addJoint(node);
    bind.push(...inverse(matrix));
    for (const original of node.getMesh().listPrimitives()) {
      before++;
      const material = original.getMaterial();
      if (
        original.getMode() !== 4 ||
        original.listTargets().length ||
        material?.getAlphaMode() === "BLEND"
      )
        throw Error(
          "Only opaque or masked triangles without morphs are supported",
        );
      if (
        !original.getAttribute("NORMAL") ||
        original.listSemantics().some((k) => /^(JOINTS|WEIGHTS)_/.test(k))
      )
        throw Error("Expected normals and rigid vertices");
      const p = original.clone();
      for (const key of ["POSITION", "NORMAL", "TANGENT"]) {
        const a = p.getAttribute(key);
        if (a) p.setAttribute(key, a.clone().setArray(a.getArray().slice()));
      }
      transformPrimitive(p, matrix);
      const count = p.getAttribute("POSITION").getCount();
      const joints = new Uint16Array(count * 4),
        weights = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        joints[i * 4] = joint;
        weights[i * 4] = 1;
      }
      p.setAttribute("JOINTS_0", attr("VEC4", joints)).setAttribute(
        "WEIGHTS_0",
        attr("VEC4", weights),
      );
      const layout = JSON.stringify([
        !!p.getIndices(),
        ...p
          .listSemantics()
          .sort()
          .map((k) => {
            const a = p.getAttribute(k);
            return [k, a.getType(), a.getComponentType(), a.getNormalized()];
          }),
      ]);
      let group = groups.find(
        (g) =>
          g.layout === layout &&
          (g.material === material ||
            (g.material &&
              material &&
              g.material.equals(material, new Set(["name"])))),
      );
      if (!group) {
        group = { layout, material, parts: [] };
        groups.push(group);
      }
      p.setMaterial(group.material);
      group.parts.push(p);
    }
    node.setMesh(null);
  }
  for (const g of groups)
    mesh.addPrimitive(
      g.parts.length === 1 ? g.parts[0] : joinPrimitives(g.parts),
    );
  skin.setInverseBindMatrices(attr("MAT4", new Float32Array(bind)));
  const roots = scene.listChildren();
  if (roots.length === 1) skin.setSkeleton(roots[0]);
  else {
    const parent = doc.createNode("Rig root");
    for (const n of roots) {
      scene.removeChild(n);
      parent.addChild(n);
    }
    scene.addChild(parent);
    skin.setSkeleton(parent);
  }
  scene.addChild(doc.createNode("Packed outfit").setMesh(mesh).setSkin(skin));
  await doc.transform(prune({ keepLeaves: true, keepAttributes: true }));
  const output = await io.writeBinary(doc);
  return {
    output,
    stats: {
      before,
      after: groups.length,
      joints: parts.length,
      clips: root.listAnimations().length,
      bytes: output.length,
    },
  };
}
export async function packFile(source, destination) {
  if (!destination?.endsWith(".glb"))
    throw Error("Provide a new .glb output path");
  const { output, stats } = await packRigid(await readFile(source));
  await writeFile(destination, output, { flag: "wx" });
  return stats;
}
