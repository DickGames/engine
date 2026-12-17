// Optional standalone parallel system schedule: phased topo order, declared
// read/write conflicts serialize, bounded Promise concurrency (run may be
// worker-backed), abort/failure drain, results merged in system order.

const PHASE_IDX = {input: 0, simulation: 1, physics: 2, events: 3, presentation: 4}

function compareReady(a, b) {
  return a.phaseIdx - b.phaseIdx || a.index - b.index
}

function insertReady(ready, entry) {
  let i = 0
  while (i < ready.length && compareReady(ready[i], entry) <= 0) i++
  ready.splice(i, 0, entry)
}

function parseIds(value, label, id) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new TypeError('Expected ' + label + ' array for ' + id)
  const out = []
  for (const item of value) {
    if (typeof item !== 'string' || item === '') {
      throw new TypeError('Expected string ' + label + ' for ' + id)
    }
    if (!out.includes(item)) out.push(item)
  }
  return out
}

function conflicts(a, b) {
  for (const w of a.writes) {
    if (b.writes.includes(w) || b.reads.includes(w)) return true
  }
  for (const w of b.writes) {
    if (a.reads.includes(w)) return true
  }
  return false
}

export function createParallelSchedule(systems, {limit = Infinity} = {}) {
  if (!Array.isArray(systems)) throw new TypeError('Expected systems array')
  if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new RangeError('Expected a positive limit')
  }

  const entries = systems.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new TypeError('Expected system object')
    const {id, phase, after, run} = raw
    if (typeof id !== 'string' || id === '') throw new TypeError('Expected non-empty string id')
    if (!(phase in PHASE_IDX)) throw new RangeError('Invalid phase: ' + phase)
    if (typeof run !== 'function') throw new TypeError('Expected run function for ' + id)
    return {
      raw,
      id,
      deps: parseIds(after, 'after', id),
      reads: parseIds(raw.reads, 'reads', id),
      writes: parseIds(raw.writes, 'writes', id),
      run,
      index,
      phaseIdx: PHASE_IDX[phase],
    }
  })

  const byId = new Map()
  for (const e of entries) {
    if (byId.has(e.id)) throw new Error('Duplicate system id: ' + e.id)
    byId.set(e.id, e)
  }

  for (const e of entries) {
    for (const d of e.deps) {
      if (!byId.has(d)) throw new Error('Missing system: ' + d)
      const dep = byId.get(d)
      if (dep.phaseIdx > e.phaseIdx) {
        throw new Error('Phase inversion: ' + e.id + ' after ' + d)
      }
    }
  }

  const indeg = new Map(entries.map(e => [e.id, 0]))
  const outs = new Map(entries.map(e => [e.id, []]))
  for (const e of entries) {
    for (const d of e.deps) {
      outs.get(d).push(e.id)
      indeg.set(e.id, indeg.get(e.id) + 1)
    }
  }

  const ready = entries.filter(e => indeg.get(e.id) === 0).sort(compareReady)
  const order = []
  while (ready.length) {
    const cur = ready.shift()
    order.push(cur)
    for (const succId of outs.get(cur.id)) {
      const left = indeg.get(succId) - 1
      indeg.set(succId, left)
      if (left === 0) insertReady(ready, byId.get(succId))
    }
  }
  if (order.length !== entries.length) throw new Error('Cycle in system dependencies')

  for (let i = 0; i < order.length; i++) order[i].slot = i

  const orderIds = order.map(e => e.id)
  let disposed = false
  let stepping = false

  return {
    order: orderIds,
    async step(ctx, dt, {signal} = {}) {
      if (disposed) throw new Error('Schedule disposed')
      if (stepping) throw new Error('Schedule reentry')
      if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0) {
        throw new RangeError('Expected finite dt >= 0')
      }
      if (signal?.aborted) throw signal.reason ?? new Error('Aborted')

      stepping = true
      const results = new Array(order.length)
      const done = new Set()
      const running = new Map()
      const inflight = new Set()
      let failure = null
      let stopped = false

      const onAbort = () => {
        stopped = true
      }
      if (signal) signal.addEventListener('abort', onAbort)

      function canStart(e) {
        if (done.has(e.id) || running.has(e.id)) return false
        for (const d of e.deps) if (!done.has(d)) return false
        for (const other of running.values()) {
          if (conflicts(e, other)) return false
        }
        return true
      }

      function launch(e) {
        running.set(e.id, e)
        const job = Promise.resolve()
          .then(() => e.run(ctx, dt, signal))
          .then(
            value => {
              results[e.slot] = value
            },
            error => {
              if (failure == null) failure = error
              stopped = true
            },
          )
          .finally(() => {
            running.delete(e.id)
            done.add(e.id)
            inflight.delete(job)
          })
        inflight.add(job)
      }

      try {
        while (done.size < order.length) {
          if (!stopped && failure == null && !(signal && signal.aborted)) {
            for (const e of order) {
              if (running.size >= limit) break
              if (canStart(e)) launch(e)
            }
          } else {
            stopped = true
          }

          if (inflight.size === 0) break
          await Promise.race(inflight)
        }

        if (failure != null) throw failure
        if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
        return results
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort)
        stepping = false
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (let i = order.length - 1; i >= 0; i--) {
        const fn = order[i].raw.dispose
        if (typeof fn === 'function') fn.call(order[i].raw)
      }
    },
  }
}
