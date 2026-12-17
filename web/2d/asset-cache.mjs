// Optional hot-reload resource pool: async loader, retain/release handles,
// revision guards, preload transaction rollback, idle eviction. No imports.

export class AssetDisposedError extends Error {
  constructor() {
    super('Asset cache disposed')
    this.name = 'AssetDisposedError'
  }
}

export class AssetStaleError extends Error {
  constructor(key) {
    super('Stale asset revision: ' + key)
    this.name = 'AssetStaleError'
    this.key = key
  }
}

export function createAssetCache({
  load,
  dispose,
  bytes = () => 1,
  byteLimit = Infinity,
  clock = () => Date.now(),
} = {}) {
  if (typeof load !== 'function') throw new TypeError('Expected load function')
  if (!(byteLimit >= 0)) throw new RangeError('Invalid resource limits')

  // key -> { current, seq, versions: Map<rev, {value, bytes, refs, last}>, job }
  const entries = new Map()
  let usedBytes = 0
  let cacheDisposed = false

  function assertActive() {
    if (cacheDisposed) throw new AssetDisposedError()
  }

  function sizeOf(key, value) {
    const n = bytes(key, value)
    if (!Number.isFinite(n) || n < 0) throw new RangeError('Invalid asset byte size')
    return n
  }

  function dropVersion(key, entry, rev, ver) {
    if (!entry.versions.delete(rev)) return
    usedBytes -= ver.bytes
    if (entry.current === rev) entry.current = null
    dispose?.(key, ver.value)
  }

  function evictIdle(need = 0) {
    if (usedBytes + need <= byteLimit) return true
    const idle = []
    for (const [key, entry] of entries) {
      for (const [rev, ver] of entry.versions) {
        if (ver.refs <= 0) idle.push([key, entry, rev, ver])
      }
    }
    idle.sort((a, b) => a[3].last - b[3].last)
    for (const [key, entry, rev, ver] of idle) {
      dropVersion(key, entry, rev, ver)
      if (entry.versions.size === 0 && !entry.job) entries.delete(key)
      if (usedBytes + need <= byteLimit) return true
    }
    return usedBytes + need <= byteLimit
  }

  function ensureEntry(key) {
    let entry = entries.get(key)
    if (!entry) {
      entry = {current: null, seq: 0, versions: new Map(), job: null}
      entries.set(key, entry)
    }
    return entry
  }

  function nextRev(entry) {
    return ++entry.seq
  }

  function install(key, entry, rev, value, {refs = 0} = {}) {
    const size = sizeOf(key, value)
    if (!evictIdle(size)) {
      dispose?.(key, value)
      throw new RangeError('Asset cache byte limit exceeded')
    }
    const ver = {value, bytes: size, refs, last: clock()}
    entry.versions.set(rev, ver)
    entry.current = rev
    usedBytes += size
    return ver
  }

  function makeHandle(key, rev, ver) {
    let live = true
    return {
      key,
      value: ver.value,
      revision: rev,
      release() {
        if (!live) return
        live = false
        ver.refs--
        ver.last = clock()
        if (ver.refs > 0) return
        const entry = entries.get(key)
        if (!entry || entry.versions.get(rev) !== ver) return
        if (entry.current === rev) {
          evictIdle()
          return
        }
        dropVersion(key, entry, rev, ver)
        if (entry.versions.size === 0 && !entry.job) entries.delete(key)
      },
    }
  }

  function beginLoad(key, entry, rev) {
    if (entry.job && entry.job.revision === rev) return entry.job.promise
    entry.job?.controller.abort()
    const controller = new AbortController()
    const job = {revision: rev, controller, promise: null}
    // Invoke load synchronously so callers can observe in-flight work
    // (gates, abort controllers) before the next microtask.
    let started
    try {
      started = load(key, controller.signal, rev)
    } catch (error) {
      const failed = Promise.reject(error)
      failed.catch(() => {})
      return failed
    }
    const promise = Promise.resolve(started).then(value => {
      if (cacheDisposed || entry.job !== job || controller.signal.aborted) {
        dispose?.(key, value)
        if (cacheDisposed) throw new AssetDisposedError()
        throw new AssetStaleError(key)
      }
      entry.job = null
      if (entry.versions.has(rev)) return entry.versions.get(rev)
      return install(key, entry, rev, value)
    }, error => {
      if (entry.job === job) entry.job = null
      if (cacheDisposed) throw new AssetDisposedError()
      throw error
    })
    job.promise = promise
    entry.job = job
    return promise
  }

  async function retain(key) {
    assertActive()
    const entry = ensureEntry(key)
    if (entry.current != null) {
      const ver = entry.versions.get(entry.current)
      ver.refs++
      ver.last = clock()
      return makeHandle(key, entry.current, ver)
    }
    const rev = entry.job?.revision ?? nextRev(entry)
    const ver = await beginLoad(key, entry, rev)
    assertActive()
    if (entry.current !== rev || entry.versions.get(rev) !== ver)
      throw new AssetStaleError(key)
    ver.refs++
    ver.last = clock()
    return makeHandle(key, rev, ver)
  }

  async function reload(key) {
    assertActive()
    const entry = ensureEntry(key)
    const rev = nextRev(entry)
    const ver = await beginLoad(key, entry, rev)
    assertActive()
    if (entry.current !== rev || entry.versions.get(rev) !== ver)
      throw new AssetStaleError(key)
    for (const [oldRev, oldVer] of [...entry.versions]) {
      if (oldRev !== rev && oldVer.refs <= 0) dropVersion(key, entry, oldRev, oldVer)
    }
    return {key, value: ver.value, revision: rev}
  }

  function preload(keys) {
    assertActive()
    if (!Array.isArray(keys)) throw new TypeError('Expected key array')
    const owned = []
    let settled = false
    let rolled = false

    const promise = (async () => {
      const out = []
      for (const key of keys) {
        if (rolled || cacheDisposed) throw rolled ? new Error('Preload rolled back') : new AssetDisposedError()
        const entry = ensureEntry(key)
        if (entry.current != null) {
          out.push(entry.versions.get(entry.current).value)
          continue
        }
        const rev = entry.job?.revision ?? nextRev(entry)
        const ver = await beginLoad(key, entry, rev)
        if (rolled || cacheDisposed) {
          if (entry.versions.get(rev) === ver && ver.refs <= 0)
            dropVersion(key, entry, rev, ver)
          throw rolled ? new Error('Preload rolled back') : new AssetDisposedError()
        }
        owned.push([key, rev, ver])
        out.push(ver.value)
      }
      settled = true
      return out
    })()

    return {
      ready: promise,
      then: (onFulfilled, onRejected) => promise.then(onFulfilled, onRejected),
      commit() {
        if (rolled) throw new Error('Preload rolled back')
        return promise
      },
      async rollback() {
        if (rolled) return
        rolled = true
        for (const key of keys) entries.get(key)?.job?.controller.abort()
        try {
          await promise
        } catch {
          /* ignore load/abort failures during rollback */
        }
        for (const [key, rev, ver] of owned) {
          if (ver.refs > 0) continue
          const entry = entries.get(key)
          if (entry?.versions.get(rev) === ver) {
            dropVersion(key, entry, rev, ver)
            if (entry.versions.size === 0 && !entry.job) entries.delete(key)
          }
        }
        owned.length = 0
      },
      get rolledBack() {
        return rolled
      },
      get settled() {
        return settled
      },
    }
  }

  return {
    retain,
    reload,
    preload,
    get(key) {
      const entry = entries.get(key)
      if (!entry || entry.current == null) return undefined
      return entry.versions.get(entry.current).value
    },
    revision(key) {
      return entries.get(key)?.current ?? 0
    },
    get stats() {
      let resident = 0
      let inflight = 0
      for (const entry of entries.values()) {
        resident += entry.versions.size
        if (entry.job) inflight++
      }
      return {bytes: usedBytes, resident, inflight, byteLimit}
    },
    dispose() {
      if (cacheDisposed) return
      cacheDisposed = true
      for (const [key, entry] of entries) {
        entry.job?.controller.abort()
        entry.job = null
        for (const [rev, ver] of [...entry.versions]) dropVersion(key, entry, rev, ver)
      }
      entries.clear()
      usedBytes = 0
    },
  }
}

export default createAssetCache
