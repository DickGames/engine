// Permanent geometry pages supplement an already usable scene. The host calls
// frame once per visible render, after input but before encoding the scene.
// A slot covers both in-flight bytes and decoded pages awaiting installation.
export function pageLoader({
  pages, load, install, claim, limit = 3, timeout = 45000,
  clock = () => performance.now(), onInstall, onError,
}) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('Invalid page concurrency')
  const jobs = pages.map((page, id) => {
    const b = page.bounds
    if (!b || b.length !== 4 || !Array.from(b).every(Number.isFinite) || b[0] > b[2] || b[1] > b[3])
      throw new RangeError('Invalid page bounds: ' + id)
    return {page, id, state:'idle', distance:0, failures:0, retryAt:0}
  })
  const stats = {total:jobs.length, resident:0, pending:0, failed:0, maxInstallMs:0}
  const waiting = []
  let disposed = false, cooldown = 0

  function fail(job, error) {
    job.bytes = null
    job.controller = null
    job.state = 'idle'
    stats.pending--
    if (!job.failures++) stats.failed++
    // A failed nearest page must not stall other work. Retry even if the
    // browser never reports an online event after a transient HTTP outage.
    job.retryAt = clock() + Math.min(60000, 500 * 2 ** (job.failures - 1))
    onError?.(job.id, error, job.failures)
  }

  async function start(job) {
    stats.pending++
    job.state = 'loading'
    const controller = job.controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeout)
    controller.signal.addEventListener('abort', () => clearTimeout(timer), {once:true})
    try {
      const bytes = await load(job.page, controller.signal, job.id)
      if (!disposed && job.state === 'loading') {
        if (controller.signal.aborted) throw Error('Page timed out')
        job.bytes = bytes
        job.state = 'ready'
      }
    } catch (error) {
      if (!disposed && job.state === 'loading') fail(job, error)
    } finally {
      clearTimeout(timer)
      job.controller = null
      // Even an adapter that resolves after cancellation cannot publish stale
      // bytes or allow another request for this slot before settlement.
      if (!disposed && job.state === 'cancelling') {
        stats.pending--
        job.bytes = null
        job.state = 'idle'
      }
    }
  }

  function frame(x,z) {
    if (disposed || stats.resident === stats.total) return
    const now = clock()
    let ready, farthest, cancelling = false
    waiting.length = 0
    for (const job of jobs) {
      if (job.state === 'resident') continue
      const [left,back,right,front] = job.page.bounds
      const dx = Math.max(0,left-x,x-right), dz = Math.max(0,back-z,z-front)
      job.distance = dx*dx + dz*dz
      if (job.state === 'idle' && job.retryAt <= now) waiting.push(job)
      if (job.state === 'ready' && (!ready || nearer(job,ready) < 0)) ready = job
      if (job.state === 'loading' && (!farthest || nearer(job,farthest) > 0)) farthest = job
      if (job.state === 'cancelling') cancelling = true
    }
    if (cooldown) cooldown--
    else if (ready && (!claim || claim())) {
      const start = clock()
      let ok = false
      try {
        install(ready.id, ready.bytes)
        ok = true
      } catch (error) {
        fail(ready,error)
      }
      const elapsed = Math.max(0, clock()-start)
      stats.maxInstallMs = Math.max(stats.maxInstallMs,elapsed)
      // Never drain a backlog in one frame. Leave additional render turns
      // after expensive installs so input and camera updates can catch up.
      cooldown = Math.min(6,Math.floor(elapsed/8))
      if (ok) {
        ready.bytes = null
        ready.state = 'resident'
        stats.resident++
        stats.pending--
        if (ready.failures) stats.failed--
        onInstall?.(ready.id,start,elapsed)
      }
    }
    waiting.sort(nearer)
    let i = 0
    while (stats.pending < limit && i < waiting.length) start(waiting[i++])
    // A teleport can leave every network slot occupied far from the new
    // camera. Reclaim one at a time, with hysteresis to avoid churn while
    // walking across a page boundary. Never discard already decoded pages.
    if (!cancelling && farthest && waiting[i] && farthest.distance > 4 * waiting[i].distance + 256) {
      farthest.state = 'cancelling'
      farthest.controller.abort()
    }
  }

  function nearer(a,b) {
    return a.distance-b.distance || a.id-b.id
  }

  function retry() {
    for (const job of jobs) job.retryAt = 0
  }

  function dispose() {
    disposed = true
    for (const job of jobs) {
      job.controller?.abort()
      job.controller = null
      job.bytes = null
      if (job.state !== 'resident') job.state = 'idle'
    }
    stats.pending = 0
  }
  return {stats,frame,retry,dispose}
}

// Share one synchronous upload per frame across independent loaders. A denied
// lane keeps its turn while it has work, and expires after one missed frame.
export function uploadTurns() {
  let frame = 0, used = false
  const waiting = new Map()
  return {
    begin() {
      frame++
      used = false
      for (const [lane,last] of waiting) if (last < frame-1) waiting.delete(lane)
    },
    lane() {
      const token = Symbol()
      return () => {
        waiting.set(token,frame)
        if (used || waiting.keys().next().value !== token) return false
        waiting.delete(token)
        used = true
        return true
      }
    }
  }
}
