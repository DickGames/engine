// Bounded ticking status effects for Mauri 2D/3D. No imports.
// Usage: const e=createEffects({max:8}); e.apply({id:'b',kind:'fire',source:'t',duration:4,period:1,amount:2});
// e.apply({id:'w',kind:'wet',source:'r',duration:2}); const ticks=e.step(1); e.setImmune('fire');
// e.snapshot(); e.restore(snap); aura({x:0,y:0},[{id:'a',x:1,y:0,ally:true}],3)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const DEFAULT_MAX = 64
const DAMAGE_KINDS = new Set(['damage', 'fire'])
const HEAL_KINDS = new Set(['heal'])

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || key === '') throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(key)) throw new Error('Unsafe key "' + key + '"')
  return key
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  return n === 0 ? 0 : n
}

function cloneEffect(e) {
  const out = {
    id: e.id,
    kind: e.kind,
    source: e.source,
    duration: e.duration,
    left: e.left,
    since: e.since,
  }
  if (e.period !== undefined) out.period = e.period
  if (e.amount !== undefined) out.amount = e.amount
  return out
}

function publicEffect(e) {
  const out = {id: e.id, kind: e.kind, source: e.source, duration: e.duration}
  if (e.period !== undefined) out.period = e.period
  if (e.amount !== undefined) out.amount = e.amount
  return out
}

function tickType(kind) {
  if (DAMAGE_KINDS.has(kind)) return 'damage'
  if (HEAL_KINDS.has(kind)) return 'heal'
  return null
}

function parseEffect(raw, label) {
  plain(raw, label)
  const id = keyName(raw.id, label + '.id')
  const kind = keyName(raw.kind, label + '.kind')
  const source = keyName(raw.source, label + '.source')
  const duration = posInt(raw.duration, label + '.duration')
  const effect = {id, kind, source, duration, left: duration, since: 0}
  if (raw.period !== undefined) {
    effect.period = posInt(raw.period, label + '.period')
  }
  if (raw.amount !== undefined) {
    effect.amount = finite(raw.amount, label + '.amount')
  }
  if (effect.period !== undefined && effect.amount === undefined) {
    throw new TypeError(label + '.amount required when period is set')
  }
  if (effect.amount !== undefined && effect.period === undefined) {
    throw new TypeError(label + '.period required when amount is set')
  }
  return effect
}

function xy(point, label) {
  if (Array.isArray(point)) {
    if (point.length < 2) throw new TypeError(label + ' must have x,y')
    return {x: finite(point[0], label + '.x'), y: finite(point[1], label + '.y')}
  }
  plain(point, label)
  if (point.x !== undefined || point.y !== undefined) {
    return {x: finite(point.x, label + '.x'), y: finite(point.y, label + '.y')}
  }
  if (Array.isArray(point.position)) return xy(point.position, label + '.position')
  throw new TypeError(label + ' must provide x,y or position')
}

function dist2(a, b) {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return dx * dx + dy * dy
}

/**
 * Nearby allies within radius. Stable order: distance then id.
 * @param {{x:number,y:number}|number[]|{position:number[]}} origin
 * @param {Array<{id:string,x?:number,y?:number,position?:number[],ally?:boolean}>} candidates
 * @param {number} radius
 */
export function aura(origin, candidates, radius) {
  const o = xy(origin, 'origin')
  if (!Array.isArray(candidates)) throw new TypeError('candidates must be an array')
  const r = finite(radius, 'radius')
  if (r < 0) throw new RangeError('radius must be >= 0')
  const r2 = r * r
  const hits = []
  for (let i = 0; i < candidates.length; i++) {
    const row = plain(candidates[i], 'candidates[' + i + ']')
    const id = keyName(row.id, 'candidates[' + i + '].id')
    if (row.ally !== true) continue
    const p = xy(row, 'candidates[' + i + ']')
    const d2 = dist2(o, p)
    if (d2 <= r2) hits.push({id, x: p.x, y: p.y, d2, i})
  }
  hits.sort((a, b) => a.d2 - b.d2 || (a.id < b.id ? -1 : a.id > b.id ? 1 : a.i - b.i))
  return hits.map(({id, x, y}) => ({id, x, y}))
}

export function createEffects(options) {
  let max = DEFAULT_MAX
  if (options !== undefined) {
    plain(options, 'options')
    if (options.max !== undefined) max = posInt(options.max, 'options.max')
  }

  let time = 0
  /** @type {ReturnType<typeof parseEffect>[]} */
  let effects = []
  const immune = new Set()

  function hasKind(kind) {
    return effects.some((e) => e.kind === kind)
  }

  function removeKind(kind) {
    effects = effects.filter((e) => e.kind !== kind)
  }

  function apply(raw) {
    const effect = parseEffect(raw, 'effect')
    if (immune.has(effect.kind)) {
      throw new Error('Immune to "' + effect.kind + '"')
    }
    if (effects.some((e) => e.id === effect.id)) {
      throw new Error('Duplicate effect id "' + effect.id + '"')
    }
    if (effect.kind === 'wet') removeKind('fire')
    if (effect.kind === 'fire' && hasKind('wet')) {
      throw new Error('Wet extinguishes fire')
    }
    if (effects.length >= max) throw new RangeError('Effect capacity ' + max + ' exceeded')
    effects.push(effect)
    return publicEffect(effect)
  }

  function step(ticks = 1) {
    const n = nonNegInt(ticks, 'ticks')
    if (n === 0) return []
    const out = []
    for (let t = 0; t < n; t++) {
      time += 1
      const next = []
      for (const e of effects) {
        e.left -= 1
        e.since += 1
        const type = tickType(e.kind)
        if (type && e.period !== undefined && e.amount !== undefined && e.since >= e.period) {
          e.since = 0
          out.push({
            id: e.id,
            kind: type,
            source: e.source,
            amount: e.amount,
            at: time,
            effect: e.kind,
          })
        }
        if (e.left > 0) next.push(e)
      }
      effects = next
    }
    out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    return out
  }

  function setImmune(kind, flag = true) {
    const k = keyName(kind, 'kind')
    if (typeof flag !== 'boolean') throw new TypeError('flag must be boolean')
    if (flag) immune.add(k)
    else immune.delete(k)
    return flag
  }

  function list() {
    return effects.map(publicEffect).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  function snapshot() {
    return {
      time,
      max,
      effects: effects.map(cloneEffect).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      immune: [...immune].sort(),
    }
  }

  function restore(snap) {
    plain(snap, 'snapshot')
    const t = nonNegInt(snap.time, 'snapshot.time')
    const m = posInt(snap.max === undefined ? max : snap.max, 'snapshot.max')
    if (!Array.isArray(snap.effects)) throw new TypeError('Expected snapshot.effects array')
    if (snap.immune !== undefined && !Array.isArray(snap.immune)) {
      throw new TypeError('Expected snapshot.immune array')
    }
    const next = []
    const seen = new Set()
    for (let i = 0; i < snap.effects.length; i++) {
      const raw = plain(snap.effects[i], 'snapshot.effects[' + i + ']')
      const id = keyName(raw.id, 'id')
      if (seen.has(id)) throw new Error('Duplicate effect id "' + id + '"')
      seen.add(id)
      const kind = keyName(raw.kind, 'kind')
      const source = keyName(raw.source, 'source')
      const duration = posInt(raw.duration, 'duration')
      const left = nonNegInt(raw.left === undefined ? duration : raw.left, 'left')
      if (!left || left > duration) throw new RangeError('Invalid remaining duration')
      const since = nonNegInt(raw.since === undefined ? 0 : raw.since, 'since')
      const row = {id, kind, source, duration, left, since}
      if (raw.period !== undefined) row.period = posInt(raw.period, 'period')
      if (raw.amount !== undefined) row.amount = finite(raw.amount, 'amount')
      if ((row.period !== undefined) !== (row.amount !== undefined)) {
        throw new TypeError('period and amount must both be set or both omitted')
      }
      if (since !== (row.period && tickType(kind) ? (duration-left) % row.period : duration-left)) {
        throw new RangeError('Invalid elapsed period')
      }
      next.push(row)
    }
    if (next.length > m) throw new RangeError('Effect capacity ' + m + ' exceeded')
    const imm = new Set()
    if (snap.immune) {
      for (let i = 0; i < snap.immune.length; i++) {
        imm.add(keyName(snap.immune[i], 'immune[' + i + ']'))
      }
    }
    if(next.some(e=>e.kind==='wet') && next.some(e=>e.kind==='fire')) throw new RangeError('Wet extinguishes fire')
    time = t
    max = m
    effects = next
    immune.clear()
    for (const k of imm) immune.add(k)
  }

  return {apply, step, setImmune, list, snapshot, restore}
}

export default createEffects
