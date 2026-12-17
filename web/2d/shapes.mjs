// Portable CPU raster primitives. No module imports.
// Accepts CanvasRenderingContext2D or OffscreenCanvas/HTMLCanvasElement.
// Draw into an offscreen surface and reuse it as a Canvas/GL/GPU atlas source.

function requireCtx(target) {
  if (target == null) throw new TypeError('Expected a context or canvas')
  if (typeof target.beginPath === 'function') return target
  if (typeof target.getContext === 'function') {
    const ctx = target.getContext('2d')
    if (!ctx || typeof ctx.beginPath !== 'function')
      throw new Error('Canvas 2D unavailable')
    return ctx
  }
  throw new TypeError('Expected a context or canvas')
}

function requirePoints(points, min) {
  if (!Array.isArray(points)) throw new TypeError('Expected points array')
  if (points.length < min)
    throw new RangeError('Expected at least ' + min + ' points')
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (!Array.isArray(p) || p.length < 2)
      throw new TypeError('Expected point [x,y]')
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]))
      throw new TypeError('Expected finite point coordinates')
  }
  return points
}

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new TypeError('Expected finite ' + name)
  return value
}

function pathPolyline(ctx, points, close) {
  ctx.beginPath()
  ctx.moveTo(points[0][0], points[0][1])
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1])
  if (close) ctx.closePath()
}

function pathCurve(ctx, points) {
  ctx.beginPath()
  ctx.moveTo(points[0][0], points[0][1])
  if (points.length === 2) {
    ctx.lineTo(points[1][0], points[1][1])
    return
  }
  for (let i = 1; i < points.length - 1; i++) {
    const x = points[i][0]
    const y = points[i][1]
    const nx = (x + points[i + 1][0]) * 0.5
    const ny = (y + points[i + 1][1]) * 0.5
    ctx.quadraticCurveTo(x, y, nx, ny)
  }
  const last = points[points.length - 1]
  const prev = points[points.length - 2]
  ctx.quadraticCurveTo(prev[0], prev[1], last[0], last[1])
}

function applyStyle(ctx, style) {
  if (style == null) return
  if (typeof style !== 'object') throw new TypeError('Expected style object')
  const {fill, stroke, width} = style
  if (fill != null) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  if (stroke != null) {
    ctx.strokeStyle = stroke
    if (width != null) {
      requireFinite('width', width)
      ctx.lineWidth = width
    }
    ctx.stroke()
  }
}

function isolated(ctx, fn) {
  ctx.save()
  try {
    return fn()
  } finally {
    ctx.restore()
  }
}

/**
 * @param {CanvasRenderingContext2D|OffscreenCanvas|HTMLCanvasElement} target
 */
export function createShapes(target) {
  const ctx = requireCtx(target)

  return {
    line(points, style) {
      const pts = requirePoints(points, 2)
      return isolated(ctx, () => {
        pathPolyline(ctx, pts, false)
        applyStyle(ctx, style)
      })
    },

    polygon(points, style) {
      const pts = requirePoints(points, 3)
      return isolated(ctx, () => {
        pathPolyline(ctx, pts, true)
        applyStyle(ctx, style)
      })
    },

    curve(points, style) {
      const pts = requirePoints(points, 2)
      return isolated(ctx, () => {
        pathCurve(ctx, pts)
        applyStyle(ctx, style)
      })
    },

    circle(x, y, r, style) {
      requireFinite('x', x)
      requireFinite('y', y)
      requireFinite('r', r)
      if (r < 0) throw new RangeError('Expected non-negative r')
      return isolated(ctx, () => {
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        applyStyle(ctx, style)
      })
    },

    mask(points, draw) {
      const pts = requirePoints(points, 3)
      if (typeof draw !== 'function') throw new TypeError('Expected draw function')
      return isolated(ctx, () => {
        pathPolyline(ctx, pts, true)
        ctx.clip()
        draw()
      })
    },

    gradient(x1, y1, x2, y2, stops) {
      requireFinite('x1', x1)
      requireFinite('y1', y1)
      requireFinite('x2', x2)
      requireFinite('y2', y2)
      if (!Array.isArray(stops)) throw new TypeError('Expected stops array')
      const g = ctx.createLinearGradient(x1, y1, x2, y2)
      for (let i = 0; i < stops.length; i++) {
        const stop = stops[i]
        if (!Array.isArray(stop) || stop.length < 2)
          throw new TypeError('Expected stop [offset,color]')
        requireFinite('offset', stop[0])
        g.addColorStop(stop[0], stop[1])
      }
      return g
    },
  }
}

/**
 * Stable sort copy by layer, then z, then y+pivotY. Missing fields default to 0.
 * @param {Array<{layer?: number, z?: number, y?: number, pivotY?: number}>} items
 */
export function orderSprites(items) {
  if (!Array.isArray(items)) throw new TypeError('Expected an array')
  const n = items.length
  const layer = new Float64Array(n)
  const z = new Float64Array(n)
  const depth = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const it = items[i]
    if (!it || typeof it !== 'object') throw new TypeError('Expected sprite item')
    const L = it.layer ?? 0
    const Z = it.z ?? 0
    const Y = it.y ?? 0
    const P = it.pivotY ?? 0
    if (
      !Number.isFinite(L) ||
      !Number.isFinite(Z) ||
      !Number.isFinite(Y) ||
      !Number.isFinite(P)
    ) {
      throw new TypeError('Expected finite layer,z,y,pivotY')
    }
    layer[i] = L
    z[i] = Z
    depth[i] = Y + P
  }
  const idx = new Array(n)
  for (let i = 0; i < n; i++) idx[i] = i
  idx.sort((a, b) => {
    if (layer[a] !== layer[b]) return layer[a] - layer[b]
    if (z[a] !== z[b]) return z[a] - z[b]
    if (depth[a] !== depth[b]) return depth[a] - depth[b]
    return a - b
  })
  const out = new Array(n)
  for (let i = 0; i < n; i++) out[i] = items[idx[i]]
  return out
}
