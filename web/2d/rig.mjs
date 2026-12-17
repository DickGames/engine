// Portable 2D skeleton. Zero dependencies.
// Bones: local origins (x,y), angle radians, length along local +X.

function requireBones(bones) {
  if (!Array.isArray(bones) || bones.length === 0)
    throw new TypeError('Expected non-empty bones array')
  const byId = new Map()
  for (const b of bones) {
    if (!b || typeof b !== 'object') throw new TypeError('Expected bone object')
    const {id, parent, x, y, angle, length} = b
    if (typeof id !== 'string' || !id) throw new TypeError('Expected bone id')
    if (byId.has(id)) throw new RangeError('Duplicate bone id')
    if (parent != null && typeof parent !== 'string')
      throw new TypeError('Expected parent id string')
    for (const [n, v] of [
      ['x', x],
      ['y', y],
      ['angle', angle],
      ['length', length],
    ]) {
      if (typeof v !== 'number' || !Number.isFinite(v))
        throw new TypeError('Expected finite ' + n)
    }
    if (length < 0) throw new RangeError('Expected non-negative length')
    byId.set(id, {
      id,
      parent: parent ?? null,
      x,
      y,
      angle,
      length,
    })
  }
  for (const b of byId.values()) {
    if (b.parent == null) continue
    if (!byId.has(b.parent)) throw new RangeError('Missing parent ' + b.parent)
  }
  // Kahn topological order — rejects cycles.
  const indeg = new Map()
  const kids = new Map()
  for (const id of byId.keys()) {
    indeg.set(id, 0)
    kids.set(id, [])
  }
  for (const b of byId.values()) {
    if (b.parent == null) continue
    indeg.set(b.id, indeg.get(b.id) + 1)
    kids.get(b.parent).push(b.id)
  }
  const queue = []
  for (const [id, d] of indeg) if (d === 0) queue.push(id)
  const order = []
  while (queue.length) {
    const id = queue.shift()
    order.push(id)
    for (const c of kids.get(id)) {
      const d = indeg.get(c) - 1
      indeg.set(c, d)
      if (d === 0) queue.push(c)
    }
  }
  if (order.length !== byId.size) throw new RangeError('Cyclic bone hierarchy')
  return {byId, order}
}

function worldOf(bone, parentW) {
  const c = Math.cos(parentW.angle)
  const s = Math.sin(parentW.angle)
  const x = parentW.x + c * bone.x - s * bone.y
  const y = parentW.y + s * bone.x + c * bone.y
  const angle = parentW.angle + bone.angle
  return {
    x,
    y,
    angle,
    endX: x + Math.cos(angle) * bone.length,
    endY: y + Math.sin(angle) * bone.length,
  }
}

const ROOT_W = {x: 0, y: 0, angle: 0}

export function createRig(bones) {
  const {byId, order} = requireBones(bones)
  const world = new Map()

  function recompute() {
    for (const id of order) {
      const b = byId.get(id)
      const pw = b.parent == null ? ROOT_W : world.get(b.parent)
      world.set(id, worldOf(b, pw))
    }
  }
  recompute()

  function requireId(id) {
    if (!byId.has(id)) throw new RangeError('Unknown bone ' + id)
    return byId.get(id)
  }

  function set(id, patch) {
    const b = requireId(id)
    if (!patch || typeof patch !== 'object') throw new TypeError('Expected patch')
    for (const key of ['x', 'y', 'angle', 'length']) {
      if (!(key in patch)) continue
      const v = patch[key]
      if (typeof v !== 'number' || !Number.isFinite(v))
        throw new TypeError('Expected finite ' + key)
      if (key === 'length' && v < 0) throw new RangeError('Expected non-negative length')
      b[key] = v
    }
    recompute()
  }

  function joint(id) {
    requireId(id)
    const w = world.get(id)
    return {x: w.x, y: w.y, angle: w.angle, endX: w.endX, endY: w.endY}
  }

  function attach(id, x, y) {
    requireId(id)
    if (![x, y].every((v) => typeof v === 'number' && Number.isFinite(v)))
      throw new TypeError('Expected finite local point')
    const w = world.get(id)
    const c = Math.cos(w.angle)
    const s = Math.sin(w.angle)
    return {x: w.x + c * x - s * y, y: w.y + s * x + c * y}
  }

  /** Two-link IK: root → child tip toward (x,y). bend ±1 picks elbow side. */
  function solve(rootId, childId, x, y, bend = 1) {
    const root = requireId(rootId)
    const child = requireId(childId)
    if (child.parent !== rootId)
      throw new RangeError('Expected child of root for two-link IK')
    if (![x, y].every((v) => typeof v === 'number' && Number.isFinite(v)))
      throw new TypeError('Expected finite target')
    const sign = bend < 0 ? -1 : 1
    const A = world.get(rootId)
    const L1 = root.length
    const L2 = child.length
    let dx = x - A.x
    let dy = y - A.y
    let d = Math.hypot(dx, dy)
    const minD = Math.abs(L1 - L2)
    const maxD = L1 + L2
    if (d < 1e-12) {
      dx = 1
      dy = 0
      d = 0
    }
    const cd = Math.min(Math.max(d, minD), maxD)
    if (d > 1e-12 && cd !== d) {
      dx = (dx / d) * cd
      dy = (dy / d) * cd
      d = cd
    } else {
      d = cd
    }
    const dir = Math.atan2(dy, dx)
    let cosA = 1
    if (L1 > 1e-12 && d > 1e-12)
      cosA = (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)
    cosA = Math.min(1, Math.max(-1, cosA))
    const a = Math.acos(cosA)
    const rootWorld = dir - sign * a
    const bx = A.x + Math.cos(rootWorld) * L1
    const by = A.y + Math.sin(rootWorld) * L1
    const childWorld = Math.atan2(A.y + dy - by, A.x + dx - bx)
    const parentAngle = root.parent == null ? 0 : world.get(root.parent).angle
    root.angle = rootWorld - parentAngle
    child.x = L1
    child.y = 0
    child.angle = childWorld - rootWorld
    recompute()
  }

  function skin(vertices) {
    if (!Array.isArray(vertices)) throw new TypeError('Expected vertices array')
    const out = new Array(vertices.length)
    for (let i = 0; i < vertices.length; i++) {
      const infl = vertices[i]
      if (!Array.isArray(infl) || infl.length === 0)
        throw new TypeError('Expected influence list')
      let wsum = 0
      for (const inf of infl) {
        if (!inf || typeof inf !== 'object') throw new TypeError('Expected influence')
        requireId(inf.bone)
        const {x, y, weight} = inf
        if (![x, y, weight].every((v) => typeof v === 'number' && Number.isFinite(v)))
          throw new TypeError('Expected finite influence fields')
        wsum += weight
      }
      const inv = wsum > 0 ? 1 / wsum : 0
      let sx = 0
      let sy = 0
      for (const inf of infl) {
        const p = attach(inf.bone, inf.x, inf.y)
        const w = inf.weight * inv
        sx += p.x * w
        sy += p.y * w
      }
      out[i] = {x: sx, y: sy}
    }
    return out
  }

  return {set, joint, attach, solve, skin}
}
