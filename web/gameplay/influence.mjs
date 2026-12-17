// Spatial influence fields + source auras for Mauri 2D/3D. No imports.
// Usage: const i=createInfluence(8); i.place('a',{x:0,y:0,team:'red'});
// i.attach('a',{id:'buff',radius:5,team:'red',falloff:'linear',priority:1,
//   modifiers:[{id:'buff:atk',stat:'atk',amount:2,op:'add'}]});
// i.place('b',{x:2,y:0,team:'red'}); i.resolve('b'); i.move('b',{x:20,y:0});
// materialInteract('wet','fire')

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const OPS = new Set(['add', 'multiply'])
const FALLOFFS = new Set(['none', 'linear'])
const MATERIALS = new Set(['wet', 'fire', 'ice'])

/** @type {Record<string, string>} */
const MATERIAL_TABLE = {
  'wet|fire': 'extinguish',
  'fire|wet': 'extinguish',
  'fire|ice': 'melt',
  'ice|fire': 'melt',
  'wet|ice': 'freeze',
  'ice|wet': 'freeze',
}

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || key === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  if (UNSAFE.has(key)) throw new Error('Unsafe ' + label + ' "' + key + '"')
  return key
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  return n === 0 ? 0 : n
}

function positive(n, label) {
  const v = finite(n, label)
  if (v <= 0) throw new RangeError('Expected positive ' + label)
  return v
}

function nonNeg(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError('Expected non-negative ' + label)
  return v === 0 ? 0 : v
}

function parsePos(raw, label) {
  if (Array.isArray(raw)) {
    if (raw.length !== 2 && raw.length !== 3) {
      throw new TypeError(label + ' must be [x,y] or [x,y,z]')
    }
    return {
      x: finite(raw[0], label + '[0]'),
      y: finite(raw[1], label + '[1]'),
      z: raw.length === 3 ? finite(raw[2], label + '[2]') : 0,
    }
  }
  const o = plain(raw, label)
  return {
    x: finite(o.x, label + '.x'),
    y: finite(o.y, label + '.y'),
    z: o.z === undefined ? 0 : finite(o.z, label + '.z'),
  }
}

function parseBody(raw, label) {
  const o = plain(raw, label)
  const pos = parsePos(o, label)
  const body = {x: pos.x, y: pos.y, z: pos.z}
  if (o.team !== undefined) body.team = keyName(o.team, label + '.team')
  return body
}

function bodyView(id, b) {
  const out = {id, x: b.x, y: b.y}
  if (b.z !== 0) out.z = b.z
  if (b.team !== undefined) out.team = b.team
  return out
}

function dist(a, b) {
  const dx = a.x - b.x
  const dy = a.y - b.y
  const dz = a.z - b.z
  return Math.hypot(dx, dy, dz)
}

function parseMod(raw, label) {
  const o = plain(raw, label)
  const id = keyName(o.id, label + '.id')
  const stat = keyName(o.stat, label + '.stat')
  const amount = finite(o.amount, label + '.amount')
  if (typeof o.op !== 'string' || !OPS.has(o.op)) {
    throw new TypeError(label + '.op must be "add"|"multiply"')
  }
  const mod = {id, stat, amount, op: o.op}
  if (o.priority !== undefined) mod.priority = finite(o.priority, label + '.priority')
  if (o.source !== undefined) mod.source = keyName(o.source, label + '.source')
  return mod
}

function cloneMod(m) {
  const out = {id: m.id, stat: m.stat, amount: m.amount, op: m.op, priority: m.priority}
  if (m.source !== undefined) out.source = m.source
  return out
}

function parseAura(raw, label) {
  const o = plain(raw, label)
  const id = keyName(o.id, label + '.id')
  const radius = nonNeg(o.radius, label + '.radius')
  if (!Array.isArray(o.modifiers)) throw new TypeError(label + '.modifiers must be an array')
  if (o.modifiers.length === 0) throw new RangeError(label + '.modifiers must be non-empty')
  const falloff = o.falloff === undefined ? 'none' : o.falloff
  if (typeof falloff !== 'string' || !FALLOFFS.has(falloff)) {
    throw new TypeError(label + '.falloff must be "none"|"linear"')
  }
  const priority = o.priority === undefined ? 0 : finite(o.priority, label + '.priority')
  const mods = []
  const seen = new Set()
  for (let i = 0; i < o.modifiers.length; i++) {
    const m = parseMod(o.modifiers[i], label + '.modifiers[' + i + ']')
    if (seen.has(m.id)) throw new Error('Duplicate modifier id "' + m.id + '"')
    seen.add(m.id)
    mods.push(m)
  }
  const aura = {id, radius, falloff, priority, modifiers: mods}
  if (o.team !== undefined) aura.team = keyName(o.team, label + '.team')
  return aura
}

function cloneAura(a) {
  const out = {
    id: a.id,
    radius: a.radius,
    falloff: a.falloff,
    priority: a.priority,
    modifiers: a.modifiers.map((m) => {
      const row = {id: m.id, stat: m.stat, amount: m.amount, op: m.op}
      if (m.priority !== undefined) row.priority = m.priority
      return row
    }),
  }
  if (a.team !== undefined) out.team = a.team
  return out
}

function modOrder(a, b) {
  if (a.priority !== b.priority) return a.priority - b.priority
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function falloffFactor(falloff, d, radius) {
  if (falloff === 'none') return 1
  if (radius === 0) return d === 0 ? 1 : 0
  const t = 1 - d / radius
  return t <= 0 ? 0 : t === 1 ? 1 : t
}

/**
 * Material interaction for wet / fire / ice pairs.
 * @param {string} a
 * @param {string} b
 * @returns {'extinguish'|'melt'|'freeze'|null}
 */
export function materialInteract(a, b) {
  const left = keyName(a, 'material a')
  const right = keyName(b, 'material b')
  if (!MATERIALS.has(left) || !MATERIALS.has(right)) {
    throw new RangeError('Expected material wet|fire|ice')
  }
  if (left === right) return null
  return MATERIAL_TABLE[left + '|' + right] || null
}

/**
 * @param {number} cellSize
 */
export function createInfluence(cellSize) {
  const size = positive(cellSize, 'cellSize')
  /** @type {Map<string, {x:number,y:number,z:number,team?:string}>} */
  const bodies = new Map()
  /** @type {Map<string, {id:string,radius:number,falloff:string,priority:number,team?:string,modifiers:ReturnType<typeof parseMod>[],source:string}>} */
  const auras = new Map()
  /** @type {Map<string, Set<string>>} */
  const cells = new Map()
  /** @type {Map<string, string>} */
  const bodyCell = new Map()

  function cellKey(x, y, z) {
    return Math.floor(x / size) + ',' + Math.floor(y / size) + ',' + Math.floor(z / size)
  }

  function indexBody(id, b) {
    const key = cellKey(b.x, b.y, b.z)
    let set = cells.get(key)
    if (!set) {
      set = new Set()
      cells.set(key, set)
    }
    set.add(id)
    bodyCell.set(id, key)
  }

  function unindexBody(id) {
    const key = bodyCell.get(id)
    if (key === undefined) return
    const set = cells.get(key)
    if (set) {
      set.delete(id)
      if (set.size === 0) cells.delete(key)
    }
    bodyCell.delete(id)
  }

  function requireBody(id, label) {
    const name = keyName(id, label)
    const b = bodies.get(name)
    if (!b) throw new RangeError('Unknown body "' + name + '"')
    return {id: name, body: b}
  }

  function candidatesNear(pos, radius) {
    const r = nonNeg(radius, 'radius')
    const pad = Math.ceil(r / size) + 1
    const cx = Math.floor(pos.x / size)
    const cy = Math.floor(pos.y / size)
    const cz = Math.floor(pos.z / size)
    const seen = new Set()
    const out = []
    for (let z = cz - pad; z <= cz + pad; z++) {
      for (let y = cy - pad; y <= cy + pad; y++) {
        for (let x = cx - pad; x <= cx + pad; x++) {
          const set = cells.get(x + ',' + y + ',' + z)
          if (!set) continue
          for (const id of set) {
            if (seen.has(id)) continue
            seen.add(id)
            out.push(id)
          }
        }
      }
    }
    return out
  }

  function affects(aura, source, targetId, target) {
    if (source === targetId) return null
    if (aura.team !== undefined) {
      if (target.team === undefined || target.team !== aura.team) return null
    }
    const sourceBody = bodies.get(source)
    if (!sourceBody) return null
    const d = dist(sourceBody, target)
    if (d > aura.radius) return null
    const factor = falloffFactor(aura.falloff, d, aura.radius)
    if (factor === 0) return null
    return {d, factor}
  }

  function resolveBody(targetId) {
    const {id, body} = requireBody(targetId, 'id')
    const hits = []
    for (const aura of auras.values()) {
      const hit = affects(aura, aura.source, id, body)
      if (!hit) continue
      for (const m of aura.modifiers) {
        const amount = finite(m.amount * hit.factor, 'amount')
        if (amount === 0 && m.op === 'add') continue
        const priority = m.priority !== undefined ? m.priority : aura.priority
        hits.push({
          id: m.id,
          stat: m.stat,
          amount,
          op: m.op,
          source: aura.source,
          priority,
          _aura: aura.id,
          _d: hit.d,
        })
      }
    }
    hits.sort((a, b) => modOrder(a, b) || (a._aura < b._aura ? -1 : a._aura > b._aura ? 1 : a._d - b._d))
    return hits.map((h) => {
      const row = {
        id: h.id,
        stat: h.stat,
        amount: h.amount,
        op: h.op,
        source: h.source,
        priority: h.priority,
      }
      return row
    })
  }

  function modKey(m) {
    return m.id
  }

  function sameMod(a, b) {
    return a.amount === b.amount && a.op === b.op && a.stat === b.stat &&
      a.source === b.source && a.priority === b.priority
  }

  function delta(before, after) {
    const prev = new Map(before.map((m) => [modKey(m), m]))
    const next = new Map(after.map((m) => [modKey(m), m]))
    const added = []
    const removed = []
    for (const [k, m] of next) {
      const old = prev.get(k)
      if (!old) added.push(cloneMod(m))
      else if (!sameMod(old, m)) {
        removed.push(cloneMod(old))
        added.push(cloneMod(m))
      }
    }
    for (const [k, m] of prev) {
      if (!next.has(k)) removed.push(cloneMod(m))
    }
    added.sort(modOrder)
    removed.sort(modOrder)
    return {added, removed}
  }

  function place(idInput, bodyInput) {
    const id = keyName(idInput, 'id')
    if (bodies.has(id)) throw new Error('Duplicate body id "' + id + '"')
    const body = parseBody(bodyInput, 'body')
    bodies.set(id, body)
    indexBody(id, body)
    return bodyView(id, body)
  }

  function move(idInput, posInput) {
    const {id, body} = requireBody(idInput, 'id')
    const before = resolveBody(id)
    const pos = parsePos(posInput, 'position')
    unindexBody(id)
    body.x = pos.x
    body.y = pos.y
    body.z = pos.z
    indexBody(id, body)
    const after = resolveBody(id)
    return delta(before, after)
  }

  function remove(idInput) {
    const {id} = requireBody(idInput, 'id')
    const before = resolveBody(id)
    const doomed = []
    for (const [auraId, aura] of auras) {
      if (aura.source === id) doomed.push(auraId)
    }
    for (const auraId of doomed) auras.delete(auraId)
    unindexBody(id)
    bodies.delete(id)
    return {added: [], removed: before.map(cloneMod).sort(modOrder)}
  }

  function attach(sourceInput, auraInput) {
    const source = keyName(sourceInput, 'source')
    if (!bodies.has(source)) throw new RangeError('Unknown body "' + source + '"')
    const aura = parseAura(auraInput, 'aura')
    if (auras.has(aura.id)) throw new Error('Duplicate aura id "' + aura.id + '"')
    for (const existing of auras.values()) {
      for (const m of aura.modifiers) {
        if (existing.modifiers.some((e) => e.id === m.id)) {
          throw new Error('Duplicate modifier id "' + m.id + '"')
        }
      }
    }
    const row = {
      id: aura.id,
      source,
      radius: aura.radius,
      falloff: aura.falloff,
      priority: aura.priority,
      modifiers: aura.modifiers.map((m) => {
        const copy = {id: m.id, stat: m.stat, amount: m.amount, op: m.op}
        if (m.priority !== undefined) copy.priority = m.priority
        return copy
      }),
    }
    if (aura.team !== undefined) row.team = aura.team
    auras.set(row.id, row)
    const view = {
      id: row.id,
      source,
      radius: row.radius,
      falloff: row.falloff,
      priority: row.priority,
      modifiers: row.modifiers.map((m) => {
        const copy = {id: m.id, stat: m.stat, amount: m.amount, op: m.op}
        if (m.priority !== undefined) copy.priority = m.priority
        return copy
      }),
    }
    if (row.team !== undefined) view.team = row.team
    return view
  }

  function detach(auraIdInput) {
    const id = keyName(auraIdInput, 'aura id')
    if (!auras.has(id)) return false
    auras.delete(id)
    return true
  }

  function resolve(targetId) {
    return resolveBody(targetId).map(cloneMod)
  }

  function query(posInput, radiusInput) {
    const pos = parsePos(posInput, 'position')
    const radius = nonNeg(radiusInput, 'radius')
    const hits = []
    for (const id of candidatesNear(pos, radius)) {
      const b = bodies.get(id)
      if (!b) continue
      const d = dist(pos, b)
      if (d <= radius) hits.push({id, d, body: b})
    }
    hits.sort((a, b) => a.d - b.d || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return hits.map((h) => bodyView(h.id, h.body))
  }

  function get(idInput) {
    const {id, body} = requireBody(idInput, 'id')
    return bodyView(id, body)
  }

  function list() {
    return [...bodies.keys()].sort().map((id) => bodyView(id, bodies.get(id)))
  }

  function snapshot() {
    const bodyRows = [...bodies.keys()].sort().map((id) => {
      const b = bodies.get(id)
      const row = {id, x: b.x, y: b.y}
      if (b.z !== 0) row.z = b.z
      if (b.team !== undefined) row.team = b.team
      return row
    })
    const auraRows = [...auras.keys()].sort().map((id) => {
      const a = auras.get(id)
      const row = cloneAura(a)
      row.source = a.source
      return row
    })
    return {version: 1, cellSize: size, bodies: bodyRows, auras: auraRows}
  }

  function restore(snapInput) {
    const snap = plain(snapInput, 'snapshot')
    if (snap.version !== 1) throw new RangeError('Unsupported snapshot version')
    const nextSize = positive(snap.cellSize, 'snapshot.cellSize')
    if (nextSize !== size) throw new RangeError('snapshot cellSize mismatch')
    if (!Array.isArray(snap.bodies)) throw new TypeError('snapshot.bodies must be an array')
    if (!Array.isArray(snap.auras)) throw new TypeError('snapshot.auras must be an array')

    const nextBodies = new Map()
    for (let i = 0; i < snap.bodies.length; i++) {
      const raw = plain(snap.bodies[i], 'snapshot.bodies[' + i + ']')
      const id = keyName(raw.id, 'snapshot.bodies[' + i + '].id')
      if (nextBodies.has(id)) throw new Error('Duplicate body id "' + id + '"')
      const body = parseBody(raw, 'snapshot.bodies[' + i + ']')
      nextBodies.set(id, body)
    }

    const nextAuras = new Map()
    const modSeen = new Set()
    for (let i = 0; i < snap.auras.length; i++) {
      const label = 'snapshot.auras[' + i + ']'
      const raw = plain(snap.auras[i], label)
      const source = keyName(raw.source, label + '.source')
      if (!nextBodies.has(source)) throw new RangeError('Unknown aura source "' + source + '"')
      const aura = parseAura(raw, label)
      if (nextAuras.has(aura.id)) throw new Error('Duplicate aura id "' + aura.id + '"')
      for (const m of aura.modifiers) {
        if (modSeen.has(m.id)) throw new Error('Duplicate modifier id "' + m.id + '"')
        modSeen.add(m.id)
      }
      const row = {
        id: aura.id,
        source,
        radius: aura.radius,
        falloff: aura.falloff,
        priority: aura.priority,
        modifiers: aura.modifiers.map((m) => {
          const copy = {id: m.id, stat: m.stat, amount: m.amount, op: m.op}
          if (m.priority !== undefined) copy.priority = m.priority
          return copy
        }),
      }
      if (aura.team !== undefined) row.team = aura.team
      nextAuras.set(row.id, row)
    }

    bodies.clear()
    auras.clear()
    cells.clear()
    bodyCell.clear()
    for (const [id, body] of nextBodies) {
      bodies.set(id, body)
      indexBody(id, body)
    }
    for (const [id, aura] of nextAuras) auras.set(id, aura)
  }

  return {
    get cellSize() {
      return size
    },
    place,
    move,
    remove,
    attach,
    detach,
    resolve,
    query,
    get,
    list,
    snapshot,
    restore,
  }
}

export default createInfluence
