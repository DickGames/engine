// Pure camera rigs for Mauri 2D/3D. No imports.
// Usage:
//   follow({position:[0,0],target:[10,0],velocity:[2,0],dt:1/60,damping:8,lookahead:0.25})
//   frameBox({targets:[[0,0],[8,4]],width:16,height:9,padding:1})
//   thirdPerson({pivot:[0,1,0],desired:[0,2,5],hits:[{t:0.4,id:'wall'}],skin:0.1})
//   cut(to); blend(from,to,0.5,'smoothstep')

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  return n === 0 ? 0 : n
}

function finiteNonNeg(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError('Expected non-negative ' + label)
  return v
}

function keyName(id, label) {
  if (typeof id !== 'string' || id === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  return id
}

function copyVec(raw, label, dim) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 3) {
    throw new TypeError(label + ' must be length 2 or 3')
  }
  if (dim !== undefined && raw.length !== dim) {
    throw new RangeError(label + ' dimension mismatch')
  }
  const out = new Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = finite(raw[i], label + '[' + i + ']')
  return out
}

function copyPose(raw, label, dim) {
  plain(raw, label)
  const position = copyVec(raw.position, label + '.position', dim)
  const pose = {position}
  if (raw.zoom !== undefined) pose.zoom = finite(raw.zoom, label + '.zoom')
  return pose
}

function clonePose(pose) {
  const out = {position: pose.position.slice()}
  if (pose.zoom !== undefined) out.zoom = pose.zoom
  return out
}

function easeAmount(t, ease) {
  if (ease === undefined || ease === 'linear') return t
  if (ease === 'smoothstep' || ease === 'easeInOut') return t * t * (3 - 2 * t)
  if (typeof ease === 'function') {
    const e = ease(t)
    if (typeof e !== 'number' || !Number.isFinite(e)) {
      throw new TypeError('ease must return a finite number')
    }
    return e === 0 ? 0 : e
  }
  throw new TypeError('ease must be "linear", "smoothstep", "easeInOut", or a function')
}

function parseTarget(raw, i, dim) {
  if (Array.isArray(raw)) return {position: copyVec(raw, 'targets[' + i + ']', dim), weight: 1}
  plain(raw, 'targets[' + i + ']')
  const position = copyVec(raw.position, 'targets[' + i + '].position', dim)
  let weight = 1
  if (raw.weight !== undefined) {
    weight = finite(raw.weight, 'targets[' + i + '].weight')
    if (!(weight > 0)) throw new RangeError('targets[' + i + '].weight must be > 0')
  }
  return {position, weight}
}

/** Exponential damped follow toward target + velocity * lookahead. damping 0 snaps. */
export function follow(input) {
  const opts = plain(input, 'options')
  const position = copyVec(opts.position, 'position')
  const target = copyVec(opts.target, 'target', position.length)
  const dt = finiteNonNeg(opts.dt, 'dt')
  const damping = finiteNonNeg(opts.damping, 'damping')
  const lookahead = opts.lookahead === undefined ? 0 : finiteNonNeg(opts.lookahead, 'lookahead')
  let velocity = null
  if (opts.velocity !== undefined) {
    velocity = copyVec(opts.velocity, 'velocity', position.length)
  }
  const goal = new Array(position.length)
  for (let i = 0; i < position.length; i++) {
    const v = velocity ? velocity[i] : 0
    goal[i] = target[i] + v * lookahead
  }
  const alpha = damping === 0 ? 1 : 1 - Math.exp(-damping * dt)
  const next = new Array(position.length)
  for (let i = 0; i < position.length; i++) {
    next[i] = finite(position[i] + (goal[i] - position[i]) * alpha, 'result')
  }
  const out = {position: next, goal}
  if (opts.zoom !== undefined) out.zoom = finite(opts.zoom, 'zoom')
  return out
}

/**
 * Orthographic multi-target framing into a width×height view box.
 * Higher weight expands the fit box around that point. Stable AABB.
 */
export function frameBox(input) {
  const opts = plain(input, 'options')
  if (!Array.isArray(opts.targets) || opts.targets.length === 0) {
    throw new TypeError('targets must be a non-empty array')
  }
  const width = finite(opts.width, 'width')
  const height = finite(opts.height, 'height')
  if (!(width > 0 && height > 0)) throw new RangeError('width and height must be > 0')
  const padding = opts.padding === undefined ? 0 : finiteNonNeg(opts.padding, 'padding')

  const first = parseTarget(opts.targets[0], 0)
  const dim = first.position.length
  const points = [first]
  for (let i = 1; i < opts.targets.length; i++) {
    points.push(parseTarget(opts.targets[i], i, dim))
  }

  const min = first.position.slice()
  const max = first.position.slice()
  for (let i = 0; i < points.length; i++) {
    const p = points[i].position
    const w = points[i].weight
    for (let d = 0; d < dim; d++) {
      const lo = p[d] - padding * w
      const hi = p[d] + padding * w
      if (lo < min[d]) min[d] = lo
      if (hi > max[d]) max[d] = hi
    }
  }

  const center = new Array(dim)
  for (let d = 0; d < dim; d++) center[d] = finite((min[d] + max[d]) * 0.5, 'center')

  const spanX = max[0] - min[0]
  const spanY = max[1] - min[1]
  const fitX = spanX > 0 ? width / spanX : Infinity
  const fitY = spanY > 0 ? height / spanY : Infinity
  let zoom = Math.min(fitX, fitY)
  if (!Number.isFinite(zoom) || zoom <= 0) zoom = 1
  zoom = finite(zoom, 'zoom')

  return {
    position: center,
    zoom,
    bounds: {min: min.map((n) => finite(n, 'min')), max: max.map((n) => finite(n, 'max'))},
  }
}

/**
 * Third-person arm: place along pivot→desired, pull in to earliest ray hit.
 * hits[].t in [0,1]; ties break by id then index. skin is world-space pull-in.
 */
export function thirdPerson(input) {
  const opts = plain(input, 'options')
  const pivot = copyVec(opts.pivot, 'pivot')
  const desired = copyVec(opts.desired, 'desired', pivot.length)
  const skin = opts.skin === undefined ? 0 : finiteNonNeg(opts.skin, 'skin')

  const dir = new Array(pivot.length)
  let lenSq = 0
  for (let i = 0; i < pivot.length; i++) {
    dir[i] = desired[i] - pivot[i]
    lenSq += dir[i] * dir[i]
  }
  const len = Math.sqrt(lenSq)
  if (!(len > 0)) {
    return {position: pivot.slice(), t: 0, hit: null}
  }

  let best = null
  if (opts.hits !== undefined) {
    if (!Array.isArray(opts.hits)) throw new TypeError('hits must be an array')
    for (let i = 0; i < opts.hits.length; i++) {
      plain(opts.hits[i], 'hits[' + i + ']')
      const t = finite(opts.hits[i].t, 'hits[' + i + '].t')
      if (t < 0 || t > 1) throw new RangeError('hits[' + i + '].t must be in [0, 1]')
      const id = keyName(opts.hits[i].id, 'hits[' + i + '].id')
      const row = {t, id, index: i}
      if (
        !best ||
        row.t < best.t ||
        (row.t === best.t && (row.id < best.id || (row.id === best.id && row.index < best.index)))
      ) {
        best = row
      }
    }
  }

  let t = 1
  let hit = null
  if (best) {
    const pull = skin / len
    t = best.t - pull
    if (t < 0) t = 0
    if (t > 1) t = 1
    t = finite(t, 't')
    hit = {id: best.id, t: best.t}
  }

  const position = new Array(pivot.length)
  for (let i = 0; i < pivot.length; i++) {
    position[i] = finite(pivot[i] + dir[i] * t, 'position')
  }
  return {position, t, hit}
}

/** Hard cut: return a JSON-safe copy of `to`. */
export function cut(to) {
  return clonePose(copyPose(to, 'to'))
}

/** Eased blend of two poses. t in [0,1]. */
export function blend(from, to, t, ease) {
  const a = copyPose(from, 'from')
  const b = copyPose(to, 'to', a.position.length)
  const u = finite(t, 't')
  if (u < 0 || u > 1) throw new RangeError('t must be in [0, 1]')
  const e = easeAmount(u, ease)
  const position = new Array(a.position.length)
  for (let i = 0; i < a.position.length; i++) {
    position[i] = finite(a.position[i] + (b.position[i] - a.position[i]) * e, 'position')
  }
  const out = {position}
  if (a.zoom !== undefined || b.zoom !== undefined) {
    const za = a.zoom === undefined ? 1 : a.zoom
    const zb = b.zoom === undefined ? 1 : b.zoom
    out.zoom = finite(za + (zb - za) * e, 'zoom')
  }
  return out
}

const camera = {follow, frameBox, thirdPerson, cut, blend}
export default camera
