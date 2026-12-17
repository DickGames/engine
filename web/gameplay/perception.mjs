// Deterministic sight/sound sensing and TTL memory for 2D/3D entities. Usage:
//   const hits = sense(observer, targets, { range: 50, fov: Math.PI / 2, blocked })
//   const mem = createMemory({ ttl: 120 }); mem.observe(tick, hits); mem.recall(tick)

function requireId(value, label) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(label + ' must be a non-empty string id')
  }
  return value
}

function requirePosition(value, label) {
  if (!Array.isArray(value) || (value.length !== 2 && value.length !== 3)) {
    throw new TypeError(label + ' position must be [x,y] or [x,y,z]')
  }
  const out = new Array(value.length)
  for (let i = 0; i < value.length; i++) {
    const n = value[i]
    if (typeof n !== 'number' || !Number.isFinite(n)) {
      throw new TypeError(label + ' position must be finite numbers')
    }
    out[i] = n === 0 ? 0 : n
  }
  return out
}

function requireEntity(value, label) {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be an entity object')
  }
  const id = requireId(value.id, label)
  const position = requirePosition(value.position, label)
  let direction
  if (value.direction !== undefined) {
    direction = requirePosition(value.direction, label + ' direction')
    if (direction.length !== position.length) {
      throw new TypeError(label + ' direction dimension must match position')
    }
  }
  let noise
  if (value.noise !== undefined) {
    noise = value.noise
    if (typeof noise !== 'number' || !Number.isFinite(noise) || noise < 0) {
      throw new TypeError(label + ' noise must be a finite number >= 0')
    }
    noise = noise === 0 ? 0 : noise
  }
  let light
  if (value.light !== undefined) {
    light = value.light
    if (typeof light !== 'number' || !Number.isFinite(light) || light < 0) {
      throw new TypeError(label + ' light must be a finite number >= 0')
    }
    light = light === 0 ? 0 : light
  }
  return { id, position, direction, noise, light }
}

function requireTargetList(targets) {
  if (!Array.isArray(targets)) throw new TypeError('targets must be an array')
  return targets.map((t, i) => requireEntity(t, 'targets[' + i + ']'))
}

function requireOptions(options) {
  if (options == null) return {}
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('options must be an object')
  }
  const out = {}
  if (options.range !== undefined) {
    if (typeof options.range !== 'number' || !Number.isFinite(options.range) || options.range < 0) {
      throw new TypeError('options.range must be a finite number >= 0')
    }
    out.range = options.range === 0 ? 0 : options.range
  }
  if (options.fov !== undefined) {
    if (typeof options.fov !== 'number' || !Number.isFinite(options.fov) || options.fov < 0) {
      throw new TypeError('options.fov must be a finite number >= 0')
    }
    out.fov = options.fov === 0 ? 0 : options.fov
  }
  if (options.hearing !== undefined) {
    if (typeof options.hearing !== 'number' || !Number.isFinite(options.hearing) || options.hearing < 0) {
      throw new TypeError('options.hearing must be a finite number >= 0')
    }
    out.hearing = options.hearing === 0 ? 0 : options.hearing
  }
  if (options.blocked !== undefined) {
    if (typeof options.blocked !== 'function') {
      throw new TypeError('options.blocked must be a function')
    }
    out.blocked = options.blocked
  }
  return out
}

function dims(a, b) {
  const n = Math.max(a.length, b.length)
  return n
}

function coord(pos, i) {
  return i < pos.length ? pos[i] : 0
}

function distance(a, b) {
  const n = dims(a, b)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const d = coord(a, i) - coord(b, i)
    sum += d * d
  }
  return Math.sqrt(sum)
}

function copyPos(pos) {
  return pos.map((v) => (v === 0 ? 0 : v))
}

function normalize(vec) {
  let len = 0
  for (let i = 0; i < vec.length; i++) len += vec[i] * vec[i]
  len = Math.sqrt(len)
  if (len === 0) return null
  return vec.map((v) => v / len)
}

function inFov(observer, targetPos, fov) {
  if (!observer.direction || fov <= 0) return fov > 0
  const n = dims(observer.position, targetPos)
  const dir = []
  for (let i = 0; i < n; i++) dir.push(coord(targetPos, i) - coord(observer.position, i))
  const forward = []
  for (let i = 0; i < n; i++) forward.push(coord(observer.direction, i))
  const u = normalize(dir)
  const f = normalize(forward)
  if (!u || !f) return false
  let dot = 0
  for (let i = 0; i < n; i++) dot += u[i] * f[i]
  if (dot > 1) dot = 1
  if (dot < -1) dot = -1
  const angle = Math.acos(dot)
  return angle <= fov / 2
}

function fadeConfidence(dist, maxDist) {
  if (maxDist <= 0) return dist === 0 ? 1 : 0
  if (dist >= maxDist) return 0
  const t = 1 - dist / maxDist
  return t === 0 ? 0 : t
}

function compareHits(a, b) {
  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  if (a.kind < b.kind) return -1
  if (a.kind > b.kind) return 1
  return 0
}

export function sense(observerInput, targetsInput, optionsInput = {}) {
  const observer = requireEntity(observerInput, 'observer')
  const targets = requireTargetList(targetsInput)
  const options = requireOptions(optionsInput)
  const sightRange = options.range === undefined ? 100 : options.range
  const hearing = options.hearing === undefined ? sightRange : options.hearing
  const fov = options.fov === undefined ? Math.PI * 2 : options.fov
  const blocked = options.blocked

  const hits = []
  for (const target of targets) {
    if (target.id === observer.id) continue
    const pos = copyPos(target.position)
    const dist = distance(observer.position, pos)

    if (sightRange > 0 && dist <= sightRange && inFov(observer, pos, fov)) {
      let blockedLine = false
      if (blocked) {
        const from = copyPos(observer.position)
        const to = copyPos(pos)
        blockedLine = blocked(from, to) === true
      }
      if (!blockedLine) {
        const light = target.light === undefined ? 1 : target.light
        let conf = fadeConfidence(dist, sightRange) * Math.min(1, light)
        conf = conf < 0 ? 0 : conf > 1 ? 1 : conf
        if (conf > 0) {
          hits.push({ id: target.id, kind: 'sight', position: pos, confidence: conf })
        }
      }
    }

    const noise = target.noise === undefined ? 0 : target.noise
    if (hearing > 0 && noise > 0 && dist <= hearing) {
      let conf = fadeConfidence(dist, hearing) * Math.min(1, noise)
      conf = conf < 0 ? 0 : conf > 1 ? 1 : conf
      if (conf > 0) {
        hits.push({ id: target.id, kind: 'sound', position: pos, confidence: conf })
      }
    }
  }

  hits.sort(compareHits)
  return hits
}

function requireTick(tick, label) {
  if (typeof tick !== 'number' || !Number.isFinite(tick)) {
    throw new TypeError(label + ' must be a finite number')
  }
  return tick === 0 ? 0 : tick
}

function requireObservations(list) {
  if (!Array.isArray(list)) throw new TypeError('observations must be an array')
  const out = []
  for (let i = 0; i < list.length; i++) {
    const o = list[i]
    if (o == null || typeof o !== 'object' || Array.isArray(o)) {
      throw new TypeError('observations[' + i + '] must be an object')
    }
    const id = requireId(o.id, 'observations[' + i + ']')
    if (o.kind !== 'sight' && o.kind !== 'sound') {
      throw new TypeError('observations[' + i + '].kind must be "sight" or "sound"')
    }
    const position = requirePosition(o.position, 'observations[' + i + ']')
    if (typeof o.confidence !== 'number' || !Number.isFinite(o.confidence)) {
      throw new TypeError('observations[' + i + '].confidence must be finite')
    }
    if (o.confidence < 0 || o.confidence > 1) {
      throw new TypeError('observations[' + i + '].confidence must be between 0 and 1')
    }
    const c = o.confidence === 0 ? 0 : o.confidence
    out.push({
      id,
      kind: o.kind,
      position,
      confidence: c,
    })
  }
  return out
}

function memoryKey(id, kind) {
  return id + '\0' + kind
}

function decayedConfidence(base, observedAt, tick, ttl) {
  if (ttl <= 0) return 0
  const age = tick - observedAt
  if (age >= ttl) return -1
  if (age <= 0) return base
  const t = 1 - age / ttl
  const c = base * (t === 0 ? 0 : t)
  return c < 0 ? 0 : c > 1 ? 1 : c
}

export function createMemory(optionsInput = {}) {
  if (optionsInput == null || typeof optionsInput !== 'object' || Array.isArray(optionsInput)) {
    throw new TypeError('options must be an object')
  }
  let ttl = optionsInput.ttl === undefined ? 60 : optionsInput.ttl
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl < 0) {
    throw new TypeError('ttl must be a finite number >= 0')
  }
  ttl = ttl === 0 ? 0 : ttl

  /** @type {Map<string, {id:string,kind:string,position:number[],peak:number,observedAt:number}>} */
  const store = new Map()

  return {
    observe(tick, observations) {
      const t = requireTick(tick, 'tick')
      const list = requireObservations(observations)
      for (const o of list) {
        const key = memoryKey(o.id, o.kind)
        const prev = store.get(key)
        if (!prev || t >= prev.observedAt) {
          store.set(key, {
            id: o.id,
            kind: o.kind,
            position: copyPos(o.position),
            peak: o.confidence,
            observedAt: t,
          })
        }
      }
    },

    recall(tick) {
      const t = requireTick(tick, 'tick')
      const rows = []
      for (const [key, row] of store) {
        const conf = decayedConfidence(row.peak, row.observedAt, t, ttl)
        if (conf < 0) {
          store.delete(key)
          continue
        }
        rows.push({
          id: row.id,
          kind: row.kind,
          position: copyPos(row.position),
          confidence: conf === 0 ? 0 : conf,
          lastSeen: row.observedAt === 0 ? 0 : row.observedAt,
        })
      }
      rows.sort((a, b) => compareHits(a, b) || a.lastSeen - b.lastSeen)
      return rows
    },

    snapshot() {
      const entries = []
      for (const row of store.values()) {
        entries.push({
          id: row.id,
          kind: row.kind,
          position: copyPos(row.position),
          peak: row.peak === 0 ? 0 : row.peak,
          observedAt: row.observedAt === 0 ? 0 : row.observedAt,
        })
      }
      entries.sort((a, b) => compareHits(a, b) || a.observedAt - b.observedAt)
      return { ttl: ttl === 0 ? 0 : ttl, entries }
    },

    restore(snapshot) {
      if (snapshot == null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw new TypeError('snapshot must be an object')
      }
      if (typeof snapshot.ttl !== 'number' || !Number.isFinite(snapshot.ttl) || snapshot.ttl < 0) {
        throw new TypeError('snapshot.ttl must be finite and >= 0')
      }
      ttl = snapshot.ttl === 0 ? 0 : snapshot.ttl
      if (!Array.isArray(snapshot.entries)) throw new TypeError('snapshot.entries must be an array')
      store.clear()
      for (let i = 0; i < snapshot.entries.length; i++) {
        const e = snapshot.entries[i]
        if (e == null || typeof e !== 'object' || Array.isArray(e)) {
          throw new TypeError('snapshot.entries[' + i + '] must be an object')
        }
        const id = requireId(e.id, 'snapshot.entries[' + i + ']')
        if (e.kind !== 'sight' && e.kind !== 'sound') {
          throw new TypeError('snapshot.entries[' + i + '].kind must be "sight" or "sound"')
        }
        const position = requirePosition(e.position, 'snapshot.entries[' + i + ']')
        if (typeof e.peak !== 'number' || !Number.isFinite(e.peak)) {
          throw new TypeError('snapshot.entries[' + i + '].peak must be finite')
        }
        if (typeof e.observedAt !== 'number' || !Number.isFinite(e.observedAt)) {
          throw new TypeError('snapshot.entries[' + i + '].observedAt must be finite')
        }
        let peak = e.peak
        if (peak < 0) peak = 0
        if (peak > 1) peak = 1
        store.set(memoryKey(id, e.kind), {
          id,
          kind: e.kind,
          position: copyPos(position),
          peak: peak === 0 ? 0 : peak,
          observedAt: e.observedAt === 0 ? 0 : e.observedAt,
        })
      }
    },
  }
}

export default { sense, createMemory }