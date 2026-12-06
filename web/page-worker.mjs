// Transfer only the running job. Camera changes can cancel queued pages before
// they enter the worker. A failed transfer is retried by the owning loader.
export function pageWorker(url, module, fallback, idleMs = 30000, timeline) {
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
    worker.onmessage = ({data:{id,bytes,error,timing}}) => {
      if (active?.id !== id) return
      active.finish?.()
      if (timeline && timing && [timing.origin,timing.start,timing.end].every(Number.isFinite) && timing.end>=timing.start) {
        const offset=timing.origin-performance.timeOrigin
        timeline.record("page.prepare",offset+timing.start,offset+timing.end,{...active.context,lane:"worker"})
      }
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
      active.queued?.()
      active.finish=timeline?.begin("page.roundtrip",{...active.context,lane:"wait"})
      worker.postMessage({id:active.id,bytes:active.bytes,trace:Boolean(timeline)},[active.bytes.buffer])
    } catch (error) {
      fail(error)
    }
  }
  return {
    async prepare(bytes, signal, metadata={}) {
      signal?.throwIfAborted()
      if (disposed) throw Error('Page worker disposed')
      const id = ++sequence
      const context={...metadata,request:id}
      if (!enabled) {
        const end=timeline?.begin("page.fallback",context)
        try { return await fallback(bytes) } finally { end?.() }
      }
      const cancel = () => {
        const job = active?.id === id ? active : waiting.get(id)
        waiting.delete(id)
        job?.reject(signal.reason)
      }
      signal?.addEventListener('abort', cancel, {once:true})
      try {
        return await new Promise((resolve,reject) => {
          waiting.set(id,{id,bytes,resolve,reject,context,queued:timeline?.begin("page.queue",{...context,lane:"wait"})})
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
  self.onmessage = ({data:{module,id,bytes,trace}}) => {
    if (module) {
      initialize(module)
      return
    }
    try {
      const start=trace && performance.now()
      const output = prepare(bytes)
      const timing=trace ? {origin:performance.timeOrigin,start,end:performance.now()} : undefined
      self.postMessage({id,bytes:output,timing},[output.buffer])
    } catch (error) {
      self.postMessage({id,error:String(error)})
    }
  }
}
