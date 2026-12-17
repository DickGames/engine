// Pure ballistic intercept + AoE for Mauri 2D/3D. No imports.
// Usage:
//   intercept({origin:[0,0],speed:20,gravity:[0,-10]},{position:[40,0],velocity:[0,0]},{maxTime:5,steps:64,samples:8})
//   aoe({origin:[0,0],shape:'circle',radius:5,teams:['foe']},[{id:'a',position:[3,0],team:'foe'}])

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

function finitePos(n, label) {
  const v = finite(n, label)
  if (v <= 0) throw new RangeError('Expected positive ' + label)
  return v
}

function finiteNonNeg(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError('Expected non-negative ' + label)
  return v
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function keyName(id, label) {
  if (typeof id !== 'string' || id === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  return id
}

function copyVec(raw, label, dim) {
  if (!Array.isArray(raw) || (raw.length !== 2 && raw.length !== 3)) {
    throw new TypeError(label + ' must be length 2 or 3')
  }
  if (dim !== undefined && raw.length !== dim) {
    throw new RangeError(label + ' dimension mismatch')
  }
  const out = new Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = finite(raw[i], label + '[' + i + ']')
  return out
}

function zeroVec(dim) {
  return dim === 3 ? [0, 0, 0] : [0, 0]
}

function safe(n) {
  return n === 0 ? 0 : n
}

function len2(v) {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  return s
}

function len(v) {
  return Math.sqrt(len2(v))
}

function copyArr(v) {
  const out = new Array(v.length)
  for (let i = 0; i < v.length; i++) out[i] = safe(v[i])
  return out
}

/** R(t) = rel + vel*t - 0.5*grav*t^2 ; f(t)=|R|^2 - speed^2*t^2 */
function residual(t, rel, vel, grav, speed2) {
  const t2 = t * t
  let r2 = 0
  for (let i = 0; i < rel.length; i++) {
    const r = rel[i] + vel[i] * t - 0.5 * grav[i] * t2
    r2 += r * r
  }
  return r2 - speed2 * t2
}

function impactAt(t, origin, rel, vel) {
  const out = new Array(origin.length)
  for (let i = 0; i < origin.length; i++) {
    out[i] = safe(origin[i] + rel[i] + vel[i] * t)
  }
  return out
}

function launchVel(t, rel, vel, grav) {
  const t2 = t * t
  const out = new Array(rel.length)
  for (let i = 0; i < rel.length; i++) {
    out[i] = safe((rel[i] + vel[i] * t - 0.5 * grav[i] * t2) / t)
  }
  return out
}

function samplePath(origin, velocity, gravity, time, count) {
  if (count === 0) return []
  const out = []
  for (let i = 0; i < count; i++) {
    const u = count === 1 ? 1 : i / (count - 1)
    const t = time * u
    const t2 = t * t
    const p = new Array(origin.length)
    for (let d = 0; d < origin.length; d++) {
      p[d] = safe(origin[d] + velocity[d] * t + 0.5 * gravity[d] * t2)
    }
    out.push(p)
  }
  return out
}

function bisectRoot(lo, hi, rel, vel, grav, speed2, iters) {
  let a = lo
  let b = hi
  let fa = residual(a, rel, vel, grav, speed2)
  for (let i = 0; i < iters; i++) {
    const mid = 0.5 * (a + b)
    const fm = residual(mid, rel, vel, grav, speed2)
    if (fa * fm <= 0) {
      b = mid
    } else {
      a = mid
      fa = fm
    }
  }
  return 0.5 * (a + b)
}

function findRoots(rel, vel, grav, speed2, maxTime, steps, refine) {
  const roots = []
  const eps = maxTime / (steps * 1e6) || 1e-12
  let t0 = eps
  let f0 = residual(t0, rel, vel, grav, speed2)
  if (Math.abs(f0) <= 1e-12) roots.push(t0)
  const dt = (maxTime - eps) / steps
  for (let i = 1; i <= steps; i++) {
    const t1 = i === steps ? maxTime : eps + dt * i
    const f1 = residual(t1, rel, vel, grav, speed2)
    if (f0 === 0) {
      /* already recorded */
    } else if (f1 === 0) {
      roots.push(t1)
    } else if (f0 * f1 < 0) {
      roots.push(bisectRoot(t0, t1, rel, vel, grav, speed2, refine))
    }
    t0 = t1
    f0 = f1
  }
  return roots
}

/**
 * Bound-solve ballistic intercept of a constant-velocity target under fixed gravity.
 * @returns {{ok:true,time:number,velocity:number[],impact:number[],samples:number[][],arc:'low'|'high'}|{ok:false,reason:'unreachable'|'obstructed'}}
 */
export function intercept(shot, target, options) {
  plain(shot, 'shot')
  plain(target, 'target')
  const origin = copyVec(shot.origin, 'shot.origin')
  const speed = finitePos(shot.speed, 'shot.speed')
  const gravity = copyVec(shot.gravity, 'shot.gravity', origin.length)
  const position = copyVec(target.position, 'target.position', origin.length)
  const velocity =
    target.velocity === undefined
      ? zeroVec(origin.length)
      : copyVec(target.velocity, 'target.velocity', origin.length)

  let maxTime = 8
  let steps = 64
  let samples = 8
  let prefer = 'low'
  let obstructed
  if (options !== undefined) {
    plain(options, 'options')
    if (options.maxTime !== undefined) maxTime = finitePos(options.maxTime, 'options.maxTime')
    if (options.steps !== undefined) steps = posInt(options.steps, 'options.steps')
    if (options.samples !== undefined) samples = nonNegInt(options.samples, 'options.samples')
    if (options.prefer !== undefined) {
      if (options.prefer !== 'low' && options.prefer !== 'high') {
        throw new TypeError('options.prefer must be "low" or "high"')
      }
      prefer = options.prefer
    }
    if (options.obstructed !== undefined) {
      if (typeof options.obstructed !== 'function') {
        throw new TypeError('options.obstructed must be a function')
      }
      obstructed = options.obstructed
    }
  }

  const rel = new Array(origin.length)
  for (let i = 0; i < origin.length; i++) rel[i] = position[i] - origin[i]
  if (len2(rel) === 0 && len2(velocity) === 0) {
    return {
      ok: true,
      time: 0,
      velocity: zeroVec(origin.length),
      impact: copyArr(origin),
      samples: samples > 0 ? [copyArr(origin)] : [],
      arc: 'low',
    }
  }

  const speed2 = speed * speed
  const roots = findRoots(rel, velocity, gravity, speed2, maxTime, steps, 48)
  if (roots.length === 0) return {ok: false, reason: 'unreachable'}

  roots.sort((a, b) => a - b)
  const pick = prefer === 'high' ? roots[roots.length - 1] : roots[0]
  const arc = roots.length > 1 && pick === roots[roots.length - 1] ? 'high' : 'low'
  const time = safe(pick)
  const launch = launchVel(time, rel, velocity, gravity)
  const impact = impactAt(time, origin, rel, velocity)
  const path = samplePath(origin, launch, gravity, time, samples)

  if (obstructed) {
    const probe = path.length >= 2 ? path : [copyArr(origin), impact]
    for (let i = 1; i < probe.length; i++) {
      const hit = obstructed(probe[i - 1], probe[i])
      if (typeof hit !== 'boolean') {
        throw new TypeError('options.obstructed must return a boolean')
      }
      if (hit) return {ok: false, reason: 'obstructed'}
    }
  }

  return {ok: true, time, velocity: launch, impact, samples: path, arc}
}

function parseTeams(raw) {
  if (raw === undefined) return null
  if (!Array.isArray(raw)) throw new TypeError('query.teams must be an array')
  const set = new Set()
  for (let i = 0; i < raw.length; i++) set.add(keyName(raw[i], 'query.teams[' + i + ']'))
  return set
}

function angleBetween(a, b) {
  const la = len(a)
  const lb = len(b)
  if (la === 0 || lb === 0) return Math.PI
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i]
  const c = Math.min(1, Math.max(-1, dot / (la * lb)))
  return Math.acos(c)
}

/**
 * Circle or cone AoE filter. Stable order: distance, then id, then index.
 * When `teams` is set, only matching entity.team values are kept.
 * @returns {{id:string,position:number[],distance:number,team?:string}[]}
 */
export function aoe(query, entities) {
  plain(query, 'query')
  if (!Array.isArray(entities)) throw new TypeError('entities must be an array')
  const origin = copyVec(query.origin, 'query.origin')
  const shape = query.shape
  if (shape !== 'circle' && shape !== 'cone') {
    throw new TypeError('query.shape must be "circle" or "cone"')
  }
  const radius = finiteNonNeg(query.radius, 'query.radius')
  const teams = parseTeams(query.teams)
  let direction
  let halfAngle
  if (shape === 'cone') {
    direction = copyVec(query.direction, 'query.direction', origin.length)
    if (len2(direction) === 0) throw new RangeError('query.direction must be non-zero')
    halfAngle = finiteNonNeg(query.halfAngle, 'query.halfAngle')
  }

  const r2 = radius * radius
  const hits = []
  for (let i = 0; i < entities.length; i++) {
    const row = plain(entities[i], 'entities[' + i + ']')
    const id = keyName(row.id, 'entities[' + i + '].id')
    const position = copyVec(row.position, 'entities[' + i + '].position', origin.length)
    let team
    if (row.team !== undefined) team = keyName(row.team, 'entities[' + i + '].team')
    if (teams) {
      if (team === undefined || !teams.has(team)) continue
    }
    const delta = new Array(origin.length)
    for (let d = 0; d < origin.length; d++) delta[d] = position[d] - origin[d]
    const d2 = len2(delta)
    if (d2 > r2) continue
    if (shape === 'cone' && angleBetween(delta, direction) > halfAngle) continue
    const entry = {id, position, distance: safe(Math.sqrt(d2)), _i: i}
    if (team !== undefined) entry.team = team
    hits.push(entry)
  }

  hits.sort((a, b) => {
    if (a.distance !== b.distance) return a.distance - b.distance
    if (a.id !== b.id) return a.id < b.id ? -1 : 1
    return a._i - b._i
  })

  return hits.map((h) => {
    const out = {id: h.id, position: h.position, distance: h.distance}
    if (h.team !== undefined) out.team = h.team
    return out
  })
}

const ballistics = {intercept, aoe}
export default ballistics
