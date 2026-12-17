// Stage-1 game loop: event/invalidate or continuous fixed step with
// interpolation. Host supplies timestamps in ms. No module imports.
export function createLoop({
  mode = 'event',
  stepMs = 1000 / 60,
  maxCatchup = 5,
  update,
  draw,
  page = globalThis.document,
  focus = globalThis.window,
} = {}) {
  if (mode !== 'event' && mode !== 'fixed')
    throw RangeError('Expected mode "event" or "fixed"')
  if (!(Number.isFinite(stepMs) && stepMs > 0))
    throw RangeError('Expected a positive stepMs')
  if (!Number.isSafeInteger(maxCatchup) || maxCatchup < 1)
    throw RangeError('Expected a positive maxCatchup')
  if (update != null && typeof update !== 'function')
    throw TypeError('Expected update function')
  if (draw != null && typeof draw !== 'function')
    throw TypeError('Expected draw function')

  const reasons = new Set()
  let dirty = mode === 'event'
  let stopped = false
  let disposed = false
  let last
  let acc = 0
  let alpha = 0
  let steps = 0

  function requireReason(reason) {
    if (typeof reason !== 'string' || !reason)
      throw TypeError('Expected a non-empty pause reason')
    return reason
  }

  function resetClock() {
    last = undefined
    acc = 0
    alpha = 0
  }

  function pause(reason) {
    if (disposed) return
    reasons.add(requireReason(reason))
  }

  function resume(reason) {
    if (disposed) return
    requireReason(reason)
    if (!reasons.delete(reason)) return
    if (reasons.size === 0) {
      resetClock()
      if (mode === 'event') dirty = true
    }
  }

  function onVisibility() {
    if (page?.hidden) pause('hidden')
    else resume('hidden')
  }

  function onBlur() {
    pause('blur')
  }

  function onFocus() {
    resume('blur')
  }

  page?.addEventListener?.('visibilitychange', onVisibility)
  focus?.addEventListener?.('blur', onBlur)
  focus?.addEventListener?.('focus', onFocus)
  if (page?.hidden) pause('hidden')

  return {
    invalidate() {
      if (!disposed && !stopped) dirty = true
    },
    pause,
    resume,
    stop() {
      if (disposed) return
      stopped = true
      resetClock()
    },
    start() {
      if (disposed) return
      stopped = false
      resetClock()
      if (mode === 'event') dirty = true
    },
    tick(now) {
      if (disposed || stopped || reasons.size > 0 || !Number.isFinite(now))
        return false
      if (last !== undefined && now < last) resetClock()

      if (mode === 'event') {
        if (!dirty) return false
        dirty = false
        const dt = last === undefined ? 0 : now - last
        last = now
        steps = 0
        alpha = 1
        update?.(dt)
        draw?.(1)
        return true
      }

      if (last === undefined) {
        last = now
        steps = 0
        alpha = acc / stepMs
        draw?.(alpha)
        return true
      }

      acc += now - last
      last = now
      const limit = stepMs * maxCatchup
      if (acc > limit) acc = limit
      steps = 0
      while (acc >= stepMs && steps < maxCatchup) {
        if (disposed || stopped || reasons.size > 0) break
        update?.(stepMs)
        steps++
        if (disposed || stopped) break
        acc -= stepMs
        if (reasons.size > 0) break
      }
      alpha = acc / stepMs
      draw?.(alpha)
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      stopped = true
      reasons.clear()
      resetClock()
      dirty = false
      page?.removeEventListener?.('visibilitychange', onVisibility)
      focus?.removeEventListener?.('blur', onBlur)
      focus?.removeEventListener?.('focus', onFocus)
    },
    get mode() {
      return mode
    },
    get paused() {
      return reasons.size > 0
    },
    get stopped() {
      return stopped
    },
    get disposed() {
      return disposed
    },
    get alpha() {
      return alpha
    },
    get steps() {
      return steps
    },
    reasons() {
      return [...reasons]
    },
  }
}
