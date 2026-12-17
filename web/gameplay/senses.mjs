// Geometry-aware sight/acoustics for Mauri 2D/3D. AABB obstacles, bucket broadphase,
// light/weather, memory. No imports.
// Usage:
//   const s = createSenses({ cellSize: 8, light: 1, weather: 0, ttl: 60 })
//   s.setObstacle({ id: 'wall', min: [4,-1], max: [5,5], opacity: 1, attenuation: 0.4 })
//   s.setSource({ id: 'thief', position: [10,2], noise: 1, light: 1 })
//   s.listSight({ id: 'g', position: [0,2], range: 20 }); s.listSound({ id: 'g', position: [0,2], hearing: 30 })
//   s.moveObstacle('door', { min: [5,4], max: [6,6] }); s.observe('g', 0); s.recall('g', 5)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const EPS = 1e-9

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be an object')
  }
  return value
}

function requireId(value, label) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(label + ' must be a non-empty string')
  }
  if (UNSAFE.has(value)) throw new Error(label + ' has unsafe id "' + value + '"')
  return value
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError(label + ' must be finite')
  }
  return n === 0 ? 0 : n
}

function nonNeg(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError(label + ' must be >= 0')
  return v === 0 ? 0 : v
}

function unit(n, label) {
  const v = finite(n, label)
  if (v < 0 || v > 1) throw new RangeError(label + ' must be in [0, 1]')
  return v === 0 ? 0 : v
}

function pos(n, label) {
  const v = finite(n, label)
  if (v <= 0) throw new RangeError(label + ' must be > 0')
  return v
}

function clamp01(n) {
  if (n <= 0) return 0
  if (n >= 1) return 1
  return n
}

function copyVec(raw, label, dim) {
  if (!Array.isArray(raw) || (raw.length !== 2 && raw.length !== 3)) {
    throw new TypeError(label + ' must be [x,y] or [x,y,z]')
  }
  if (dim !== undefined && raw.length !== dim) {
    throw new RangeError(label + ' dimension mismatch')
  }
  const out = new Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = finite(raw[i], label + '[' + i + ']')
  return out
}

function copyPos(pos) {
  const out = new Array(pos.length)
  for (let i = 0; i < pos.length; i++) out[i] = pos[i] === 0 ? 0 : pos[i]
  return out
}

function coord(pos, i) {
  return i < pos.length ? pos[i] : 0
}

function distance(a, b) {
  const n = Math.max(a.length, b.length)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const d = coord(a, i) - coord(b, i)
    sum += d * d
  }
  return Math.sqrt(sum)
}

function normalize(vec) {
  let len = 0
  for (let i = 0; i < vec.length; i++) len += vec[i] * vec[i]
  len = Math.sqrt(len)
  if (len <= EPS) return null
  return vec.map((v) => v / len)
}

function fade(dist, maxDist) {
  if (maxDist <= 0) return dist === 0 ? 1 : 0
  if (dist >= maxDist) return 0
  const t = 1 - dist / maxDist
  return t === 0 ? 0 : t
}

function parseBounds(raw, label) {
  plain(raw, label)
  const min = copyVec(raw.min, label + '.min')
  const max = copyVec(raw.max, label + '.max', min.length)
  for (let i = 0; i < min.length; i++) {
    if (max[i] < min[i]) throw new RangeError(label + '.max must be >= min')
  }
  return { min, max }
}

function parseObstacle(raw, label) {
  plain(raw, label)
  const bounds = parseBounds(raw, label)
  const opacity = raw.opacity === undefined ? 1 : unit(raw.opacity, label + '.opacity')
  const attenuation =
    raw.attenuation === undefined ? 0.5 : unit(raw.attenuation, label + '.attenuation')
  return {
    id: requireId(raw.id, label + '.id'),
    min: bounds.min,
    max: bounds.max,
    opacity,
    attenuation,
  }
}

function parseSource(raw, label) {
  plain(raw, label)
  const position = copyVec(raw.position, label + '.position')
  let noise = 0
  if (raw.noise !== undefined) noise = nonNeg(raw.noise, label + '.noise')
  let light = 1
  if (raw.light !== undefined) light = nonNeg(raw.light, label + '.light')
  return {
    id: requireId(raw.id, label + '.id'),
    position,
    noise: noise === 0 ? 0 : noise,
    light: light === 0 ? 0 : light,
  }
}

function parseObserver(raw, label) {
  plain(raw, label)
  const id = requireId(raw.id, label + '.id')
  const position = copyVec(raw.position, label + '.position')
  let direction
  if (raw.direction !== undefined) {
    direction = copyVec(raw.direction, label + '.direction', position.length)
  }
  let range = 100
  if (raw.range !== undefined) range = nonNeg(raw.range, label + '.range')
  let hearing = range
  if (raw.hearing !== undefined) hearing = nonNeg(raw.hearing, label + '.hearing')
  let fov = Math.PI * 2
  if (raw.fov !== undefined) fov = nonNeg(raw.fov, label + '.fov')
  return { id, position, direction, range, hearing, fov }
}

function obstacleView(o) {
  return {
    id: o.id,
    min: copyPos(o.min),
    max: copyPos(o.max),
    opacity: o.opacity === 0 ? 0 : o.opacity,
    attenuation: o.attenuation === 0 ? 0 : o.attenuation,
  }
}

function sourceView(s) {
  return {
    id: s.id,
    position: copyPos(s.position),
    noise: s.noise === 0 ? 0 : s.noise,
    light: s.light === 0 ? 0 : s.light,
  }
}

function hitView(h) {
  return {
    id: h.id,
    kind: h.kind,
    position: copyPos(h.position),
    confidence: h.confidence === 0 ? 0 : h.confidence,
    distance: h.distance === 0 ? 0 : h.distance,
    remembered: h.remembered,
    source: h.source,
  }
}

function compareHits(a, b) {
  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  if (a.kind < b.kind) return -1
  if (a.kind > b.kind) return 1
  return 0
}

function compareObs(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function cellKey(ix, iy, iz) {
  return ix + ',' + iy + (iz === undefined ? '' : ',' + iz)
}

function floorDiv(n, size) {
  return Math.floor(n / size)
}

/** Slab ray vs AABB. Returns [tEnter, tExit] in [0,1] segment or null. */
function rayAabb(origin, dest, min, max) {
  const dim = Math.max(origin.length, dest.length, min.length)
  let tEnter = 0
  let tExit = 1
  for (let i = 0; i < dim; i++) {
    const o = coord(origin, i)
    const d = coord(dest, i) - o
    const b0 = coord(min, i)
    const b1 = coord(max, i)
    if (Math.abs(d) <= EPS) {
      if (o < b0 - EPS || o > b1 + EPS) return null
      continue
    }
    const inv = 1 / d
    let t0 = (b0 - o) * inv
    let t1 = (b1 - o) * inv
    if (t0 > t1) {
      const tmp = t0
      t0 = t1
      t1 = tmp
    }
    if (t0 > tEnter) tEnter = t0
    if (t1 < tExit) tExit = t1
    if (tEnter > tExit + EPS) return null
  }
  if (tExit < -EPS || tEnter > 1 + EPS) return null
  if (tEnter < 0) tEnter = 0
  if (tExit > 1) tExit = 1
  if (tEnter > tExit + EPS) return null
  return [tEnter, tExit]
}

function inFov(observer, targetPos) {
  const fov = observer.fov
  if (!observer.direction || fov <= 0) return fov > 0
  const n = Math.max(observer.position.length, targetPos.length)
  const dir = []
  const forward = []
  for (let i = 0; i < n; i++) {
    dir.push(coord(targetPos, i) - coord(observer.position, i))
    forward.push(coord(observer.direction, i))
  }
  const u = normalize(dir)
  const f = normalize(forward)
  if (!u || !f) return false
  let dot = 0
  for (let i = 0; i < n; i++) dot += u[i] * f[i]
  if (dot > 1) dot = 1
  if (dot < -1) dot = -1
  return Math.acos(dot) <= fov / 2
}

function rebuildBuckets(obstacles, cellSize) {
  const buckets = new Map()
  for (const o of obstacles.values()) {
    const dim = o.min.length
    const i0 = floorDiv(o.min[0], cellSize)
    const i1 = floorDiv(o.max[0], cellSize)
    const j0 = floorDiv(o.min[1], cellSize)
    const j1 = floorDiv(o.max[1], cellSize)
    let k0 = 0
    let k1 = 0
    if (dim === 3) {
      k0 = floorDiv(o.min[2], cellSize)
      k1 = floorDiv(o.max[2], cellSize)
    }
    for (let ix = i0; ix <= i1; ix++) {
      for (let iy = j0; iy <= j1; iy++) {
        if (dim === 3) {
          for (let iz = k0; iz <= k1; iz++) {
            const key = cellKey(ix, iy, iz)
            let list = buckets.get(key)
            if (!list) {
              list = []
              buckets.set(key, list)
            }
            list.push(o)
          }
        } else {
          const key = cellKey(ix, iy)
          let list = buckets.get(key)
          if (!list) {
            list = []
            buckets.set(key, list)
          }
          list.push(o)
        }
      }
    }
  }
  return buckets
}

function candidatesAlong(origin, dest, buckets, cellSize, dim) {
  const seen = new Set()
  const out = []
  const ox = coord(origin, 0)
  const oy = coord(origin, 1)
  const oz = dim === 3 ? coord(origin, 2) : 0
  const dx = coord(dest, 0) - ox
  const dy = coord(dest, 1) - oy
  const dz = dim === 3 ? coord(dest, 2) - oz : 0
  const steps = Math.max(
    1,
    Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / cellSize) + 2,
  )
  for (let s = 0; s <= steps; s++) {
    const t = s / steps
    const x = ox + dx * t
    const y = oy + dy * t
    const z = oz + dz * t
    const ix = floorDiv(x, cellSize)
    const iy = floorDiv(y, cellSize)
    const key = dim === 3 ? cellKey(ix, iy, floorDiv(z, cellSize)) : cellKey(ix, iy)
    const list = buckets.get(key)
    if (!list) continue
    for (const o of list) {
      if (seen.has(o.id)) continue
      seen.add(o.id)
      out.push(o)
    }
  }
  return out
}

function traverseSegment(origin, dest, buckets, cellSize, mode) {
  const dim = Math.max(origin.length, dest.length)
  const cands = candidatesAlong(origin, dest, buckets, cellSize, dim)
  const hits = []
  for (const o of cands) {
    const seg = rayAabb(origin, dest, o.min, o.max)
    if (!seg) continue
    // Ignore grazing start inside / endpoint-only when tEnter≈1 (at target).
    if (seg[0] >= 1 - EPS) continue
    hits.push({ t: seg[0], obstacle: o })
  }
  hits.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.obstacle.id < b.obstacle.id ? -1 : 1))
  let remain = 1
  for (const h of hits) {
    if (mode === 'sight') {
      remain *= 1 - h.obstacle.opacity
    } else {
      remain *= 1 - h.obstacle.attenuation
    }
    if (remain <= EPS) {
      remain = 0
      break
    }
  }
  return remain === 0 ? 0 : remain
}

function memoryKey(observerId, sourceId, kind) {
  return observerId + '\0' + sourceId + '\0' + kind
}

function decayed(peak, observedAt, tick, ttl) {
  if (ttl <= 0) return -1
  const age = tick - observedAt
  if (age >= ttl) return -1
  if (age <= 0) return peak
  const c = peak * (1 - age / ttl)
  return c <= 0 ? 0 : c > 1 ? 1 : c
}

function parseMemoryEntry(raw, label) {
  plain(raw, label)
  const kind = raw.kind
  if (kind !== 'sight' && kind !== 'sound') {
    throw new TypeError(label + '.kind must be "sight" or "sound"')
  }
  return {
    observerId: requireId(raw.observerId, label + '.observerId'),
    id: requireId(raw.id, label + '.id'),
    kind,
    position: copyVec(raw.position, label + '.position'),
    peak: unit(raw.peak, label + '.peak'),
    distance: nonNeg(raw.distance, label + '.distance'),
    observedAt: finite(raw.observedAt, label + '.observedAt'),
    source: requireId(raw.source, label + '.source'),
  }
}

export function createSenses(optionsInput) {
  const options = optionsInput == null ? {} : plain(optionsInput, 'options')
  let cellSize = options.cellSize === undefined ? 8 : pos(options.cellSize, 'cellSize')
  let light = options.light === undefined ? 1 : unit(options.light, 'light')
  let weather = options.weather === undefined ? 0 : unit(options.weather, 'weather')
  let ttl = options.ttl === undefined ? 60 : nonNeg(options.ttl, 'ttl')

  /** @type {Map<string, ReturnType<typeof parseObstacle>>} */
  const obstacles = new Map()
  /** @type {Map<string, ReturnType<typeof parseSource>>} */
  const sources = new Map()
  /** @type {Map<string, ReturnType<typeof parseMemoryEntry>>} */
  const memory = new Map()
  let buckets = new Map()

  function reindex() {
    buckets = rebuildBuckets(obstacles, cellSize)
  }

  function liveHits(observerInput, kind) {
    const observer = parseObserver(observerInput, 'observer')
    const maxDist = kind === 'sight' ? observer.range : observer.hearing
    const weatherFactor = kind === 'sight' ? 1 - weather : 1
    const ambient = kind === 'sight' ? light : 1
    const rows = []
    const list = [...sources.values()].sort(compareObs)
    for (const src of list) {
      if (src.id === observer.id) continue
      const pos = copyPos(src.position)
      const dist = distance(observer.position, pos)
      if (maxDist <= 0 || dist > maxDist) continue

      if (kind === 'sight') {
        if (!inFov(observer, pos)) continue
        const remain = traverseSegment(observer.position, pos, buckets, cellSize, 'sight')
        if (remain <= EPS) continue
        const targetLight = Math.min(1, src.light)
        let conf = fade(dist, maxDist) * ambient * weatherFactor * targetLight * remain
        conf = clamp01(conf)
        if (conf <= 0) continue
        rows.push({
          id: src.id,
          kind: 'sight',
          position: pos,
          confidence: conf === 0 ? 0 : conf,
          distance: dist === 0 ? 0 : dist,
          remembered: false,
          source: src.id,
        })
      } else {
        if (src.noise <= 0) continue
        const remain = traverseSegment(observer.position, pos, buckets, cellSize, 'sound')
        if (remain <= EPS) continue
        let conf = fade(dist, maxDist) * Math.min(1, src.noise) * remain
        conf = clamp01(conf)
        if (conf <= 0) continue
        rows.push({
          id: src.id,
          kind: 'sound',
          position: pos,
          confidence: conf === 0 ? 0 : conf,
          distance: dist === 0 ? 0 : dist,
          remembered: false,
          source: src.id,
        })
      }
    }
    rows.sort(compareHits)
    return rows
  }

  function storeMemory(observerId, tick, hits) {
    const oid = requireId(observerId, 'observerId')
    const t = finite(tick, 'tick')
    if (!Array.isArray(hits)) throw new TypeError('hits must be an array')
    for (let i = 0; i < hits.length; i++) {
      const h = plain(hits[i], 'hits[' + i + ']')
      const id = requireId(h.id, 'hits[' + i + '].id')
      if (h.kind !== 'sight' && h.kind !== 'sound') {
        throw new TypeError('hits[' + i + '].kind must be "sight" or "sound"')
      }
      const position = copyVec(h.position, 'hits[' + i + '].position')
      const confidence = unit(h.confidence, 'hits[' + i + '].confidence')
      const dist = nonNeg(h.distance === undefined ? 0 : h.distance, 'hits[' + i + '].distance')
      const source =
        h.source === undefined ? id : requireId(h.source, 'hits[' + i + '].source')
      const key = memoryKey(oid, id, h.kind)
      const prev = memory.get(key)
      if (!prev || t >= prev.observedAt) {
        memory.set(key, {
          observerId: oid,
          id,
          kind: h.kind,
          position: copyPos(position),
          peak: confidence,
          distance: dist === 0 ? 0 : dist,
          observedAt: t === 0 ? 0 : t,
          source,
        })
      }
    }
  }

  return {
    setObstacle(raw) {
      const o = parseObstacle(raw, 'obstacle')
      obstacles.set(o.id, o)
      reindex()
      return obstacleView(o)
    },

    moveObstacle(idInput, boundsInput) {
      const id = requireId(idInput, 'id')
      const prev = obstacles.get(id)
      if (!prev) throw new RangeError('unknown obstacle "' + id + '"')
      const bounds = parseBounds(boundsInput, 'bounds')
      if (bounds.min.length !== prev.min.length) {
        throw new RangeError('bounds dimension mismatch')
      }
      const next = {
        id,
        min: bounds.min,
        max: bounds.max,
        opacity: prev.opacity,
        attenuation: prev.attenuation,
      }
      obstacles.set(id, next)
      reindex()
      return obstacleView(next)
    },

    removeObstacle(idInput) {
      const id = requireId(idInput, 'id')
      if (!obstacles.delete(id)) throw new RangeError('unknown obstacle "' + id + '"')
      reindex()
    },

    getObstacle(idInput) {
      const id = requireId(idInput, 'id')
      const o = obstacles.get(id)
      if (!o) throw new RangeError('unknown obstacle "' + id + '"')
      return obstacleView(o)
    },

    listObstacles() {
      return [...obstacles.values()].sort(compareObs).map(obstacleView)
    },

    setSource(raw) {
      const s = parseSource(raw, 'source')
      sources.set(s.id, s)
      return sourceView(s)
    },

    removeSource(idInput) {
      const id = requireId(idInput, 'id')
      if (!sources.delete(id)) throw new RangeError('unknown source "' + id + '"')
    },

    getSource(idInput) {
      const id = requireId(idInput, 'id')
      const s = sources.get(id)
      if (!s) throw new RangeError('unknown source "' + id + '"')
      return sourceView(s)
    },

    listSources() {
      return [...sources.values()].sort(compareObs).map(sourceView)
    },

    setLight(n) {
      light = unit(n, 'light')
      return light === 0 ? 0 : light
    },

    setWeather(n) {
      weather = unit(n, 'weather')
      return weather === 0 ? 0 : weather
    },

    light() {
      return light === 0 ? 0 : light
    },

    weather() {
      return weather === 0 ? 0 : weather
    },

    listSight(observerInput) {
      return liveHits(observerInput, 'sight').map(hitView)
    },

    listSound(observerInput) {
      return liveHits(observerInput, 'sound').map(hitView)
    },

    observe(observerInput, tick) {
      const observer = parseObserver(observerInput, 'observer')
      const sight = liveHits(observer, 'sight')
      const sound = liveHits(observer, 'sound')
      storeMemory(observer.id, tick, sight.concat(sound))
      return {
        sight: sight.map(hitView),
        sound: sound.map(hitView),
      }
    },

    remember(observerId, tick, hits) {
      storeMemory(observerId, tick, hits)
    },

    recall(observerIdInput, tickInput) {
      const oid = requireId(observerIdInput, 'observerId')
      const tick = finite(tickInput, 'tick')
      const rows = []
      for (const [key, row] of memory) {
        if (row.observerId !== oid) continue
        const conf = decayed(row.peak, row.observedAt, tick, ttl)
        if (conf < 0) {
          memory.delete(key)
          continue
        }
        rows.push({
          id: row.id,
          kind: row.kind,
          position: copyPos(row.position),
          confidence: conf === 0 ? 0 : conf,
          distance: row.distance === 0 ? 0 : row.distance,
          remembered: true,
          source: row.source,
        })
      }
      rows.sort(compareHits)
      return rows.map(hitView)
    },

    snapshot() {
      const obstacleList = [...obstacles.values()].sort(compareObs).map(obstacleView)
      const sourceList = [...sources.values()].sort(compareObs).map(sourceView)
      const entries = []
      for (const row of memory.values()) {
        entries.push({
          observerId: row.observerId,
          id: row.id,
          kind: row.kind,
          position: copyPos(row.position),
          peak: row.peak === 0 ? 0 : row.peak,
          distance: row.distance === 0 ? 0 : row.distance,
          observedAt: row.observedAt === 0 ? 0 : row.observedAt,
          source: row.source,
        })
      }
      entries.sort((a, b) => {
        if (a.observerId < b.observerId) return -1
        if (a.observerId > b.observerId) return 1
        return compareHits(a, b) || a.observedAt - b.observedAt
      })
      return {
        version: 1,
        cellSize: cellSize === 0 ? 0 : cellSize,
        light: light === 0 ? 0 : light,
        weather: weather === 0 ? 0 : weather,
        ttl: ttl === 0 ? 0 : ttl,
        obstacles: obstacleList,
        sources: sourceList,
        memory: entries,
      }
    },

    restore(snapshotInput) {
      const snap = plain(snapshotInput, 'snapshot')
      if (snap.version !== 1) throw new RangeError('snapshot.version must be 1')
      const nextCell = pos(snap.cellSize, 'snapshot.cellSize')
      const nextLight = unit(snap.light, 'snapshot.light')
      const nextWeather = unit(snap.weather, 'snapshot.weather')
      const nextTtl = nonNeg(snap.ttl, 'snapshot.ttl')
      if (!Array.isArray(snap.obstacles)) throw new TypeError('snapshot.obstacles must be an array')
      if (!Array.isArray(snap.sources)) throw new TypeError('snapshot.sources must be an array')
      if (!Array.isArray(snap.memory)) throw new TypeError('snapshot.memory must be an array')

      const nextObs = new Map()
      for (let i = 0; i < snap.obstacles.length; i++) {
        const o = parseObstacle(snap.obstacles[i], 'snapshot.obstacles[' + i + ']')
        if (nextObs.has(o.id)) throw new Error('duplicate obstacle id "' + o.id + '"')
        nextObs.set(o.id, o)
      }
      const nextSrc = new Map()
      for (let i = 0; i < snap.sources.length; i++) {
        const s = parseSource(snap.sources[i], 'snapshot.sources[' + i + ']')
        if (nextSrc.has(s.id)) throw new Error('duplicate source id "' + s.id + '"')
        nextSrc.set(s.id, s)
      }
      const nextMem = new Map()
      for (let i = 0; i < snap.memory.length; i++) {
        const e = parseMemoryEntry(snap.memory[i], 'snapshot.memory[' + i + ']')
        const key = memoryKey(e.observerId, e.id, e.kind)
        if (nextMem.has(key)) throw new Error('duplicate memory entry')
        nextMem.set(key, e)
      }

      cellSize = nextCell
      light = nextLight
      weather = nextWeather
      ttl = nextTtl
      obstacles.clear()
      for (const [k, v] of nextObs) obstacles.set(k, v)
      sources.clear()
      for (const [k, v] of nextSrc) sources.set(k, v)
      memory.clear()
      for (const [k, v] of nextMem) memory.set(k, v)
      reindex()
    },
  }
}

const senses = { createSenses }
export default senses
