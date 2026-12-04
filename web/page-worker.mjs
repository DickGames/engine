// Transfer only the running job. Camera changes can cancel queued pages before
// they enter the worker. A failed transfer is retried by the owning loader.
export function pageWorker(url, module, fallback, idleMs = 30000) {
  let worker, active, timer, sequence = 0
  let enabled = Boolean(url && module), disposed = false
  const waiting = new Map()

  function release() {
    clearTimeout(timer)
    worker?.terminate()
    worker = null
  }
  function fail(error) {
    release()
    enabled = false
    active?.reject(error)
    active = null
    for (const job of waiting.values()) job.reject(error)
    waiting.clear()
  }
  function start() {
    worker = new Worker(url)
    worker.onerror = event => fail(Error(event.message || 'Page worker failed'))
    worker.onmessageerror = () => fail(Error('Unreadable page worker response'))
    worker.onmessage = ({data:{id,bytes,error}}) => {
      if (active?.id !== id) return
      if (error) active.reject(Error(error))
      else active.resolve(bytes)
      active = null
      pump()
    }
    worker.postMessage({module})
  }
  function pump() {
    if (active || disposed) return
    clearTimeout(timer)
    active = waiting.values().next().value
    if (!active) {
      timer = setTimeout(release,idleMs)
      return
    }
    waiting.delete(active.id)
    try {
      if (!worker) start()
      timer = setTimeout(() => fail(Error('Page worker timed out')),45000)
      worker.postMessage({id:active.id,bytes:active.bytes},[active.bytes.buffer])
    } catch (error) {
      fail(error)
    }
  }
  return {
    async prepare(bytes, signal) {
      signal?.throwIfAborted()
      if (disposed) throw Error('Page worker disposed')
      if (!enabled) return fallback(bytes)
      const id = ++sequence
      const cancel = () => {
        const job = active?.id === id ? active : waiting.get(id)
        waiting.delete(id)
        job?.reject(signal.reason)
      }
      signal?.addEventListener('abort', cancel, {once:true})
      try {
        return await new Promise((resolve,reject) => {
          waiting.set(id,{id,bytes,resolve,reject})
          pump()
        })
      } finally {
        signal?.removeEventListener('abort',cancel)
      }
    },
    dispose() {
      disposed = true
      fail(Error('Page worker disposed'))
    }
  }
}

export function servePages(initialize, prepare) {
  self.onmessage = ({data:{module,id,bytes}}) => {
    if (module) {
      initialize(module)
      return
    }
    try {
      const output = prepare(bytes)
      self.postMessage({id,bytes:output},[output.buffer])
    } catch (error) {
      self.postMessage({id,error:String(error)})
    }
  }
}
