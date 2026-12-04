// Build a small first view of a flat, untextured static scene. Copy referenced
// binary views verbatim so the full scene can replace it without moving seams.
// Reject unsupported dependencies instead of silently breaking their indices.
const check = ok => {
  if (!ok) throw new Error('Expected a flat, untextured GLB 2.0 with one embedded buffer')
}

function read(glb) {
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
  check(Array.isArray(scene?.nodes) && new Set(scene.nodes).size === scene.nodes.length)
  const nodes = scene.nodes.map(i => {
    const n = doc.nodes[i]
    check(n && !n.children?.length && n.camera == null && !n.extensions)
    return n
  })
  return {glb, doc, source, scene, nodes}
}

function write({glb, doc, source, scene}, nodes) {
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
  for (const n of nodes) {
    out.scenes[0].nodes.push(out.nodes.length)
    out.nodes.push({...n, mesh:mesh(n.mesh)})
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

module.exports = function staticPreview(glb, keep) {
  const source = read(glb)
  return write(source, source.nodes.filter(keep))
}

// locate(node) returns null for the permanent launch set, or integer [x,z]
// grid coordinates. Page bounds describe cell footprints for scheduling,
// not conservative render bounds. Keep a cell intact unless it exceeds the
// budget. An individual large node always gets a complete standalone page.
module.exports.partition = function partition(glb, {
  locate, cellSize, origin = [0,0], maxTriangles = 3584, maxCellDistance = 4,
}) {
  if (!Number.isSafeInteger(maxTriangles) || maxTriangles <= 0 ||
      !Number.isFinite(cellSize) || cellSize <= 0 ||
      !Number.isFinite(maxCellDistance) || maxCellDistance < 0 ||
      origin.length !== 2 || !origin.every(Number.isFinite)) throw Error('Invalid page settings')
  const source = read(glb), launch = [], cells = new Map()
  const {doc} = source
  for (const [index,node] of source.nodes.entries()) {
    const cell = locate(node)
    if (cell === null) { launch.push(node); continue }
    if (!Array.isArray(cell) || cell.length !== 2 || !cell.every(Number.isSafeInteger))
      throw Error('Expected integer cell coordinates')
    const triangles = doc.meshes[node.mesh].primitives.reduce((total,p) => {
      const count = doc.accessors[p.indices ?? p.attributes.POSITION].count
      if ((p.mode ?? 4) !== 4 || !Number.isSafeInteger(count) || count <= 0 || count % 3)
        throw Error('Expected complete triangle lists')
      return total + count / 3
    },0)
    const key = cell.join(',')
    if (!cells.has(key)) cells.set(key, {x:cell[0],z:cell[1],items:[]})
    cells.get(key).items.push({index,node,triangles})
  }
  const groups = []
  for (const {x,z,items} of cells.values()) {
    const parts = []
    for (const item of items.sort((a,b)=>b.triangles-a.triangles)) {
      let part = parts.find(g=>g.triangles + item.triangles <= maxTriangles)
      if (!part) {
        part = {x,z,triangles:0,items:[]}
        parts.push(part)
      }
      part.items.push(item)
      part.triangles += item.triangles
    }
    groups.push(...parts)
  }
  const distance = g => Math.hypot((g.x+.5)*cellSize-origin[0], (g.z+.5)*cellSize-origin[1])
  groups.sort((a,b)=>distance(a)-distance(b))
  const pages = []
  while (groups.length) {
    const first = groups.shift()
    const {x,z,items} = first
    let {triangles} = first
    let minX=x, minZ=z, maxX=x, maxZ=z
    // Prefer neighbours of the first cell. Avoid broad pages spanning
    // unrelated areas just to fill the last few triangles.
    while (triangles < maxTriangles) {
      let nearest = -1, best = Infinity
      for (const [i,g] of groups.entries()) {
        if (triangles + g.triangles > maxTriangles) continue
        const d = (g.x-x)**2 + (g.z-z)**2
        if (d <= maxCellDistance**2 && d < best) { nearest=i; best=d }
      }
      if (nearest < 0) break
      const [next] = groups.splice(nearest,1)
      minX=Math.min(minX,next.x); minZ=Math.min(minZ,next.z)
      maxX=Math.max(maxX,next.x); maxZ=Math.max(maxZ,next.z)
      items.push(...next.items)
      triangles += next.triangles
    }
    const bounds = [minX,minZ,maxX+1,maxZ+1].map(v=>v*cellSize)
    // Preserve original order within each file, including repeated names.
    const bytes = write(source,items.sort((a,b)=>a.index-b.index).map(item=>item.node))
    pages.push({bounds,triangles,bytes})
  }
  return {launch:write(source,launch),pages}
}
