// Optional 2D radial lights with segment shadow polygons. Zero dependencies.

const EPS = 1e-8
const ANGLE_EPS = 1e-6
const FREE_SAMPLES = 32

function requireFinite(name, v) {
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new TypeError('Expected finite ' + name)
  return v
}

function requireRadius(r) {
  requireFinite('radius', r)
  if (!(r >= 0)) throw new RangeError('Expected non-negative radius')
  return r
}

function normalizeSegments(segments) {
  if (segments == null) return []
  if (!Array.isArray(segments)) throw new TypeError('Expected segments array')
  const out = []
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]
    if (!Array.isArray(s) || s.length < 4)
      throw new TypeError('Expected segment [x1,y1,x2,y2]')
    const x1 = requireFinite('x1', s[0])
    const y1 = requireFinite('y1', s[1])
    const x2 = requireFinite('x2', s[2])
    const y2 = requireFinite('y2', s[3])
    out.push(x1, y1, x2, y2)
  }
  return out
}

/**
 * Ray o+t*d (unit d, t>0) vs finite segment p1+u*(p2-p1), u in [0,1].
 * Solves t(d×e)=(f×e), u(d×e)=(f×d) with f=p1-o, e=p2-p1; endpoint eps on u.
 */
function rayHit(ox, oy, dx, dy, x1, y1, x2, y2, maxT) {
  const ex = x2 - x1
  const ey = y2 - y1
  const det = dx * ey - dy * ex
  if (Math.abs(det) <= EPS) return null
  const fx = x1 - ox
  const fy = y1 - oy
  const t = (fx * ey - fy * ex) / det
  const u = (fx * dy - fy * dx) / det
  if (t < EPS || t > maxT + EPS) return null
  if (u < -EPS || u > 1 + EPS) return null
  return t > maxT ? maxT : t
}

/**
 * Visibility polygon for a point light. Segments are [x1,y1,x2,y2].
 * @returns {number[][]} sorted [[x,y], ...]
 */
export function visibility(x, y, radius, segments) {
  const ox = requireFinite('x', x)
  const oy = requireFinite('y', y)
  const r = requireRadius(radius)
  const segs = normalizeSegments(segments)
  if (!(r > 0)) return [[ox, oy]]

  const angles = []
  for (let i = 0; i < FREE_SAMPLES; i++) angles.push((i / FREE_SAMPLES) * Math.PI * 2)
  const n = segs.length / 4
  for (let i = 0; i < n; i++) {
    const b = i * 4
    for (let e = 0; e < 2; e++) {
      const px = segs[b + e * 2]
      const py = segs[b + e * 2 + 1]
      const a = Math.atan2(py - oy, px - ox)
      angles.push(a - ANGLE_EPS, a, a + ANGLE_EPS)
    }
  }

  const hits = []
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i]
    const dx = Math.cos(a)
    const dy = Math.sin(a)
    let best = r
    for (let s = 0; s < n; s++) {
      const b = s * 4
      const t = rayHit(ox, oy, dx, dy, segs[b], segs[b + 1], segs[b + 2], segs[b + 3], r)
      if (t != null && t < best) best = t
    }
    hits.push(a, ox + dx * best, oy + dy * best)
  }

  const order = []
  for (let i = 0; i < hits.length; i += 3) order.push(i)
  order.sort((ia, ib) => hits[ia] - hits[ib])

  const poly = []
  let lx = NaN
  let ly = NaN
  for (let k = 0; k < order.length; k++) {
    const i = order[k]
    const px = hits[i + 1]
    const py = hits[i + 2]
    if (poly.length && Math.abs(px - lx) <= EPS && Math.abs(py - ly) <= EPS) continue
    poly.push([px, py])
    lx = px
    ly = py
  }
  return poly
}

function makeSurface(host, w, h) {
  const doc = host && host.ownerDocument
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas')
    c.width = w
    c.height = h
    return c
  }
  if (typeof OffscreenCanvas === 'function') {
    try {
      return new OffscreenCanvas(w, h)
    } catch (_) {
      /* fall through */
    }
  }
  throw new Error('Scratch canvas unavailable')
}

/**
 * Dark ambient overlay with radial glows cut by visibility polygons.
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas sizing / ownerDocument host
 */
export function createLights(canvas) {
  if (!canvas || (typeof canvas.width !== 'number' && typeof canvas.height !== 'number'))
    throw new TypeError('Expected a canvas')

  let disposed = false
  let scratch = null
  let scratchCtx = null

  function ensureScratch(w, h) {
    const width = Math.max(1, w | 0)
    const height = Math.max(1, h | 0)
    if (!scratch || scratch.width !== width || scratch.height !== height) {
      scratch = makeSurface(canvas, width, height)
      scratchCtx = scratch.getContext('2d', {alpha: true})
      if (!scratchCtx) throw new Error('Scratch 2D unavailable')
    }
    return scratchCtx
  }

  return {
    draw(ctx, opts = {}) {
      if (disposed) throw new Error('Lights disposed')
      if (!ctx || typeof ctx.drawImage !== 'function')
        throw new TypeError('Expected a 2D context')
      const darkness = requireFinite('darkness', opts.darkness ?? 0.7)
      if (!(darkness >= 0 && darkness <= 1))
        throw new RangeError('Expected darkness in [0,1]')
      const lights = opts.lights ?? []
      if (!Array.isArray(lights)) throw new TypeError('Expected lights array')
      const segments = opts.segments ?? []

      const w = canvas.width | 0
      const h = canvas.height | 0
      const sctx = ensureScratch(w, h)
      sctx.setTransform(1, 0, 0, 1, 0, 0)
      sctx.globalCompositeOperation = 'source-over'
      sctx.globalAlpha = 1
      sctx.clearRect(0, 0, w, h)
      sctx.fillStyle = 'rgba(0,0,0,' + darkness + ')'
      sctx.fillRect(0, 0, w, h)

      for (let i = 0; i < lights.length; i++) {
        const light = lights[i]
        if (!light || typeof light !== 'object') throw new TypeError('Expected light object')
        const lx = requireFinite('light.x', light.x)
        const ly = requireFinite('light.y', light.y)
        const radius = requireRadius(light.radius)
        const intensity = requireFinite('intensity', light.intensity ?? 1)
        if (!(intensity >= 0)) throw new RangeError('Expected non-negative intensity')
        if (!(radius > 0) || !(intensity > 0)) continue

        const poly = visibility(lx, ly, radius, segments)
        sctx.save()
        sctx.beginPath()
        if (poly.length > 0) {
          sctx.moveTo(poly[0][0], poly[0][1])
          for (let p = 1; p < poly.length; p++) sctx.lineTo(poly[p][0], poly[p][1])
          sctx.closePath()
        } else {
          sctx.rect(0, 0, 0, 0)
        }
        sctx.clip()
        const grad = sctx.createRadialGradient(lx, ly, 0, lx, ly, radius)
        grad.addColorStop(0, 'rgba(0,0,0,' + Math.min(1, intensity) + ')')
        grad.addColorStop(1, 'rgba(0,0,0,0)')
        sctx.globalCompositeOperation = 'destination-out'
        sctx.fillStyle = grad
        sctx.fillRect(lx - radius, ly - radius, radius * 2, radius * 2)
        sctx.restore()
      }

      ctx.drawImage(scratch, 0, 0)
    },

    dispose() {
      disposed = true
      scratch = null
      scratchCtx = null
    },
  }
}
