// Group slot queue + 2D formation anchors for Mauri 2D/3D. No imports.
// Usage:
//   const q = createQueue(4)
//   q.acquire({id:'squad', slots:2, now:0, leaseMs:1000})
//   q.tick(1001); q.release(token, 1001); q.snapshot(); q.restore(snap)
//   formationSlots([0,0], [0,1], 3, 2) // V behind leader

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const EPS = 1e-9

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(id, label) {
  if (typeof id !== 'string' || id === '') throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(id)) throw new Error('Unsafe ' + label + ' "' + id + '"')
  return id
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new TypeError('Expected finite ' + label)
  return n === 0 ? 0 : n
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

function copyPoint2(raw, label) {
  if (!Array.isArray(raw) || raw.length !== 2) {
    throw new TypeError(label + ' must be [x,y]')
  }
  return [finite(raw[0], label + '[0]'), finite(raw[1], label + '[1]')]
}

function horizontalBasis2(heading) {
  const hx = heading[0]
  const hy = heading[1]
  const len = Math.hypot(hx, hy)
  if (len <= EPS) throw new RangeError('heading must not be zero')
  const fx = hx / len
  const fy = hy / len
  return {forward: [fx, fy], right: [fy, -fx]}
}

function grantRow(token, id, slots, leaseUntil, seq) {
  return {token, id, slots, leaseUntil, seq}
}

function waiterRow(id, slots, enqueuedAt, waitUntil, leaseMs, seq) {
  return {id, slots, enqueuedAt, waitUntil, leaseMs, seq}
}

export function formationSlots(leader, heading, count, spacing) {
  const origin = copyPoint2(leader, 'leader')
  const dir = copyPoint2(heading, 'heading')
  const n = nonNegInt(count, 'count')
  const gap = finite(spacing, 'spacing')
  if (gap <= 0) throw new RangeError('spacing must be > 0')
  if (n === 0) return []
  const {forward, right} = horizontalBasis2(dir)
  const out = new Array(n)
  for (let i = 0; i < n; i++) {
    const pair = (i / 2 | 0) + 1
    const side = i % 2 === 0 ? -1 : 1
    const back = pair * gap
    const lateral = side * pair * gap
    out[i] = [
      origin[0] - forward[0] * back + right[0] * lateral,
      origin[1] - forward[1] * back + right[1] * lateral,
    ]
  }
  return out
}

export function createQueue(capacity) {
  const cap = posInt(capacity, 'capacity')
  let used = 0
  let nextSeq = 1
  const holds = new Map()
  const waiters = []

  function available() {
    return cap - used
  }

  function parseAcquire(input, allowWait) {
    const opts = plain(input, 'options')
    const id = keyName(opts.id, 'id')
    const slots = opts.slots === undefined ? 1 : posInt(opts.slots, 'slots')
    if (slots > cap) throw new RangeError('slots exceeds capacity')
    const now = finiteNonNeg(opts.now, 'now')
    const leaseMs = opts.leaseMs === undefined ? null : finiteNonNeg(opts.leaseMs, 'leaseMs')
    let waitUntil = null
    if (allowWait && opts.waitMs !== undefined) {
      const wm = finiteNonNeg(opts.waitMs, 'waitMs')
      waitUntil = wm === 0 ? now : now + wm
    }
    return {id, slots, now, waitUntil, leaseMs}
  }

  function removeHold(token) {
    const row = holds.get(token)
    if (!row) return null
    holds.delete(token)
    used -= row.slots
    return row
  }

  function addHold(id, slots, now, leaseMs) {
    const seq = nextSeq++
    const token = 'h' + seq
    const leaseUntil = leaseMs === null || leaseMs === 0 ? null : now + leaseMs
    const row = {id, slots, leaseUntil, seq}
    holds.set(token, row)
    used += slots
    return grantRow(token, id, slots, leaseUntil, seq)
  }

  function headTimedOut(now) {
    return waiters.length > 0 && waiters[0].waitUntil !== null && now >= waiters[0].waitUntil
  }

  function dropTimedOutWaiters(now) {
    const timedOut = []
    while (headTimedOut(now)) {
      const w = waiters.shift()
      timedOut.push({id: w.id, waiterSeq: w.seq})
    }
    return timedOut
  }

  function expireLeases(now) {
    const tokens = [...holds.keys()].sort((a, b) => holds.get(a).seq - holds.get(b).seq)
    const expired = []
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      const row = holds.get(token)
      if (!row || row.leaseUntil === null || now < row.leaseUntil) continue
      removeHold(token)
      expired.push({token, id: row.id, slots: row.slots})
    }
    return expired
  }

  function serveWaiters(now) {
    const granted = []
    dropTimedOutWaiters(now)
    while (waiters.length > 0) {
      const head = waiters[0]
      if (head.slots > available()) break
      waiters.shift()
      const g = addHold(head.id, head.slots, now, head.leaseMs)
      granted.push({...g, waiterSeq: head.seq})
    }
    return granted
  }

  function canTakeImmediately(slots) {
    return waiters.length === 0 && slots <= available()
  }

  function acquire(input) {
    const {id, slots, now, waitUntil, leaseMs} = parseAcquire(input, true)
    expireLeases(now)
    dropTimedOutWaiters(now)
    if (canTakeImmediately(slots)) {
      const g = addHold(id, slots, now, leaseMs)
      return {ok: true, token: g.token, slots: g.slots, leaseUntil: g.leaseUntil}
    }
    if (waitUntil !== null && now >= waitUntil) {
      return {ok: false, queued: false, reason: 'timeout'}
    }
    const seq = nextSeq++
    waiters.push(waiterRow(id, slots, now, waitUntil, leaseMs, seq))
    return {ok: false, queued: true, position: waiters.length - 1, waiterSeq: seq}
  }

  function tryAcquire(input) {
    const {id, slots, now, leaseMs} = parseAcquire(input, false)
    expireLeases(now)
    dropTimedOutWaiters(now)
    if (!canTakeImmediately(slots)) {
      return {
        ok: false,
        queued: waiters.length > 0,
        reason: waiters.length > 0 ? 'busy' : 'insufficient',
      }
    }
    const g = addHold(id, slots, now, leaseMs)
    return {ok: true, token: g.token, slots: g.slots, leaseUntil: g.leaseUntil}
  }

  function release(token, now) {
    const tok = keyName(token, 'token')
    const at = now === undefined ? 0 : finiteNonNeg(now, 'now')
    const row = removeHold(tok)
    if (!row) throw new RangeError('Unknown token "' + tok + '"')
    expireLeases(at)
    const granted = serveWaiters(at)
    return {token: tok, id: row.id, slots: row.slots, granted}
  }

  function cancel(waiterSeq) {
    const seq = posInt(waiterSeq, 'waiterSeq')
    const idx = waiters.findIndex((w) => w.seq === seq)
    if (idx < 0) return false
    waiters.splice(idx, 1)
    return true
  }

  function tick(now) {
    const at = finiteNonNeg(now, 'now')
    const expired = expireLeases(at)
    const timedOut = dropTimedOutWaiters(at)
    const granted = serveWaiters(at)
    return {expired, timedOut, granted}
  }

  function snapshot() {
    const holdList = [...holds.entries()]
      .map(([token, row]) => grantRow(token, row.id, row.slots, row.leaseUntil, row.seq))
      .sort((a, b) => a.seq - b.seq)
    const waiterList = waiters.map((w) =>
      waiterRow(w.id, w.slots, w.enqueuedAt, w.waitUntil, w.leaseMs, w.seq),
    )
    return {
      capacity: cap,
      used,
      nextSeq,
      holds: holdList,
      waiters: waiterList,
    }
  }

  function restore(raw) {
    plain(raw, 'snapshot')
    const nextCap = posInt(raw.capacity, 'snapshot.capacity')
    if (nextCap !== cap) throw new RangeError('snapshot capacity mismatch')
    const nextUsed = nonNegInt(raw.used, 'snapshot.used')
    const nextNext = posInt(raw.nextSeq, 'snapshot.nextSeq')
    if (!Array.isArray(raw.holds)) throw new TypeError('snapshot.holds must be an array')
    if (!Array.isArray(raw.waiters)) throw new TypeError('snapshot.waiters must be an array')

    holds.clear()
    waiters.length = 0
    used = 0
    nextSeq = nextNext

    const holdRows = []
    for (let i = 0; i < raw.holds.length; i++) {
      const h = plain(raw.holds[i], 'snapshot.holds[' + i + ']')
      const token = keyName(h.token, 'snapshot.holds[' + i + '].token')
      const id = keyName(h.id, 'snapshot.holds[' + i + '].id')
      const slots = posInt(h.slots, 'snapshot.holds[' + i + '].slots')
      const seq = posInt(h.seq, 'snapshot.holds[' + i + '].seq')
      let leaseUntil = null
      if (h.leaseUntil !== null && h.leaseUntil !== undefined) {
        leaseUntil = finiteNonNeg(h.leaseUntil, 'snapshot.holds[' + i + '].leaseUntil')
      }
      holdRows.push({token, id, slots, leaseUntil, seq})
    }
    holdRows.sort((a, b) => a.seq - b.seq)
    for (let i = 1; i < holdRows.length; i++) {
      if (holdRows[i].seq === holdRows[i - 1].seq) {
        throw new RangeError('duplicate hold seq in snapshot')
      }
    }
    let sum = 0
    for (let i = 0; i < holdRows.length; i++) {
      const row = holdRows[i]
      if (holds.has(row.token)) throw new RangeError('duplicate hold token in snapshot')
      holds.set(row.token, {id: row.id, slots: row.slots, leaseUntil: row.leaseUntil, seq: row.seq})
      sum += row.slots
    }
    if (sum !== nextUsed) throw new RangeError('snapshot.used does not match holds')
    if (sum > cap) throw new RangeError('snapshot holds exceed capacity')
    used = sum

    const waiterRows = []
    for (let i = 0; i < raw.waiters.length; i++) {
      const w = plain(raw.waiters[i], 'snapshot.waiters[' + i + ']')
      const id = keyName(w.id, 'snapshot.waiters[' + i + '].id')
      const slots = posInt(w.slots, 'snapshot.waiters[' + i + '].slots')
      const enqueuedAt = finiteNonNeg(w.enqueuedAt, 'snapshot.waiters[' + i + '].enqueuedAt')
      const seq = posInt(w.seq, 'snapshot.waiters[' + i + '].seq')
      let waitUntil = null
      if (w.waitUntil !== null && w.waitUntil !== undefined) {
        waitUntil = finiteNonNeg(w.waitUntil, 'snapshot.waiters[' + i + '].waitUntil')
      }
      let leaseMs = null
      if (w.leaseMs !== null && w.leaseMs !== undefined) {
        leaseMs = finiteNonNeg(w.leaseMs, 'snapshot.waiters[' + i + '].leaseMs')
      }
      waiterRows.push(waiterRow(id, slots, enqueuedAt, waitUntil, leaseMs, seq))
    }
    const seenWait = new Set()
    for (let i = 0; i < waiterRows.length; i++) {
      const seq = waiterRows[i].seq
      if (seenWait.has(seq)) throw new RangeError('duplicate waiter seq in snapshot')
      seenWait.add(seq)
      waiters.push(waiterRows[i])
    }

    return snapshot()
  }

  return {
    capacity: () => cap,
    used: () => used,
    available,
    acquire,
    tryAcquire,
    release,
    cancel,
    tick,
    snapshot,
    restore,
  }
}

export default createQueue