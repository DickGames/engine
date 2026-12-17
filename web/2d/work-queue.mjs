// Optional worker job queue: one inflight transfer, bounded outstanding,
// revision invalidation, and dispose on crash. No SharedArrayBuffer.

export function createWorkQueue(worker, {limit = 4} = {}) {
  if (worker == null || typeof worker.postMessage !== 'function')
    throw new TypeError('Expected a worker')
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError('Expected a positive limit')

  let nextId = 0
  let minRevision = -Infinity
  let disposed = false
  let active = null
  const waiting = []

  function staleError() {
    return new Error('Stale work revision')
  }

  function rejectJob(job, error) {
    if (job.settled) return
    job.settled = true
    job.reject(error)
  }

  function rejectAll(error) {
    if (active) {
      rejectJob(active, error)
      active = null
    }
    for (const job of waiting) rejectJob(job, error)
    waiting.length = 0
  }

  function detach() {
    worker.onmessage = null
    worker.onerror = null
    worker.onmessageerror = null
  }

  function dispose(error = new Error('Work queue disposed')) {
    if (disposed) return
    disposed = true
    detach()
    rejectAll(error instanceof Error ? error : new Error(String(error)))
    try {
      worker.terminate?.()
    } catch {
      /* ignore */
    }
  }

  function pump() {
    if (disposed || active) return
    while (waiting.length) {
      const job = waiting.shift()
      if (job.revision < minRevision) {
        rejectJob(job, staleError())
        continue
      }
      active = job
      try {
        const buffer = job.buffer
        job.buffer = null
        worker.postMessage({id: job.id, revision: job.revision, buffer}, [buffer])
      } catch (error) {
        active = null
        dispose(error)
      }
      return
    }
  }

  function onMessage({data} = {}) {
    if (disposed) return
    const id = data?.id
    const revision = data?.revision
    if (!active || active.id !== id || active.revision !== revision) {
      dispose(new Error('Mismatched work queue reply'))
      return
    }
    const job = active
    active = null
    if (job.settled || job.revision < minRevision) {
      if (!job.settled) rejectJob(job, staleError())
      pump()
      return
    }
    if (data.error != null) {
      rejectJob(job, data.error instanceof Error ? data.error : new Error(String(data.error)))
    } else if (!(data.buffer instanceof ArrayBuffer)) {
      dispose(new Error('Invalid work queue reply'))
      return
    } else {
      job.settled = true
      job.resolve(data.buffer)
    }
    pump()
  }

  worker.onmessage = onMessage
  worker.onerror = event => {
    dispose(new Error(event?.message || 'Worker failed'))
  }
  worker.onmessageerror = () => {
    dispose(new Error('Unreadable worker response'))
  }

  return {
    submit(revision, buffer) {
      if (disposed) return Promise.reject(new Error('Work queue disposed'))
      if (!Number.isFinite(revision)) throw new TypeError('Expected a finite revision')
      if (!(buffer instanceof ArrayBuffer)) throw new TypeError('Expected an ArrayBuffer')
      if (revision < minRevision) return Promise.reject(staleError())
      const outstanding = (active ? 1 : 0) + waiting.length
      if (outstanding >= limit) return Promise.reject(new RangeError('Work queue full'))
      const id = ++nextId
      return new Promise((resolve, reject) => {
        waiting.push({id, revision, buffer, resolve, reject, settled: false})
        pump()
      })
    },

    invalidate(nextMin) {
      if (disposed) return
      if (!Number.isFinite(nextMin)) throw new TypeError('Expected a finite revision')
      if (nextMin <= minRevision) return
      minRevision = nextMin
      const error = staleError()
      let write = 0
      for (let read = 0; read < waiting.length; read++) {
        const job = waiting[read]
        if (job.revision < minRevision) rejectJob(job, error)
        else waiting[write++] = job
      }
      waiting.length = write
      if (active && active.revision < minRevision) rejectJob(active, error)
    },

    dispose() {
      dispose()
    },
  }
}

export default createWorkQueue
