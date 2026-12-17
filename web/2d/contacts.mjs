// Stage-3 general geometry: AABB/circle overlaps, masks, sensors,
// uniform-grid broadphase, raycast, swept AABB vs static rect, platform
// slide/bounce/one-way floors. Zero dependencies. Y+ down (canvas).

const EPS = 1e-8

function finite(...vals) {
  for (const v of vals) if (!Number.isFinite(v)) return false
  return true
}

function requireFinite(label, ...vals) {
  if (!finite(...vals)) throw RangeError('Expected finite ' + label)
}

function requirePositive(label, v) {
  if (!(Number.isFinite(v) && v > 0)) throw RangeError('Expected positive ' + label)
  return v
}

/** Axis-aligned box from top-left. */
export function aabb(x, y, w, h) {
  requireFinite('aabb', x, y, w, h)
  if (!(w >= 0 && h >= 0)) throw RangeError('Expected non-negative aabb size')
  return {kind: 'aabb', x, y, w, h}
}

/** Circle from center. */
export function circle(x, y, r) {
  requireFinite('circle', x, y, r)
  if (!(r >= 0)) throw RangeError('Expected non-negative radius')
  return {kind: 'circle', x, y, r}
}

export function boundsOf(shape) {
  if (!shape || typeof shape !== 'object') throw TypeError('Expected a shape')
  if (shape.kind === 'circle' || (shape.r != null && shape.w == null)) {
    const r = shape.r
    return {x: shape.x - r, y: shape.y - r, w: r * 2, h: r * 2}
  }
  return {x: shape.x, y: shape.y, w: shape.w, h: shape.h}
}

export function overlapAabb(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

export function overlapCircle(a, b) {
  const dx = a.x - b.x
  const dy = a.y - b.y
  const rr = a.r + b.r
  return dx * dx + dy * dy <= rr * rr
}

export function overlapAabbCircle(box, c) {
  const cx = Math.min(Math.max(c.x, box.x), box.x + box.w)
  const cy = Math.min(Math.max(c.y, box.y), box.y + box.h)
  const dx = c.x - cx
  const dy = c.y - cy
  return dx * dx + dy * dy <= c.r * c.r
}

export function overlapShapes(a, b) {
  const aCirc = a.kind === 'circle' || (a.r != null && a.w == null)
  const bCirc = b.kind === 'circle' || (b.r != null && b.w == null)
  if (aCirc && bCirc) return overlapCircle(a, b)
  if (!aCirc && !bCirc) return overlapAabb(a, b)
  return aCirc ? overlapAabbCircle(b, a) : overlapAabbCircle(a, b)
}

/** True when each body's layers are allowed by the other's mask. */
export function masksPass(aLayers, aMask, bLayers, bMask) {
  const al = aLayers >>> 0
  const am = aMask >>> 0
  const bl = bLayers >>> 0
  const bm = bMask >>> 0
  return (al & bm) !== 0 && (bl & am) !== 0
}

function bodyLayers(b) {
  return b.layers == null ? 0xffffffff : b.layers >>> 0
}

function bodyMask(b) {
  return b.mask == null ? 0xffffffff : b.mask >>> 0
}

export function bodiesMasked(a, b) {
  return masksPass(bodyLayers(a), bodyMask(a), bodyLayers(b), bodyMask(b))
}

/**
 * Ray vs AABB (slab). Hit at origin + dir * t for t in [0, maxT].
 * Normal points outward from the box. Touching the surface counts.
 */
export function raycastAabb(ox, oy, dx, dy, maxT, box) {
  requireFinite('ray', ox, oy, dx, dy, maxT)
  if (!(maxT >= 0)) return null
  let tMin = 0
  let tMax = maxT
  let nx = 0
  let ny = 0

  // X slabs
  if (Math.abs(dx) < EPS) {
    if (ox < box.x || ox > box.x + box.w) return null
  } else {
    const inv = 1 / dx
    let t1 = (box.x - ox) * inv
    let t2 = (box.x + box.w - ox) * inv
    let n1 = -1
    let n2 = 1
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
      n1 = 1
      n2 = -1
    }
    if (t1 >= tMin) {
      tMin = t1
      nx = n1
      ny = 0
    }
    if (t2 < tMax) tMax = t2
    if (tMin > tMax) return null
  }

  // Y slabs
  if (Math.abs(dy) < EPS) {
    if (oy < box.y || oy > box.y + box.h) return null
  } else {
    const inv = 1 / dy
    let t1 = (box.y - oy) * inv
    let t2 = (box.y + box.h - oy) * inv
    let ny1 = -1
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
      ny1 = 1
    }
    if (t1 >= tMin) {
      tMin = t1
      nx = 0
      ny = ny1
    }
    if (t2 < tMax) tMax = t2
    if (tMin > tMax) return null
  }

  if (tMin < 0 || tMin > maxT) return null
  // Interior start: report exit? Prefer no hit for pure interior without crossing.
  // If origin inside, tMin stayed 0 with zero normal — treat as miss unless leaving.
  if (tMin === 0 && nx === 0 && ny === 0) {
    const inside =
      ox >= box.x - EPS &&
      ox <= box.x + box.w + EPS &&
      oy >= box.y - EPS &&
      oy <= box.y + box.h + EPS
    if (inside) return null
  }
  return {t: tMin, x: ox + dx * tMin, y: oy + dy * tMin, nx, ny}
}

/**
 * Continuous swept AABB vs static AABB. Displacement (dx,dy) over t∈[0,1].
 * Returns earliest hit with outward normal on the obstacle, or null.
 * Initial penetration (already overlapping) yields t=0 and a push normal.
 */
export function sweepAabb(mover, dx, dy, obstacle) {
  requireFinite('sweep', mover.x, mover.y, mover.w, mover.h, dx, dy)
  requireFinite('obstacle', obstacle.x, obstacle.y, obstacle.w, obstacle.h)

  if (overlapAabb(mover, obstacle)) {
    // Shortest axis separation; prefer vertical for platforms.
    const left = mover.x + mover.w - obstacle.x
    const right = obstacle.x + obstacle.w - mover.x
    const top = mover.y + mover.h - obstacle.y
    const bottom = obstacle.y + obstacle.h - mover.y
    let nx = 0
    let ny = 0
    const minX = Math.min(left, right)
    const minY = Math.min(top, bottom)
    if (minY <= minX) {
      ny = top < bottom ? -1 : 1
    } else {
      nx = left < right ? -1 : 1
    }
    return {t: 0, nx, ny, x: mover.x, y: mover.y}
  }

  // Minkowski: expand obstacle by mover size; raycast mover top-left as a point.
  const expanded = {
    x: obstacle.x - mover.w,
    y: obstacle.y - mover.h,
    w: obstacle.w + mover.w,
    h: obstacle.h + mover.h,
  }
  const hit = raycastAabb(mover.x, mover.y, dx, dy, 1, expanded)
  if (!hit) return null
  return {t: hit.t, nx: hit.nx, ny: hit.ny, x: mover.x + dx * hit.t, y: mover.y + dy * hit.t}
}

/**
 * Uniform grid broadphase. Cell size in world units.
 * Stores AABBs by id; query returns candidate ids (may include false positives).
 */
export function createSpatialIndex(cellSize = 64) {
  const size = requirePositive('cellSize', cellSize)
  const cells = new Map()
  const items = new Map()

  function key(cx, cy) {
    return cx + ',' + cy
  }

  function cellRange(b) {
    return {
      x0: Math.floor(b.x / size),
      y0: Math.floor(b.y / size),
      x1: Math.floor((b.x + Math.max(b.w, 0) - EPS) / size),
      y1: Math.floor((b.y + Math.max(b.h, 0) - EPS) / size),
    }
  }

  function unindex(id, b) {
    const {x0, y0, x1, y1} = cellRange(b)
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = key(cx, cy)
        const set = cells.get(k)
        if (!set) continue
        set.delete(id)
        if (set.size === 0) cells.delete(k)
      }
    }
  }

  function index(id, b) {
    const {x0, y0, x1, y1} = cellRange(b)
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = key(cx, cy)
        let set = cells.get(k)
        if (!set) {
          set = new Set()
          cells.set(k, set)
        }
        set.add(id)
      }
    }
  }

  return {
    get cellSize() {
      return size
    },
    get size() {
      return items.size
    },
    clear() {
      cells.clear()
      items.clear()
    },
    insert(id, box) {
      if (id == null) throw TypeError('Expected id')
      requireFinite('bounds', box.x, box.y, box.w, box.h)
      const prev = items.get(id)
      if (prev) unindex(id, prev)
      const b = {x: box.x, y: box.y, w: box.w, h: box.h}
      items.set(id, b)
      index(id, b)
    },
    remove(id) {
      const prev = items.get(id)
      if (!prev) return false
      unindex(id, prev)
      items.delete(id)
      return true
    },
    get(id) {
      return items.get(id) ?? null
    },
    query(box, out = []) {
      requireFinite('query', box.x, box.y, box.w, box.h)
      const seen = new Set()
      const {x0, y0, x1, y1} = cellRange(box)
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const set = cells.get(key(cx, cy))
          if (!set) continue
          for (const id of set) {
            if (seen.has(id)) continue
            seen.add(id)
            out.push(id)
          }
        }
      }
      return out
    },
  }
}

function shapeFromBody(body) {
  if (body.kind === 'circle' || (body.r != null && body.w == null)) {
    return {kind: 'circle', x: body.x, y: body.y, r: body.r}
  }
  return {kind: 'aabb', x: body.x, y: body.y, w: body.w, h: body.h}
}

function oneWayAllows(body, mover, hit, dy) {
  if (!body.oneWay) return true
  // One-way floor: solid only when landing on top (outward normal up = -Y) while moving down.
  if (hit.ny !== -1) return false
  if (!(dy > EPS)) return false
  // Start above the platform top (feet at or above surface).
  const feet = mover.y + mover.h
  return feet <= body.y + EPS
}

/** Horizontal motion along a floor top should not re-collide (Y+ down). */
function tangentFloorSkips(mover, dy, obstacle, hit) {
  if (Math.abs(dy) >= EPS) return false
  if (hit.ny !== -1) return false
  const feet = mover.y + mover.h
  return feet >= obstacle.y - EPS
}

/**
 * Contact world: bodies with layers/mask/sensor, broadphase pairs,
 * raycast and swept queries, platform move helper.
 */
export function createContacts({cellSize = 64} = {}) {
  const index = createSpatialIndex(cellSize)
  const bodies = new Map()

  function sync(id, body) {
    index.insert(id, boundsOf(body))
  }

  function candidatesFor(box, out = []) {
    return index.query(box, out)
  }

  function filterHit(body, opts) {
    if (!body) return false
    if (opts.ignore && opts.ignore.has(body.id)) return false
    if (opts.layers != null || opts.mask != null) {
      const q = {
        layers: opts.layers == null ? 0xffffffff : opts.layers,
        mask: opts.mask == null ? 0xffffffff : opts.mask,
      }
      if (!bodiesMasked(q, body)) return false
    }
    if (body.sensor && !opts.includeSensors) return false
    return true
  }

  const api = {
    get size() {
      return bodies.size
    },
    clear() {
      bodies.clear()
      index.clear()
    },
    set(body) {
      if (!body || body.id == null) throw TypeError('Expected body with id')
      requireFinite('body', body.x, body.y)
      const next = {
        id: body.id,
        kind: body.kind === 'circle' || (body.r != null && body.w == null) ? 'circle' : 'aabb',
        x: body.x,
        y: body.y,
        w: body.w ?? 0,
        h: body.h ?? 0,
        r: body.r ?? 0,
        layers: bodyLayers(body),
        mask: bodyMask(body),
        sensor: !!body.sensor,
        oneWay: !!body.oneWay,
        data: body.data,
      }
      if (next.kind === 'circle') {
        requireFinite('radius', next.r)
        if (!(next.r >= 0)) throw RangeError('Expected non-negative radius')
      } else {
        requireFinite('size', next.w, next.h)
        if (!(next.w >= 0 && next.h >= 0)) throw RangeError('Expected non-negative size')
      }
      bodies.set(next.id, next)
      sync(next.id, next)
      return next
    },
    delete(id) {
      if (!bodies.delete(id)) return false
      index.remove(id)
      return true
    },
    get(id) {
      return bodies.get(id) ?? null
    },
    /** Discrete overlaps for one body. Sensors included; `sensor` marks either side. */
    overlaps(id, out = []) {
      const a = bodies.get(id)
      if (!a) return out
      const box = boundsOf(a)
      const ids = candidatesFor(box)
      for (const bid of ids) {
        if (bid === id) continue
        const b = bodies.get(bid)
        if (!b || !bodiesMasked(a, b)) continue
        if (!overlapShapes(shapeFromBody(a), shapeFromBody(b))) continue
        out.push({a: id, b: bid, sensor: a.sensor || b.sensor})
      }
      return out
    },
    /** All masked overlapping pairs (idA < idB when both comparable strings/numbers). */
    pairs(out = []) {
      const seen = new Set()
      for (const a of bodies.values()) {
        const box = boundsOf(a)
        const ids = candidatesFor(box)
        for (const bid of ids) {
          if (bid === a.id) continue
          const b = bodies.get(bid)
          if (!b || !bodiesMasked(a, b)) continue
          const lo = a.id < bid ? a.id : bid
          const hi = a.id < bid ? bid : a.id
          const key = lo + '\0' + hi
          if (seen.has(key)) continue
          if (!overlapShapes(shapeFromBody(a), shapeFromBody(b))) continue
          seen.add(key)
          out.push({a: lo, b: hi, sensor: a.sensor || b.sensor})
        }
      }
      return out
    },
    /**
     * Raycast against AABBs (circles use their bounds AABB for broadphase,
     * then exact circle hit). Earliest hit wins.
     */
    raycast(ox, oy, dx, dy, maxDist = 1, opts = {}) {
      requireFinite('raycast', ox, oy, dx, dy, maxDist)
      if (!(maxDist >= 0)) return null
      const len = Math.hypot(dx, dy)
      if (len < EPS) return null
      const ux = dx / len
      const uy = dy / len
      const reach = maxDist
      const minX = Math.min(ox, ox + ux * reach)
      const minY = Math.min(oy, oy + uy * reach)
      const box = {
        x: minX,
        y: minY,
        w: Math.abs(ux * reach),
        h: Math.abs(uy * reach),
      }
      // Pad zero-thickness segment.
      if (box.w < EPS) box.w = EPS
      if (box.h < EPS) box.h = EPS
      let best = null
      const ids = candidatesFor(box)
      for (const id of ids) {
        const body = bodies.get(id)
        if (!filterHit(body, opts)) continue
        let hit = null
        if (body.kind === 'circle') {
          // Quadratic ray-circle.
          const fx = ox - body.x
          const fy = oy - body.y
          const a = ux * ux + uy * uy
          const b = 2 * (fx * ux + fy * uy)
          const c = fx * fx + fy * fy - body.r * body.r
          const disc = b * b - 4 * a * c
          if (disc < 0) continue
          const s = Math.sqrt(disc)
          const t0 = (-b - s) / (2 * a)
          if (t0 < 0 || t0 > reach) continue
          const t = t0
          const hx = ox + ux * t
          const hy = oy + uy * t
          let nx = hx - body.x
          let ny = hy - body.y
          const nl = Math.hypot(nx, ny) || 1
          nx /= nl
          ny /= nl
          hit = {t, x: hx, y: hy, nx, ny, id}
        } else {
          const raw = raycastAabb(ox, oy, ux, uy, reach, body)
          if (!raw) continue
          hit = {t: raw.t, x: raw.x, y: raw.y, nx: raw.nx, ny: raw.ny, id}
        }
        if (!best || hit.t < best.t) best = hit
      }
      return best
    },
    /**
     * Sweep an AABB (or body id) by (dx,dy) against static rects.
     * Sensors skipped unless includeSensors. One-way floors filtered.
     */
    sweep(mover, dx, dy, opts = {}) {
      requireFinite('sweep delta', dx, dy)
      let box
      let selfId = null
      if (typeof mover === 'object' && mover != null && mover.id != null && mover.w == null && bodies.has(mover.id)) {
        const b = bodies.get(mover.id)
        box = {x: b.x, y: b.y, w: b.w, h: b.h}
        selfId = mover.id
      } else if (typeof mover === 'string' || typeof mover === 'number') {
        const b = bodies.get(mover)
        if (!b) return null
        if (b.kind === 'circle') throw TypeError('sweep expects an AABB body')
        box = {x: b.x, y: b.y, w: b.w, h: b.h}
        selfId = mover
      } else {
        requireFinite('mover', mover.x, mover.y, mover.w, mover.h)
        box = {x: mover.x, y: mover.y, w: mover.w, h: mover.h}
        selfId = mover.id ?? null
      }
      const swept = {
        x: Math.min(box.x, box.x + dx),
        y: Math.min(box.y, box.y + dy),
        w: box.w + Math.abs(dx),
        h: box.h + Math.abs(dy),
      }
      let best = null
      const ids = candidatesFor(swept)
      const ignore = opts.ignore ? new Set(opts.ignore) : new Set()
      if (selfId != null) ignore.add(selfId)
      const moverBody =
        selfId != null
          ? bodies.get(selfId)
          : typeof mover === 'object' && mover != null && mover.id == null
            ? mover
            : typeof mover === 'object' && mover != null && bodies.has(mover.id)
              ? bodies.get(mover.id)
              : null
      for (const id of ids) {
        const body = bodies.get(id)
        if (!filterHit(body, {...opts, ignore})) continue
        if (moverBody && !bodiesMasked(moverBody, body)) continue
        if (body.kind === 'circle') continue // static rect sweep only
        const hit = sweepAabb(box, dx, dy, body)
        if (!hit) continue
        if (tangentFloorSkips(box, dy, body, hit)) continue
        if (!oneWayAllows(body, box, hit, dy)) continue
        const tagged = {t: hit.t, nx: hit.nx, ny: hit.ny, x: hit.x, y: hit.y, id}
        if (!best || tagged.t < best.t || (tagged.t === best.t && String(tagged.id) < String(best.id))) {
          best = tagged
        }
      }
      return best
    },
    /**
     * Platform motion: integrate intent (dx,dy) with slide or bounce against solids.
     * One-way floors honored. Returns pose, residual velocity intent, hits, grounded.
     */
    move(bodyOrId, dx, dy, opts = {}) {
      const response = opts.response ?? 'slide'
      const iterations = opts.iterations ?? 3
      const restitution = opts.restitution ?? 1
      const skin = opts.skin ?? 0
      let body =
        typeof bodyOrId === 'object' && bodyOrId && bodyOrId.id != null && bodies.has(bodyOrId.id)
          ? bodies.get(bodyOrId.id)
          : typeof bodyOrId === 'string' || typeof bodyOrId === 'number'
            ? bodies.get(bodyOrId)
            : null
      let box
      if (body) {
        if (body.kind === 'circle') throw TypeError('move expects an AABB body')
        box = {x: body.x, y: body.y, w: body.w, h: body.h}
      } else if (bodyOrId && typeof bodyOrId === 'object') {
        requireFinite('mover', bodyOrId.x, bodyOrId.y, bodyOrId.w, bodyOrId.h)
        box = {x: bodyOrId.x, y: bodyOrId.y, w: bodyOrId.w, h: bodyOrId.h}
        body = bodyOrId
      } else {
        throw TypeError('Expected body or id')
      }

      let remX = dx
      let remY = dy
      const hits = []
      let grounded = false
      const ignore = new Set(opts.ignore ?? [])
      if (body.id != null) ignore.add(body.id)

      // Each consecutive contact starts at the previous impact position.
      box.layers = bodyLayers(body)
      box.mask = bodyMask(body)
      let velocityX = dx, velocityY = dy
      for (let i = 0; i < iterations; i++) {
        if (Math.abs(remX) < EPS && Math.abs(remY) < EPS) break
        const hit = api.sweep(box, remX, remY, {...opts, ignore})
        if (!hit) {
          box.x += remX
          box.y += remY
          remX = 0
          remY = 0
          break
        }
        const len = Math.hypot(remX, remY) || 1
        const t = Math.max(0, hit.t - skin / len)
        box.x += remX * t
        box.y += remY * t
        hits.push(hit)
        if (hit.ny === -1) grounded = true
        if (response === 'stop') {
          velocityX = velocityY = 0
          remX = 0
          remY = 0
          break
        }
        const rest = 1 - t
        let rx = remX * rest
        let ry = remY * rest
        const dot = rx * hit.nx + ry * hit.ny
        if (response === 'bounce') {
          rx = (rx - 2 * dot * hit.nx) * restitution
          ry = (ry - 2 * dot * hit.ny) * restitution
        } else if (dot < 0) {
          rx -= dot * hit.nx
          ry -= dot * hit.ny
        }
        const vn = velocityX * hit.nx + velocityY * hit.ny
        if (vn < 0) {
          const k = response === 'bounce' ? 1 + restitution : 1
          velocityX -= k * vn * hit.nx
          velocityY -= k * vn * hit.ny
        }
        remX = rx
        remY = ry
        // Nudge out of surface to avoid re-hit at t=0
        box.x += hit.nx * EPS * 8
        box.y += hit.ny * EPS * 8
      }

      if (body.id != null && bodies.has(body.id)) {
        const stored = bodies.get(body.id)
        stored.x = box.x
        stored.y = box.y
        sync(body.id, stored)
      }

      return {
        x: box.x,
        y: box.y,
        dx: velocityX,
        dy: velocityY,
        hits,
        grounded,
      }
    },
  }

  return api
}
