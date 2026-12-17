// Standalone 2D canvas pass chain: ping-pong scratch for postprocessing,
// clipped translated views, and present for mini maps. No module imports.

function requireSize(n, label) {
  if (!Number.isInteger(n) || n <= 0)
    throw new RangeError('Expected positive integer ' + label)
  return n
}

function defaultCreate(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function readRect(rect) {
  if (!rect || typeof rect !== 'object') throw new TypeError('Expected rect')
  if (Array.isArray(rect)) {
    if (rect.length !== 4) throw new TypeError('Expected rect [x,y,w,h]')
    return {x: rect[0], y: rect[1], w: rect[2], h: rect[3]}
  }
  const w = rect.width ?? rect.w
  const h = rect.height ?? rect.h
  return {x: rect.x, y: rect.y, w, h}
}

function requireFiniteRect(r, label) {
  const {x, y, w, h} = r
  if (![x, y, w, h].every(v => typeof v === 'number' && Number.isFinite(v)))
    throw new TypeError('Expected finite ' + label)
  return r
}

function makePair(create, w, h) {
  const a = create(w, h)
  const b = create(w, h)
  if (!a || typeof a.getContext !== 'function')
    throw new TypeError('Expected create() to return a canvas')
  if (!b || typeof b.getContext !== 'function')
    throw new TypeError('Expected create() to return a canvas')
  a.width = w
  a.height = h
  b.width = w
  b.height = h
  const ca = a.getContext('2d')
  const cb = b.getContext('2d')
  if (!ca || !cb) throw new Error('Canvas 2D unavailable')
  return {front: a, back: b, frontCtx: ca, backCtx: cb}
}

/**
 * Ping-pong offscreen surface for Canvas 2D postprocessing passes.
 * @param {{width: number, height: number, create?: (w: number, h: number) => any}} opts
 */
export function createSurface({width, height, create} = {}) {
  let w = requireSize(width, 'width')
  let h = requireSize(height, 'height')
  const factory = create == null ? defaultCreate : create
  if (typeof factory !== 'function') throw new TypeError('Expected create function')

  let disposed = false
  let pair = makePair(factory, w, h)

  function assertLive() {
    if (disposed) throw new Error('Surface disposed')
  }

  return {
    get image() {
      assertLive()
      return pair.front
    },

    /**
     * Draw into the alternate scratch. `draw(ctx, previous)` may sample the
     * prior canvas. Options set filter / blend / opacity on the scratch ctx.
     * Context is restored even if draw throws.
     */
    pass(draw, options = {}) {
      assertLive()
      if (typeof draw !== 'function') throw new TypeError('Expected draw function')
      const opts = options && typeof options === 'object' ? options : {}
      const {filter, blend, opacity} = opts
      const dest = pair.back
      const destCtx = pair.backCtx
      const prev = pair.front

      destCtx.save()
      try {
        destCtx.setTransform(1, 0, 0, 1, 0, 0)
        destCtx.globalAlpha = 1
        destCtx.globalCompositeOperation = 'source-over'
        destCtx.filter = 'none'
        destCtx.clearRect(0, 0, w, h)
        if (filter != null) destCtx.filter = filter
        if (blend != null) destCtx.globalCompositeOperation = blend
        if (opacity != null) destCtx.globalAlpha = opacity
        draw(destCtx, prev)
        pair.back = pair.front
        pair.backCtx = pair.frontCtx
        pair.front = dest
        pair.frontCtx = destCtx
      } finally {
        destCtx.restore()
      }
      return this
    },

    resize(nextW, nextH) {
      assertLive()
      w = requireSize(nextW, 'width')
      h = requireSize(nextH, 'height')
      pair = makePair(factory, w, h)
      return this
    },

    present(ctx, rect = {}) {
      assertLive()
      if (!ctx || typeof ctx.drawImage !== 'function')
        throw new TypeError('Expected a 2D context')
      const r = requireFiniteRect(readRect({
        x: rect.x ?? 0,
        y: rect.y ?? 0,
        width: rect.width ?? rect.w ?? w,
        height: rect.height ?? rect.h ?? h,
      }), 'present rect')
      ctx.drawImage(pair.front, r.x, r.y, r.w, r.h)
      return this
    },

    dispose() {
      if (disposed) return
      disposed = true
      pair = null
    },
  }
}

/**
 * Clip to `rect` and translate so drawing is local to its origin.
 * Restores context even if draw throws.
 */
export function drawView(ctx, rect, draw) {
  if (!ctx || typeof ctx.save !== 'function')
    throw new TypeError('Expected a 2D context')
  if (typeof draw !== 'function') throw new TypeError('Expected draw function')
  const r = requireFiniteRect(readRect(rect), 'rect')
  ctx.save()
  try {
    ctx.beginPath()
    ctx.rect(r.x, r.y, r.w, r.h)
    ctx.clip()
    ctx.translate(r.x, r.y)
    draw(ctx)
  } finally {
    ctx.restore()
  }
}
