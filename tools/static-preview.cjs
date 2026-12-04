// Build a small first view of a flat, untextured static scene. Copy referenced
// binary views verbatim so the full scene can replace it without moving seams.
// Reject unsupported dependencies instead of silently breaking their indices.
module.exports = function staticPreview(glb, keep) {
  const check = ok => {
    if (!ok) throw new Error('Expected a flat, untextured GLB 2.0 with one embedded buffer')
  }
  check(Buffer.isBuffer(glb) && glb.length >= 28 && glb.readUInt32LE(0) === 0x46546c67 &&
    glb.readUInt32LE(4) === 2 && glb.readUInt32LE(8) === glb.length && glb.readUInt32LE(16) === 0x4e4f534a)
  const end = 20 + glb.readUInt32LE(12)
  check(end + 8 <= glb.length && glb.readUInt32LE(end + 4) === 0x004e4942 &&
    end + 8 + glb.readUInt32LE(end) === glb.length)
  const doc = JSON.parse(glb.subarray(20, end))
  const source = glb.subarray(end + 8)
  check(doc.buffers?.length === 1 && !doc.buffers[0].uri && doc.buffers[0].byteLength <= source.length &&
    !doc.textures && !doc.animations && !doc.skins && !doc.extensions &&
    (doc.extensionsUsed || []).every(name => name === 'KHR_materials_unlit'))
  const scene = doc.scenes[doc.scene ?? 0]
  const out = {asset:doc.asset, extensionsUsed:doc.extensionsUsed, extensionsRequired:doc.extensionsRequired,
    scenes:[{...scene, nodes:[]}], scene:0, nodes:[], meshes:[], accessors:[], bufferViews:[], materials:[]}
  const chunks = []
  let size = 0
  function remap(key, copy) {
    const seen = new Map()
    return index => {
      if (!seen.has(index)) {
        check(Number.isInteger(index) && doc[key]?.[index])
        seen.set(index, out[key].push(copy(doc[key][index])) - 1)
      }
      return seen.get(index)
    }
  }
  const view = remap('bufferViews', v => {
    const offset = v.byteOffset ?? 0
    check(v.buffer === 0 && !v.extensions && Number.isInteger(offset) && offset >= 0 &&
      Number.isInteger(v.byteLength) && v.byteLength > 0 && offset + v.byteLength <= doc.buffers[0].byteLength)
    const byteOffset = size
    const padding = (4 - v.byteLength % 4) % 4
    chunks.push(source.subarray(offset, offset + v.byteLength), Buffer.alloc(padding))
    size += v.byteLength + padding
    return {...v, byteOffset}
  })
  const accessor = remap('accessors', a => {
    check(!a.sparse && !a.extensions)
    return {...a, bufferView:view(a.bufferView)}
  })
  const material = remap('materials', m => m)
  const mesh = remap('meshes', m => ({...m, primitives:m.primitives.map(p => {
    check(!p.targets && !p.extensions)
    const attributes = Object.fromEntries(Object.entries(p.attributes).map(([k,i]) => [k,accessor(i)]))
    return {...p, attributes, indices:p.indices == null ? undefined : accessor(p.indices),
      material:p.material == null ? undefined : material(p.material)}
  })}))
  for (const i of scene.nodes) {
    const n = doc.nodes[i]
    check(n && !n.children?.length && n.camera == null && !n.extensions)
    if (keep(n)) {
      out.scenes[0].nodes.push(out.nodes.length)
      out.nodes.push({...n, mesh:mesh(n.mesh)})
    }
  }
  check(out.nodes.length && size)
  if (!out.materials.length) delete out.materials
  out.buffers = [{byteLength:size}]
  const json = Buffer.from(JSON.stringify(out))
  const jsonLength = Math.ceil(json.length / 4) * 4
  const head = Buffer.alloc(28 + jsonLength, 32)
  glb.copy(head, 0, 0, 20)
  head.writeUInt32LE(head.length + size, 8)
  head.writeUInt32LE(jsonLength, 12)
  json.copy(head, 20)
  head.writeUInt32LE(size, 20 + jsonLength)
  head.writeUInt32LE(0x004e4942, 24 + jsonLength)
  return Buffer.concat([head, ...chunks])
}
