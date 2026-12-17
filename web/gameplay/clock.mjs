// Pure deterministic world-time calendar for Mauri 2D/3D. No imports.
// Usage:
//   const s = createSimulation({tick:0})
//   s.schedule({id:'wake',at:10,actor:'npc',payload:{job:'work'}})
//   s.advance(10) // due once, sorted by at then id
//   precision(12,{near:8,far:32}) // 'full'|'route'|'background'
//   expandRecurring({id:'chime',every:60,from:0,until:180,actor:'bell',payload:null})

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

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

function finiteNonNeg(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
    throw new TypeError('Expected finite non-negative ' + label)
  }
  return n === 0 ? 0 : n
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function cloneJson(value, label = 'value', seen = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(label + ' must be finite JSON')
    return value === 0 ? 0 : value
  }
  if (typeof value !== 'object') throw new TypeError(label + ' must be JSON')
  if (seen.has(value)) throw new TypeError(label + ' has a cycle')
  seen.add(value)
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) out[i] = cloneJson(value[i], label + '[' + i + ']', seen)
    seen.delete(value)
    return out
  }
  if (!isPlainObject(value)) throw new TypeError(label + ' must be a plain object')
  const out = {}
  for (const key of Object.keys(value).sort()) {
    if (UNSAFE.has(key)) throw new TypeError(label + ' has unsafe key "' + key + '"')
    out[key] = cloneJson(value[key], label + '.' + key, seen)
  }
  seen.delete(value)
  return out
}

function compareEvents(a, b) {
  return a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function copyEvent(row, label) {
  plain(row, label)
  const payload = Object.prototype.hasOwnProperty.call(row, 'payload') ? row.payload : null
  return {
    id: keyName(row.id, label + '.id'),
    at: nonNegInt(row.at, label + '.at'),
    actor: keyName(row.actor, label + '.actor'),
    payload: cloneJson(payload, label + '.payload'),
  }
}

function parsePending(list, label, delivered) {
  if (!Array.isArray(list)) throw new TypeError(label + ' must be an array')
  const pending = new Map()
  for (let i = 0; i < list.length; i++) {
    const ev = copyEvent(list[i], label + '[' + i + ']')
    if (delivered.has(ev.id) || pending.has(ev.id)) {
      throw new Error('duplicate event id "' + ev.id + '"')
    }
    pending.set(ev.id, ev)
  }
  return pending
}

function parseDelivered(list, label) {
  if (!Array.isArray(list)) throw new TypeError(label + ' must be an array')
  const out = new Set()
  for (let i = 0; i < list.length; i++) {
    const id = keyName(list[i], label + '[' + i + ']')
    if (out.has(id)) throw new Error('duplicate delivered id "' + id + '"')
    out.add(id)
  }
  return out
}

function snapshotState(tick, pending, delivered) {
  const pendingOut = []
  for (const ev of pending.values()) {
    pendingOut.push({
      id: ev.id,
      at: ev.at,
      actor: ev.actor,
      payload: cloneJson(ev.payload, 'payload'),
    })
  }
  pendingOut.sort(compareEvents)
  return {
    version: 1,
    tick,
    pending: pendingOut,
    delivered: [...delivered].sort(),
  }
}

/**
 * Distance LOD: <=near → full, <=far → route, else background.
 * Exact near/far ties prefer the closer band.
 */
export function precision(distance, bands) {
  const d = finiteNonNeg(distance, 'distance')
  const opts = plain(bands, 'bands')
  const near = finiteNonNeg(opts.near, 'near')
  const far = finiteNonNeg(opts.far, 'far')
  if (near > far) throw new RangeError('near must be <= far')
  if (d <= near) return 'full'
  if (d <= far) return 'route'
  return 'background'
}

/**
 * Expand a recurring pulse into discrete schedule rows.
 * Ids are `${id}#${n}`; stops at until (inclusive) and/or count.
 */
export function expandRecurring(input) {
  const row = plain(input, 'recurring')
  const id = keyName(row.id, 'id')
  const every = posInt(row.every, 'every')
  const actor = keyName(row.actor, 'actor')
  const rawPayload = Object.prototype.hasOwnProperty.call(row, 'payload') ? row.payload : null
  const payload = cloneJson(rawPayload, 'payload')
  const from = row.from === undefined ? 0 : nonNegInt(row.from, 'from')
  let until = null
  let count = null
  if (row.until !== undefined) until = nonNegInt(row.until, 'until')
  if (row.count !== undefined) count = posInt(row.count, 'count')
  if (until === null && count === null) {
    throw new RangeError('recurring requires until and/or count')
  }
  if (until !== null && until < from) throw new RangeError('until must be >= from')

  const out = []
  let at = from
  let n = 0
  while (true) {
    if (count !== null && n >= count) break
    if (until !== null && at > until) break
    out.push({id: id + '#' + n, at, actor, payload: cloneJson(payload, 'payload')})
    n += 1
    const next = at + every
    if (next > Number.MAX_SAFE_INTEGER) throw new RangeError('recurring overflow')
    at = next
  }
  return out
}

/** Next occurrence at or after `after` on the from/every lattice. */
export function nextOccurrence(from, every, after) {
  const start = nonNegInt(from, 'from')
  const step = posInt(every, 'every')
  const t = nonNegInt(after, 'after')
  if (t <= start) return start
  const delta = t - start
  const rem = delta % step
  if (rem === 0) return t
  const next = t + (step - rem)
  if (next > Number.MAX_SAFE_INTEGER) throw new RangeError('occurrence overflow')
  return next
}

export function createSimulation(optionsInput = {}) {
  const options = plain(optionsInput, 'options')
  let tick = options.tick === undefined ? 0 : nonNegInt(options.tick, 'tick')
  let pending = new Map()
  let delivered = new Set()

  function schedule(input) {
    const ev = copyEvent(input, 'event')
    if (ev.at < tick) throw new RangeError('event.at must be >= tick')
    if (pending.has(ev.id) || delivered.has(ev.id)) {
      throw new Error('duplicate event id "' + ev.id + '"')
    }
    pending.set(ev.id, ev)
    return {id: ev.id, at: ev.at, actor: ev.actor, payload: cloneJson(ev.payload, 'payload')}
  }

  function advance(toInput) {
    const to = nonNegInt(toInput, 'to')
    if (to < tick) throw new RangeError('to must be >= tick')
    const due = []
    for (const ev of pending.values()) {
      if (ev.at <= to) due.push(ev)
    }
    due.sort(compareEvents)
    const out = []
    for (const ev of due) {
      pending.delete(ev.id)
      delivered.add(ev.id)
      out.push({
        id: ev.id,
        at: ev.at,
        actor: ev.actor,
        payload: cloneJson(ev.payload, 'payload'),
      })
    }
    tick = to
    return out
  }

  function snapshot() {
    return snapshotState(tick, pending, delivered)
  }

  function restore(snapInput) {
    const snap = plain(snapInput, 'snapshot')
    if (snap.version !== 1) throw new RangeError('Unsupported snapshot version')
    const nextTick = nonNegInt(snap.tick, 'snapshot.tick')
    const nextDelivered = parseDelivered(snap.delivered, 'snapshot.delivered')
    const nextPending = parsePending(snap.pending, 'snapshot.pending', nextDelivered)
    for (const ev of nextPending.values()) {
      if (ev.at < nextTick) throw new RangeError('pending event.at must be >= tick')
    }
    tick = nextTick
    pending = nextPending
    delivered = nextDelivered
  }

  return {schedule, advance, snapshot, restore}
}

export default createSimulation
