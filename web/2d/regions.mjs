// Optional standalone tile world streaming: square focus, bounded concurrent
// loads, request dedup, generation-guarded install, keep old until success.

function cellKey(x, y) {
  return x + ',' + y
}

export function createRegions({load, release, limit = 16} = {}) {
  if (typeof load !== 'function') throw new TypeError('Expected load function')
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError('Expected a positive limit')

  const values = new Map()
  const coords = new Map()
  const inflight = new Map()
  let wanted = new Set()
  let generation = 0
  let running = 0
  const waiters = []
  let disposed = false

  function drop(key) {
    const value = values.get(key)
    if (!values.delete(key)) return
    coords.delete(key)
    if (value !== undefined && typeof release === 'function') release(value)
  }

  function waitSlot(signal) {
    if (signal.aborted)
      return Promise.reject(signal.reason ?? new Error('Aborted'))
    return new Promise((resolve, reject) => {
      const entry = {
        grant() {
          detach()
          if (disposed || signal.aborted) {
            reject(signal.reason ?? new Error('Aborted'))
            return
          }
          running++
          resolve()
        },
        cancel() {
          detach()
          reject(signal.reason ?? new Error('Aborted'))
        },
      }
      function detach() {
        signal.removeEventListener('abort', entry.cancel)
        const i = waiters.indexOf(entry)
        if (i >= 0) waiters.splice(i, 1)
      }
      waiters.push(entry)
      signal.addEventListener('abort', entry.cancel)
    })
  }

  function freeSlot() {
    running--
    const next = waiters.shift()
    if (next) next.grant()
  }

  function ensure(x, y, key) {
    if (values.has(key)) return Promise.resolve(values.get(key))
    let job = inflight.get(key)
    if (job) return job.promise

    const controller = new AbortController()
    const promise = (async () => {
      let held = false
      let value
      try {
        // Take under-limit slots synchronously so load() runs in this turn
        // (tests assert gates/active before a microtask flush).
        if (controller.signal.aborted)
          throw controller.signal.reason ?? new Error('Aborted')
        if (running < limit) running++
        else await waitSlot(controller.signal)
        held = true
        if (inflight.get(key) !== job || disposed || !wanted.has(key))
          throw controller.signal.reason ?? new Error('Aborted')
        value = await load(x, y, controller.signal)
      } catch (error) {
        if (inflight.get(key) === job) inflight.delete(key)
        throw error
      } finally {
        if (held) freeSlot()
      }
      if (inflight.get(key) !== job || disposed || !wanted.has(key)) {
        if (value !== undefined && typeof release === 'function') release(value)
        if (inflight.get(key) === job) inflight.delete(key)
        return value
      }
      values.set(key, value)
      coords.set(key, [x, y])
      inflight.delete(key)
      return value
    })()

    job = {controller, promise}
    inflight.set(key, job)
    return promise
  }

  function abortUnwanted() {
    for (const [key, job] of [...inflight]) {
      if (wanted.has(key)) continue
      inflight.delete(key)
      try {
        job.controller.abort()
      } catch {
        /* ignore */
      }
    }
  }

  return {
    async focus(cx, cy, radius) {
      if (disposed) throw new Error('Regions disposed')
      if (![cx, cy, radius].every(Number.isSafeInteger) || radius < 0)
        throw new RangeError('Expected integer focus')

      const gen = ++generation
      const next = new Set()
      const cells = []
      for (let y = cy - radius; y <= cy + radius; y++) {
        for (let x = cx - radius; x <= cx + radius; x++) {
          const key = cellKey(x, y)
          next.add(key)
          cells.push([x, y, key])
        }
      }
      wanted = next
      abortUnwanted()

      const pending = []
      for (const [x, y, key] of cells) {
        if (!values.has(key)) pending.push(ensure(x, y, key))
      }

      try {
        await Promise.all(pending)
      } catch (error) {
        if (gen !== generation || disposed) return
        throw error
      }
      if (gen !== generation || disposed) return

      for (const key of [...values.keys()]) {
        if (!wanted.has(key)) drop(key)
      }
    },

    get(x, y) {
      return values.get(cellKey(x, y))
    },

    keys() {
      return [...coords.values()]
    },

    dispose() {
      if (disposed) return
      disposed = true
      generation++
      wanted = new Set()
      for (const job of inflight.values()) {
        try {
          job.controller.abort()
        } catch {
          /* ignore */
        }
      }
      inflight.clear()
      const queued = waiters.splice(0, waiters.length)
      for (const entry of queued) entry.cancel()
      for (const key of [...values.keys()]) drop(key)
    },
  }
}

export default createRegions
