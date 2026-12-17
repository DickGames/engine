// Supply highest-priority keys first each frame. Reserve the entire working
// set before keeping idle residents. Only install on the caller's frame,
// and count decoded data awaiting installation against the concurrency cap.
export function resourceStream({
  load, install, unload, discard, claim, onError, cost = () => 1, budget = Infinity,
  externalResidency = false, idleMs = 0, retryMs = 1000, timeoutMs = 45000, limit = 2, installs = 1,
  transferSize = () => 0, transferBudget = Infinity, installMs = Infinity,
  clock = () => performance.now()
}) {
  if (!(transferBudget > 0 && installMs > 0 && budget >= 0 && idleMs >= 0 && retryMs >= 0 && timeoutMs >= 0) ||
      ![limit, installs].every(n => Number.isInteger(n) && n > 0))
    throw new RangeError('Invalid resource limits')
  const resident = new Map(), pending = new Map(), retry = new Map()
  const priorityKeys = [], idleKeys = [], pendingKeys = [], liveTransfers = []
  let disposed = false, inFlight = 0, transfers = 0, installElapsed = 0
  let blockedTransfer, oversizedTransfer

  function releaseJob(job, key) {
    clearTimeout(job.timer)
    job.controller?.abort()
    job.controller = null
    if (job.ready) {
      const value = job.value
      job.value = undefined
      job.ready = false
      discard?.(key, value)
    }
  }

  function forget(key) {
    retry.delete(key)
    const job = pending.get(key)
    if (job) {
      pending.delete(key)
      releaseJob(job, key)
    }
    if (resident.delete(key)) unload?.(key)
  }

  function fail(key, job, error) {
    if (pending.get(key) !== job) return
    forget(key)
    retry.set(key, clock() + retryMs)
    onError?.(key, error)
  }

  async function start(key, bytes, size) {
    const controller = new AbortController()
    const job = {controller, ready:false, size, bytes}
    inFlight += bytes
    transfers++
    if (bytes > transferBudget) oversizedTransfer = key
    pending.set(key, job)
    if (timeoutMs) job.timer = setTimeout(() => fail(key, job, Error('Resource timed out')), timeoutMs)
    try {
      const value = await load(key, controller.signal)
      if (pending.get(key) !== job) { discard?.(key, value); job.value = undefined; return }
      clearTimeout(job.timer)
      job.value = value
      job.ready = true
    } catch (error) {
      fail(key, job, error)
    } finally {
      // Aborting a request does not necessarily release its buffers immediately.
      inFlight -= bytes
      transfers--
      if (bytes > transferBudget) oversizedTransfer = undefined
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
    priorityKeys.length = 0
    if (urgent?.size) for (const k of urgent) if (ordered.has(k)) priorityKeys.push(k)
    function reserve(key) {
      if (wanted.has(key)) return
      const size = cost(key)
      if (!Number.isFinite(size) || size < 0) throw new RangeError('Invalid resource cost')
      if (reserved + size > budget) return
      wanted.set(key, size)
      reserved += size
    }
    if (priorityKeys.length) {
      for (const key of priorityKeys) reserve(key)
      for (const key of ordered) reserve(key)
    } else for (const key of ordered) reserve(key)
    for (const key of pending.keys()) if (!wanted.has(key)) forget(key)
    for (const key of retry.keys()) if (!wanted.has(key)) retry.delete(key)
    idleKeys.length = 0
    for (const [key, entry] of resident) {
      if (wanted.has(key)) entry.last = now
      else idleKeys.push([key, entry])
    }
    idleKeys.sort((a, b) => b[1].last - a[1].last)
    for (const [key, {size, last}] of idleKeys) {
      if (!idleMs || now - last > idleMs || reserved + size > budget) forget(key)
      else reserved += size
    }

    installElapsed = 0
    blockedTransfer = undefined
    let remaining = installs
    for (const [key, size] of wanted) {
      const job = pending.get(key)
      if (!job?.ready) continue
      if (installElapsed >= installMs || (claim && !claim())) break
      const began = clock()
      try {
        // A rejected install may become possible after another page is evicted.
        const accepted = install(key, job.value) !== false
        if (pending.get(key) === job) {
          pending.delete(key)
          const value = job.value
          job.value = undefined
          job.ready = false
          job.controller = null
          clearTimeout(job.timer)
          if (accepted) resident.set(key, {size,last:now})
          else { discard?.(key, value); retry.set(key, clock() + retryMs) }
        }
      } catch (error) {
        fail(key, job, error)
      }
      installElapsed += Math.max(0, clock() - began)
      if (!--remaining) break
    }
    // Reserve transfer slots for missing support before speculative work.
    // Keep already running support even if the prediction order changes.
    let missing = 0
    for (const key of priorityKeys) {
      if (wanted.has(key) && !resident.has(key) && !pending.has(key) && !(retry.get(key)>now)) missing++
    }
    let reclaim = Math.max(0, Math.min(limit,missing) - (limit-pending.size))
    if (reclaim) {
      pendingKeys.length = 0
      for (const key of pending.keys()) pendingKeys.push(key)
      for (let i = pendingKeys.length - 1; i >= 0 && reclaim; i--) {
        const key = pendingKeys[i]
        if (!urgent.has(key)) {
          forget(key)
          if (!--reclaim) break
        }
      }
    }
    for (const key of wanted.keys()) {
      if (disposed || pending.size >= limit) break
      if (resident.has(key) || pending.has(key) || retry.get(key) > now) continue
      const bytes = transferSize(key)
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError('Invalid transfer size')
      // Preserve ordering and allow one oversized asset alone to ensure progress.
      if (transfers && inFlight + bytes > transferBudget) {
        if (urgent?.has(key)) {
          // Count only jobs that will still occupy bytes after prior aborts settle.
          liveTransfers.length = 0
          for (const [other, job] of pending) if (!job.ready) liveTransfers.push(other, job)
          let held = 0
          for (let i = 1; i < liveTransfers.length; i += 2) held += liveTransfers[i].bytes
          for (let i = liveTransfers.length - 2; i >= 0; i -= 2) {
            const other = liveTransfers[i], job = liveTransfers[i + 1]
            if (held + bytes <= transferBudget) break
            if (urgent.has(other) || (!job.bytes && bytes <= transferBudget)) continue
            held -= job.bytes
            forget(other)
          }
        }
        blockedTransfer = key
        break
      }
      retry.delete(key)
      start(key, bytes, wanted.get(key))
    }
  }

  function dispose() {
    disposed = true
    pendingKeys.length = 0
    for (const key of pending.keys()) pendingKeys.push(key)
    for (const key of pendingKeys) forget(key)
    for (const key of resident.keys()) forget(key)
    retry.clear()
  }

  return {
    update, forget, dispose,
    get pressure() {
      let staged = 0, stagedCost = 0
      for (const job of pending.values()) if (job.ready) {
        staged++
        stagedCost += job.size
      }
      return {inFlight, transfers, staged, stagedCost, blockedTransfer, oversizedTransfer,
        installElapsed, installOverrun:Math.max(0, installElapsed - installMs)}
    },
    get stats() {
      let cost = 0
      for (const entry of resident.values()) cost += entry.size
      return {cost, resident:resident.size, pending:pending.size}
    }
  }
}

// Keep the previous complete set drawable until the next one is resident.
// Call advance() immediately before constructing the frame and use only its
// returned keys. Cost estimates are fixed for the lifetime of each reservation.
export function resourceSwap(options) {
  if (options.externalResidency) throw Error('Swaps require managed residency')
  const estimate=options.cost??(()=>1), budget=options.budget??Infinity
  let active=Object.freeze([]), target=active, sizes=new Map(), disposed=false
  const stream=resourceStream({...options,idleMs:0,cost:key=>sizes.get(key)})
  function live(){if(disposed)throw Error('Resource swap disposed')}
  return {
    request(keys){
      live()
      const next=Object.freeze([...new Set(keys)])
      const union=new Map(active.map(k=>[k,sizes.get(k)]))
      for(const key of next){
        if(union.has(key))continue
        const n=sizes.has(key)?sizes.get(key):estimate(key)
        if(!Number.isFinite(n)||n<0)throw RangeError('Invalid resource cost')
        union.set(key,n)
      }
      const required=[...union.values()].reduce((a,b)=>a+b,0)
      if(!Number.isFinite(required))throw RangeError('Resource cost overflow')
      if(required>budget){
        target=active
        sizes=new Map(active.map(k=>[k,sizes.get(k)]))
        return {accepted:false,required}
      }
      target=next
      sizes=union
      return {accepted:true,required}
    },
    advance(now){
      live()
      const requested=sizes
      stream.update(requested.keys(),now)
      if(requested===sizes&&target!==active&&stream.stats.resident===sizes.size){
        const previous=active
        active=target
        sizes=new Map(active.map(k=>[k,sizes.get(k)]))
        for(const key of previous)if(!sizes.has(key))stream.forget(key)
      }
      return active
    },
    get pending(){return target!==active},
    get stats(){return stream.stats},
    get pressure(){return stream.pressure},
    dispose(){disposed=true;stream.dispose();sizes.clear();active=target=Object.freeze([])}
  }
}

// A slow garment must not stall unrelated actors. Reserve complete outfits in
// roster order, retaining every visible part until its own replacement is ready.
export function outfitStream(options) {
  if (options.externalResidency) throw Error('Outfits require managed residency')
  const estimate=options.cost??(()=>1), budget=options.budget??Infinity
  const installed=new Set(), costs=new Map()
  let active=new Map(), disposed=false
  const stream=resourceStream({...options,idleMs:0,cost:key=>costs.get(key),
    install(key,value){
      if(options.install(key,value)===false)return false
      installed.add(key)
    },
    unload(key){installed.delete(key);options.unload?.(key)}
  })
  return {
    advance(roster,now){
      if(disposed)throw Error('Outfit stream disposed')
      const desired=new Map(), next=new Map(), blocked=new Map()
      for(const [id,parts] of roster){
        if(desired.has(id))throw Error('Duplicate actor')
        const keys=Object.freeze([...parts])
        if(!keys.length)throw Error('Empty outfit')
        desired.set(id,keys)
        if(active.has(id))next.set(id,active.get(id))
      }
      const reserved=new Map()
      let total=0
      function price(key){
        const cost=costs.has(key)?costs.get(key):estimate(key)
        if(!Number.isFinite(cost)||cost<0)throw RangeError('Invalid resource cost')
        return cost
      }
      for(const parts of next.values())for(const key of parts)if(!reserved.has(key)){
        const cost=price(key)
        reserved.set(key,cost)
        total+=cost
      }
      for(const [id,parts] of desired){
        const extra=new Map()
        let required=total
        for(const key of parts)if(!reserved.has(key)&&!extra.has(key)){
          const cost=price(key)
          extra.set(key,cost)
          required+=cost
        }
        if(required>budget){blocked.set(id,required);continue}
        for(const [key,cost] of extra)reserved.set(key,cost)
        total=required
      }
      costs.clear()
      for(const [key,cost] of reserved)costs.set(key,cost)
      stream.update(reserved.keys(),now)
      const keep=new Set()
      for(const [id,parts] of desired){
        if(!blocked.has(id)){
          for(const key of parts)keep.add(key)
          if(parts.every(key=>installed.has(key)))next.set(id,parts)
        }
        for(const key of next.get(id)??[])keep.add(key)
      }
      active=next
      for(const key of reserved.keys())if(!keep.has(key)){
        stream.forget(key)
        costs.delete(key)
      }
      return {active:new Map(active),blocked}
    },
    get stats(){return stream.stats},
    get pressure(){return stream.pressure},
    dispose(){disposed=true;stream.dispose();active.clear();costs.clear();installed.clear()}
  }
}
