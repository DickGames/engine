// Stage-3 asset cache: byte cap, refcounts, scoped load sets, deduped inflight,
// abandon on level unload, retry, stale completion handling. Optional external
// resource handles (object URL / ImageBitmap / audio) release exactly once on
// final eviction, dispose, or abandoned late arrival. No imports.

const externalHandles = new WeakSet()

export class AssetAbandonedError extends Error {
  constructor(key) {
    super('Asset load abandoned: ' + key)
    this.name = 'AssetAbandonedError'
    this.key = key
  }
}

export class AssetDisposedError extends Error {
  constructor() {
    super('Asset cache disposed')
    this.name = 'AssetDisposedError'
  }
}

function defaultCreateObjectURL(blob) {
  const create = globalThis.URL?.createObjectURL
  if (typeof create !== 'function')
    throw new TypeError('Expected createObjectURL')
  return create.call(globalThis.URL, blob)
}

function defaultRevokeObjectURL(url) {
  const revoke = globalThis.URL?.revokeObjectURL
  if (typeof revoke === 'function') revoke.call(globalThis.URL, url)
}

function releaseAudio(audio, objectUrl) {
  if (audio == null || typeof audio !== 'object') return
  try {
    audio.pause?.()
  } catch {
    /* ignore pause failures during teardown */
  }
  if (objectUrl != null && audio.src === objectUrl) {
    try {
      audio.removeAttribute?.('src')
      if ('src' in audio) audio.src = ''
    } catch {
      /* ignore src detach failures */
    }
  }
  try {
    audio.close?.()
  } catch {
    /* ignore close failures */
  }
}

/** Opt-in handle for blob object URLs, ImageBitmap, and audio resources. */
export function createExternalResource({
  blob = null,
  bitmap = null,
  audio = null,
  url = null,
  bytes = null,
  createObjectURL = null,
  revokeObjectURL = null,
} = {}) {
  if (blob == null && bitmap == null && audio == null && url == null)
    throw new TypeError('Expected blob, bitmap, audio, or url')

  let objectUrl = url
  if (objectUrl == null && blob != null) {
    const create = createObjectURL ?? defaultCreateObjectURL
    if (typeof create !== 'function')
      throw new TypeError('Expected createObjectURL')
    objectUrl = create(blob)
  }
  if (objectUrl != null && typeof objectUrl !== 'string')
    throw new TypeError('Expected object URL string')

  const revoke = revokeObjectURL ?? defaultRevokeObjectURL
  if (objectUrl != null && typeof revoke !== 'function')
    throw new TypeError('Expected revokeObjectURL')

  let size = bytes
  if (size == null && blob != null && Number.isFinite(blob.size)) size = blob.size
  if (size == null) size = 0
  if (!Number.isFinite(size) || size < 0)
    throw new RangeError('Invalid external resource byte size')

  let live = true

  const handle = {
    get blob() { return blob },
    get bitmap() { return bitmap },
    get audio() { return audio },
    get url() { return objectUrl },
    get bytes() { return size },
    get released() { return !live },
    release() {
      if (!live) return
      live = false
      if (objectUrl != null) revoke(objectUrl)
      try {
        bitmap?.close?.()
      } catch {
        /* ignore bitmap close failures */
      }
      releaseAudio(audio, objectUrl)
    },
  }
  externalHandles.add(handle)
  return handle
}

export function createAssetCache({
  byteLimit = Infinity,
  bytes = () => 1,
  load,
  dispose,
  onError,
  retryMs = 1000,
  clock = () => Date.now(),
} = {}) {
  if (typeof load !== 'function') throw new TypeError('Expected load function')
  if (!(byteLimit >= 0) || !(retryMs >= 0))
    throw new RangeError('Invalid resource limits')

  const resident = new Map()
  const inflight = new Map()
  const retry = new Map()
  let cacheDisposed = false
  let usedBytes = 0

  function disposeValue(key, value) {
    try {
      dispose?.(key, value)
    } finally {
      if (externalHandles.has(value)) value.release()
    }
  }

  function stats() {
    return {
      bytes: usedBytes,
      resident: resident.size,
      inflight: inflight.size,
      byteLimit,
    }
  }

  function assertActive() {
    if (cacheDisposed) throw new AssetDisposedError()
  }

  function entryBytes(key, value) {
    const size = bytes(key, value)
    if (!Number.isFinite(size) || size < 0)
      throw new RangeError('Invalid asset byte size')
    return size
  }

  function dropResident(key, entry) {
    if (!resident.delete(key)) return
    usedBytes -= entry.bytes
    disposeValue(key, entry.value)
  }

  function evictIdle(need = 0) {
    if (usedBytes + need <= byteLimit) return true
    const idle = []
    for (const [key, entry] of resident) {
      if (entry.refs <= 0) idle.push([key, entry])
    }
    idle.sort((a, b) => a[1].last - b[1].last)
    for (const [key, entry] of idle) {
      dropResident(key, entry)
      if (usedBytes + need <= byteLimit) return true
    }
    return usedBytes + need <= byteLimit
  }

  function acquire(key, scope, value, size) {
    let entry = resident.get(key)
    if (!entry) {
      if (!evictIdle(size)) throw new RangeError('Asset cache byte limit exceeded')
      entry = {value, bytes: size, refs: 0, last: clock()}
      resident.set(key, entry)
      usedBytes += size
    }
    entry.refs++
    entry.last = clock()
    scope.holds.set(key, (scope.holds.get(key) ?? 0) + 1)
    return entry.value
  }

  function releaseKey(scope, key) {
    const held = scope.holds.get(key)
    if (!held) return
    if (held === 1) scope.holds.delete(key)
    else scope.holds.set(key, held - 1)
    const entry = resident.get(key)
    if (!entry) return
    entry.refs--
    if (entry.refs <= 0) {
      entry.last = clock()
      evictIdle()
    }
  }

  function settleWaiters(waiters, settle) {
    if (!waiters) return
    for (const waiter of waiters) settle(waiter)
  }

  function completeJob(key, job, value) {
    if (inflight.get(key) !== job) {
      disposeValue(key, value)
      return
    }
    let size
    try {
      size = entryBytes(key, value)
    } catch (error) {
      disposeValue(key, value)
      failJob(key, job, error)
      return
    }
    inflight.delete(key)
    retry.delete(key)
    const waiters = job.waiters
    job.waiters = null
    job.controller = null
    let kept = false
    settleWaiters(waiters, waiter => {
      const scope = waiter.scope
      if (scope.abandoned || cacheDisposed) {
        waiter.reject(scope.abandoned
          ? new AssetAbandonedError(key)
          : new AssetDisposedError())
        return
      }
      try {
        const installed = acquire(key, scope, value, size)
        waiter.resolve(installed)
        kept = true
      } catch (error) {
        waiter.reject(error)
      }
    })
    if (!kept) disposeValue(key, value)
  }

  function failJob(key, job, error) {
    if (inflight.get(key) !== job) return
    inflight.delete(key)
    job.controller?.abort()
    job.controller = null
    const waiters = job.waiters
    job.waiters = null
    settleWaiters(waiters, waiter => {
      if (waiter.scope.abandoned)
        waiter.reject(new AssetAbandonedError(key))
      else
        waiter.reject(error)
    })
    retry.set(key, clock() + retryMs)
    onError?.(key, error)
  }

  function rejectAbandoned(key, job) {
    if (inflight.get(key) !== job) return
    inflight.delete(key)
    const waiters = job.waiters
    job.waiters = null
    job.controller = null
    settleWaiters(waiters, waiter => {
      waiter.reject(new AssetAbandonedError(key))
    })
  }

  function beginLoad(key, scope) {
    const due = retry.get(key)
    if (due != null && due > clock())
      return Promise.reject(new Error('Asset load cooling down'))
    let job = inflight.get(key)
    if (job) {
      return new Promise((resolve, reject) => {
        job.waiters.push({scope, resolve, reject})
      })
    }
    const controller = new AbortController()
    job = {controller, waiters: [], attempt: 0}
    const promise = new Promise((resolve, reject) => {
      job.waiters.push({scope, resolve, reject})
    })
    inflight.set(key, job)
    let loading
    try {
      loading = load(key, controller.signal, ++job.attempt)
    } catch (error) {
      Promise.resolve().then(() => failJob(key, job, error))
      return promise
    }
    Promise.resolve(loading)
      .then(value => completeJob(key, job, value))
      .catch(error => {
        if (inflight.get(key) !== job) return
        if (controller.signal.aborted) {
          rejectAbandoned(key, job)
          return
        }
        failJob(key, job, error)
      })
    return promise
  }

  function scope() {
    assertActive()
    const holds = new Map()
    const scopeState = {holds, abandoned: false}

    function assertScope() {
      assertActive()
      if (scopeState.abandoned) throw new AssetAbandonedError('scope')
    }

    return {
      get abandoned() { return scopeState.abandoned },

      load(key) {
        assertScope()
        const entry = resident.get(key)
        if (entry) {
          acquire(key, scopeState, entry.value, entry.bytes)
          return Promise.resolve(entry.value)
        }
        return beginLoad(key, scopeState)
      },

      retain(key) {
        assertScope()
        const entry = resident.get(key)
        if (!entry) throw new Error('Asset not resident: ' + key)
        acquire(key, scopeState, entry.value, entry.bytes)
        return entry.value
      },

      release(key) {
        if (scopeState.abandoned) return
        releaseKey(scopeState, key)
      },

      unload() {
        if (scopeState.abandoned) return
        scopeState.abandoned = true
        for (const key of [...scopeState.holds.keys()]) {
          while (scopeState.holds.get(key)) releaseKey(scopeState, key)
        }
        for (const [key, job] of inflight) {
          if (!job.waiters) continue
          const kept = []
          for (const waiter of job.waiters) {
            if (waiter.scope !== scopeState) {
              kept.push(waiter)
              continue
            }
            waiter.reject(new AssetAbandonedError(key))
          }
          job.waiters = kept
          if (kept.length === 0 && !(resident.get(key)?.refs > 0)) {
            if (inflight.get(key) === job) inflight.delete(key)
            job.waiters = null
            job.controller?.abort()
            job.controller = null
          }
        }
      },
    }
  }

  return {
    scope,
    get stats() { return stats() },

    dispose() {
      if (cacheDisposed) return
      cacheDisposed = true
      for (const [, job] of inflight) {
        job.controller?.abort()
        settleWaiters(job.waiters, waiter => {
          waiter.reject?.(new AssetDisposedError())
        })
        job.waiters = null
      }
      inflight.clear()
      retry.clear()
      for (const [key, entry] of resident) dropResident(key, entry)
      resident.clear()
    },
  }
}
