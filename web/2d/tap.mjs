// Minimal pointer tap: primary button, one contact, canvas-buffer coordinates.
// Ignores drags past deadZone (CSS px). No module imports.

export function createTap(target, onTap, {deadZone = 10} = {}) {
  if (!target || typeof target.addEventListener !== 'function')
    throw Error('Expected an event target')
  if (typeof onTap !== 'function') throw Error('Expected a tap handler')
  if (!Number.isFinite(deadZone) || deadZone < 0)
    throw new RangeError('Expected a non-negative deadZone')

  let active = null
  const prevTouch = target.style?.touchAction
  if (target.style) target.style.touchAction = 'none'
  const doc = target.ownerDocument ?? globalThis.document
  const view = doc.defaultView ?? globalThis
  const ac = new AbortController()
  const opt = {signal: ac.signal}

  function release() {
    if (!active) return
    const id = active.id
    active = null
    if (typeof target.hasPointerCapture === 'function' && target.hasPointerCapture(id))
      target.releasePointerCapture(id)
  }

  function bufferPoint(event) {
    const box = target.getBoundingClientRect()
    const bw = target.width || box.width
    const bh = target.height || box.height
    const sx = bw / Math.max(box.width, 1e-6)
    const sy = bh / Math.max(box.height, 1e-6)
    return {
      x: (event.clientX - box.left) * sx,
      y: (event.clientY - box.top) * sy,
    }
  }

  target.addEventListener('pointerdown', event => {
    if (event.button !== 0 || active) return
    active = {id: event.pointerId, x: event.clientX, y: event.clientY}
    target.setPointerCapture?.(event.pointerId)
  }, opt)

  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    target.addEventListener(name, event => {
      if (!active || event.pointerId !== active.id) return
      const origin = active
      const tapped = name === 'pointerup'
      release()
      if (!tapped) return
      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > deadZone) return
      const {x, y} = bufferPoint(event)
      const w = target.width || 0
      const h = target.height || 0
      if (x < 0 || y < 0 || x > w || y > h) return
      onTap(x, y)
    }, opt)
  }

  view.addEventListener?.('blur', release, opt)
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) release()
  }, opt)

  return {
    dispose() {
      release()
      ac.abort()
      if (target.style && prevTouch !== undefined) target.style.touchAction = prevTouch
    },
  }
}
