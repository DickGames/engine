// Optional CPU diagnostics: ring of per-tick timings, counters, owner bytes, and hash.
// No imports. Tools stay out of the ordinary client.

export function createTrace({
  capacity = 300,
  clock = () => performance.now(),
} = {}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError('Expected a positive capacity')
  if (typeof clock !== 'function') throw new TypeError('Expected clock function')

  const ring = new Array(capacity)
  let size = 0
  let next = 0
  let open = false
  let tick = 0
  let timings = Object.create(null)
  let counts = Object.create(null)
  const live = new Map()

  function cloneOwners() {
    const out = Object.create(null)
    for (const [owner, bytes] of live) out[owner] = bytes
    return out
  }

  function cloneBag(src) {
    const out = Object.create(null)
    for (const key of Object.keys(src)) out[key] = src[key]
    return out
  }

  function begin(nextTick) {
    if (!Number.isSafeInteger(nextTick))
      throw new TypeError('Expected integer tick')
    open = true
    tick = nextTick
    timings = Object.create(null)
    counts = Object.create(null)
  }

  function measure(label, fn) {
    if (!open) throw new Error('Trace tick not begun')
    if (typeof label !== 'string' || !label)
      throw new TypeError('Expected non-empty label')
    if (typeof fn !== 'function') throw new TypeError('Expected function')
    const t0 = clock()
    try {
      return fn()
    } finally {
      timings[label] = (timings[label] ?? 0) + (clock() - t0)
    }
  }

  function count(label, n = 1) {
    if (!open) throw new Error('Trace tick not begun')
    if (typeof label !== 'string' || !label)
      throw new TypeError('Expected non-empty label')
    if (!Number.isFinite(n)) throw new TypeError('Expected finite count')
    counts[label] = (counts[label] ?? 0) + n
  }

  function allocate(owner, bytes) {
    if (typeof owner !== 'string' || !owner)
      throw new TypeError('Expected non-empty owner')
    if (!Number.isFinite(bytes) || bytes < 0)
      throw new RangeError('Expected non-negative bytes')
    live.set(owner, (live.get(owner) ?? 0) + bytes)
    let held = true
    return () => {
      if (!held) return
      held = false
      const cur = live.get(owner) ?? 0
      const nextBytes = cur - bytes
      if (nextBytes <= 0) live.delete(owner)
      else live.set(owner, nextBytes)
    }
  }

  function end(hash) {
    if (!open) throw new Error('Trace tick not begun')
    open = false
    ring[next] = {
      tick,
      hash,
      owners: cloneOwners(),
      counts: cloneBag(counts),
      timings: cloneBag(timings),
    }
    next = (next + 1) % capacity
    if (size < capacity) size++
  }

  function snapshot() {
    const out = new Array(size)
    const start = size < capacity ? 0 : next
    for (let i = 0; i < size; i++) {
      const entry = ring[(start + i) % capacity]
      out[i] = {
        tick: entry.tick,
        hash: entry.hash,
        owners: cloneBag(entry.owners),
        counts: cloneBag(entry.counts),
        timings: cloneBag(entry.timings),
      }
    }
    return out
  }

  function owners() {
    return cloneOwners()
  }

  return {begin, measure, count, allocate, end, snapshot, owners}
}

/** Compare [{tick,hash}] series; null if equal. Missing side is undefined. */
export function firstDivergence(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual))
    throw new TypeError('Expected arrays')
  const n = Math.max(expected.length, actual.length)
  for (let i = 0; i < n; i++) {
    const e = expected[i]
    const a = actual[i]
    if (e == null || a == null) {
      const side = e ?? a
      return {
        tick: side?.tick,
        expected: e == null ? undefined : e.hash,
        actual: a == null ? undefined : a.hash,
      }
    }
    if (e.tick !== a.tick || e.hash !== a.hash)
      return {tick: e.tick, expected: e.hash, actual: a.hash}
  }
  return null
}
