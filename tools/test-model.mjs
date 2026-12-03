// Generated origin fixture. Each square starts with six distinct vertices, including shared corners.
export function gridModel(n = 6, { skin = false, seam = false } = {}) {
  const pos = [],
    uv = [],
    joints = [],
    weights = [];
  function corner(x, z, alternate) {
    pos.push(x / n - 0.5, 0, z / n - 0.5);
    uv.push(x / n + (alternate && seam ? 0.125 : 0), z / n);
    joints.push(alternate && skin ? 1 : 0, 0, 0, 0);
    weights.push(1, 0, 0, 0);
  }
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      const alt = x === 1;
      corner(x, z, alt);
      corner(x, z + 1, alt);
      corner(x + 1, z, alt);
      corner(x + 1, z, alt);
      corner(x, z + 1, alt);
      corner(x + 1, z + 1, alt);
    }
  const buffers = [],
    views = [],
    accessors = [];
  function add(array, componentType, type, count, extra = {}) {
    const data = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    const buffer =
      buffers.push({
        uri: "data:application/octet-stream;base64," + data.toString("base64"),
        byteLength: data.length,
      }) - 1;
    const bufferView = views.push({ buffer, byteLength: data.length }) - 1;
    return (
      accessors.push({ bufferView, componentType, type, count, ...extra }) - 1
    );
  }
  const count = pos.length / 3;
  const attributes = {
    POSITION: add(new Float32Array(pos), 5126, "VEC3", count, {
      min: [-0.5, 0, -0.5],
      max: [0.5, 0, 0.5],
    }),
    TEXCOORD_0: add(new Float32Array(uv), 5126, "VEC2", count),
  };
  const nodes = [{ mesh: 0 }],
    scenes = [{ nodes: [0] }];
  const doc = {
    asset: { version: "2.0" },
    scene: 0,
    scenes,
    nodes,
    meshes: [{ primitives: [{ attributes }] }],
    buffers,
    bufferViews: views,
    accessors,
  };
  if (skin) {
    attributes.JOINTS_0 = add(new Uint8Array(joints), 5121, "VEC4", count);
    attributes.WEIGHTS_0 = add(new Float32Array(weights), 5126, "VEC4", count);
    nodes[0].skin = 0;
    nodes.push({ name: "root", children: [2] }, { name: "bend" });
    scenes[0].nodes.push(1);
    doc.skins = [{ joints: [1, 2], skeleton: 1 }];
    const input = add(new Float32Array([0, 1]), 5126, "SCALAR", 2, {
      min: [0],
      max: [1],
    });
    const output = add(new Float32Array([0, 0, 0, 0, 1, 0]), 5126, "VEC3", 2);
    doc.animations = [
      {
        name: "lift",
        channels: [{ sampler: 0, target: { node: 2, path: "translation" } }],
        samplers: [{ input, output, interpolation: "LINEAR" }],
      },
    ];
  }
  return doc;
}
