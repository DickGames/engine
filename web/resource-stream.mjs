// Supply highest-priority keys first each frame. Reserve the entire working
// set before keeping idle residents. Only install on the caller's frame,
// and count decoded data awaiting installation against the concurrency cap.
export function resourceStream({
  load, install, unload, discard, claim, onError, cost = () => 1, budget = Infinity,
  externalResidency = false, idleMs = 0, retryMs = 1000, timeoutMs = 45000, limit = 2, installs = 1,
  clock = () => performance.now()
}) {
  if (!(budget >= 0 && idleMs >= 0 && retryMs >= 0 && timeoutMs >= 0) ||
      ![limit, installs].every(n => Number.isInteger(n) && n > 0))
    throw new RangeError('Invalid resource limits')
  const resident = new Map(), pending = new Map(), retry = new Map()
  let disposed = false

  function forget(key) {
    retry.delete(key)
    const job = pending.get(key)
    if (job) {
      pending.delete(key)
      clearTimeout(job.timer)
      job.controller.abort()
      if (job.ready) discard?.(key,job.value)
    }
    if (resident.delete(key)) unload?.(key)
  }

  function fail(key, job, error) {
    if (pending.get(key) !== job) return
    forget(key)
    retry.set(key, clock() + retryMs)
    onError?.(key, error)
  }

  async function start(key) {
    const controller = new AbortController()
    const job = {controller, ready:false}
    pending.set(key, job)
    if (timeoutMs) job.timer = setTimeout(() => fail(key, job, Error('Resource timed out')), timeoutMs)
    try {
      const value = await load(key, controller.signal)
      if (pending.get(key) !== job) { discard?.(key,value); return }
      clearTimeout(job.timer)
      job.value = value
      job.ready = true
    } catch (error) {
      fail(key, job, error)
    }
  }

  function update(keys, now = clock(), urgent) {
    if (disposed) return
    // A native pager may evict and request the same key between two frames.
    // Its request list already excludes everything it still owns.
    if (externalResidency) resident.clear()
    const wanted = new Map()
    let reserved = 0
    const ordered = urgent?.size ? new Set(keys) : keys
    const priority = urgent?.size ? [...urgent].filter(k=>ordered.has(k)) : []
    for (const key of priority.length ? [...priority,...ordered] : ordered) {
      if (wanted.has(key)) continue
      const size = cost(key)
      if (!Number.isFinite(size) || size < 0) throw new RangeError('Invalid resource cost')
      if (reserved + size > budget) continue
      wanted.set(key, size)
      reserved += size
    }
    for (const key of pending.keys()) if (!wanted.has(key)) forget(key)
    for (const key of retry.keys()) if (!wanted.has(key)) retry.delete(key)
    const idle = []
    for (const [key, entry] of resident) {
      if (wanted.has(key)) entry.last = now
      else idle.push([key, entry])
    }
    idle.sort((a,b) => b[1].last - a[1].last)
    for (const [key, {size,last}] of idle) {
      if (!idleMs || now - last > idleMs || reserved + size > budget) forget(key)
      else reserved += size
    }

    let remaining = installs
    for (const [key, size] of wanted) {
      const job = pending.get(key)
      if (!job?.ready) continue
      if (claim && !claim()) break
      try {
        // A rejected install may become possible after another page is evicted.
        const accepted = install(key, job.value) !== false
        if (pending.get(key) === job) {
          pending.delete(key)
          if (accepted) resident.set(key, {size,last:now})
          else { discard?.(key,job.value); retry.set(key, clock() + retryMs) }
        }
      } catch (error) {
        fail(key, job, error)
      }
      if (!--remaining) break
    }
    // Reserve transfer slots for missing support before speculative work.
    // Keep already running support even if the prediction order changes.
    let missing = 0
    for (const key of priority) {
      if (wanted.has(key) && !resident.has(key) && !pending.has(key) && !(retry.get(key)>now)) missing++
    }
    let reclaim = Math.max(0, Math.min(limit,missing) - (limit-pending.size))
    if (reclaim) for (const key of [...pending.keys()].reverse()) {
      if (!urgent.has(key)) {
        forget(key)
        if (!--reclaim) break
      }
    }
    for (const key of wanted.keys()) {
      if (disposed || pending.size >= limit) break
      if (resident.has(key) || pending.has(key) || retry.get(key) > now) continue
      retry.delete(key)
      start(key)
    }
  }

  function dispose() {
    disposed = true
    for (const key of pending.keys()) forget(key)
    for (const key of resident.keys()) forget(key)
    retry.clear()
  }

  return {
    update, forget, dispose,
    get stats() {
      let cost = 0
      for (const entry of resident.values()) cost += entry.size
      return {cost, resident:resident.size, pending:pending.size}
    }
  }
}
