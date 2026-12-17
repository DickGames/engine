// Lightweight 2D platform character. Top-left origin, Y+ down. No imports.

const EPS = 1e-8

function requireFinite(label, ...vals) {
  for (const v of vals) {
    if (typeof v !== 'number' || !Number.isFinite(v))
      throw new RangeError('Expected finite ' + label)
  }
}

function requireSize(label, v) {
  requireFinite(label, v)
  if (!(v >= 0)) throw new RangeError('Expected non-negative ' + label)
  return v
}

function surfDx(s) {
  return s.dx == null ? 0 : s.dx
}

function surfDy(s) {
  return s.dy == null ? 0 : s.dy
}

/** Walkable Y on a slope AABB at world x (clamped to span). up=/ down=\ */
function slopeSurfaceY(s, wx) {
  const t = s.w > 0 ? Math.min(1, Math.max(0, (wx - s.x) / s.w)) : 0
  return s.slope === 'up' ? s.y + s.h * (1 - t) : s.y + s.h * t
}

function overlapsX(ax, aw, bx, bw) {
  return ax < bx + bw && ax + aw > bx
}

function overlaps(ax, ay, aw, ah, bx, by, bw, bh) {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by
}

/**
 * Earliest swept AABB hit vs solid. Outward normal on the obstacle.
 * One-way: top landings only while moving down from above (unless dropping).
 */
function sweepSolid(mx, my, mw, mh, dx, dy, s, dropping) {
  const {x: ox, y: oy, w: ow, h: oh} = s

  if (overlaps(mx, my, mw, mh, ox, oy, ow, oh)) {
    if (s.oneWay) {
      if (dropping || !(dy > EPS)) return null
      if (my + mh > oy + EPS) return null
    }
    const left = mx + mw - ox
    const right = ox + ow - mx
    const top = my + mh - oy
    const bottom = oy + oh - my
    let nx = 0
    let ny = 0
    if (Math.min(top, bottom) <= Math.min(left, right)) ny = top < bottom ? -1 : 1
    else nx = left < right ? -1 : 1
    if (s.oneWay && ny !== -1) return null
    return {t: 0, nx, ny}
  }

  const ex = ox - mw
  const ey = oy - mh
  const ew = ow + mw
  const eh = oh + mh
  let tMin = 0
  let tMax = 1
  let nx = 0
  let ny = 0

  if (Math.abs(dx) < EPS) {
    if (mx < ex || mx > ex + ew) return null
  } else {
    const inv = 1 / dx
    let t1 = (ex - mx) * inv
    let t2 = (ex + ew - mx) * inv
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

  if (Math.abs(dy) < EPS) {
    if (my < ey || my > ey + eh) return null
  } else {
    const inv = 1 / dy
    let t1 = (ey - my) * inv
    let t2 = (ey + eh - my) * inv
    let n1 = -1
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
      n1 = 1
    }
    if (t1 >= tMin) {
      tMin = t1
      nx = 0
      ny = n1
    }
    if (t2 < tMax) tMax = t2
    if (tMin > tMax) return null
  }

  if (tMin < 0 || tMin > 1) return null
  if (tMin === 0 && nx === 0 && ny === 0) return null

  if (s.oneWay) {
    if (dropping || ny !== -1 || !(dy > EPS)) return null
    if (my + mh > oy + EPS) return null
  }
  return {t: tMin, nx, ny}
}

function earliestSolid(mx, my, mw, mh, dx, dy, solids, dropping) {
  let best = null
  for (const s of solids) {
    const hit = sweepSolid(mx, my, mw, mh, dx, dy, s, dropping)
    if (!hit) continue
    if (
      !best ||
      hit.t < best.t - EPS ||
      (Math.abs(hit.t - best.t) <= EPS && String(s.id) < String(best.id))
    ) {
      best = {t: hit.t, nx: hit.nx, ny: hit.ny, id: s.id}
    }
  }
  return best
}

function readSurfaces(surfaces) {
  if (surfaces == null) return {solids: [], slopes: []}
  if (!Array.isArray(surfaces)) throw new TypeError('Expected surfaces array')
  const solids = []
  const slopes = []
  for (const s of surfaces) {
    if (!s || typeof s !== 'object' || s.id == null)
      throw new TypeError('Expected surface with id')
    requireFinite('surface', s.x, s.y, s.w, s.h)
    if (!(s.w >= 0 && s.h >= 0)) throw new RangeError('Expected non-negative surface size')
    requireFinite('surface delta', surfDx(s), surfDy(s))
    if (s.slope === 'up' || s.slope === 'down') slopes.push(s)
    else solids.push(s)
  }
  return {solids, slopes}
}

function findById(list, id) {
  for (const s of list) if (s.id === id) return s
  return null
}

/** Park mover flush on the hit face (top-left AABB, Y+ down). */
function parkOnHit(cx, cy, cw, ch, hit, solid) {
  if (hit.nx === -1) return {x: solid.x - cw, y: cy}
  if (hit.nx === 1) return {x: solid.x + solid.w, y: cy}
  if (hit.ny === -1) return {x: cx, y: solid.y - ch}
  if (hit.ny === 1) return {x: cx, y: solid.y + solid.h}
  return {x: cx, y: cy}
}

/**
 * Independent platform character controller.
 * @param {{x:number,y:number,width:number,height:number}} pose top-left AABB
 */
export function createCharacter({x, y, width, height} = {}) {
  requireFinite('pose', x, y, width, height)
  requireSize('width', width)
  requireSize('height', height)

  let cx = x
  let cy = y
  const cw = width
  const ch = height
  let grounded = false
  let support = null
  let dropping = false

  function applySlope(slopes, prevY, dy, prevSupport) {
    const fx = cx + cw * 0.5
    const prevFeet = prevY + ch
    let best = null
    for (const s of slopes) {
      if (!overlapsX(cx, cw, s.x, s.w)) continue
      if (fx < s.x - EPS || fx > s.x + s.w + EPS) continue
      const sy = slopeSurfaceY(s, fx)
      const feet = cy + ch
      // Stay glued while this slope was support; land when the step crosses the line.
      const stick = prevSupport === s.id
      const near = Math.abs(feet - sy) <= 1
      const cross = dy > EPS && prevFeet <= sy + EPS && feet >= sy - EPS
      if (!(stick || near || cross)) continue
      if (!best || sy < best.sy) best = {id: s.id, sy}
    }
    if (!best) return false
    cy = best.sy - ch
    grounded = true
    support = best.id
    return true
  }

  function clearDrop(solids) {
    if (!dropping) return
    for (const s of solids) {
      if (!s.oneWay) continue
      if (overlaps(cx, cy, cw, ch, s.x, s.y, s.w, s.h)) return
      if (cy + ch <= s.y + EPS && overlapsX(cx, cw, s.x, s.w)) return
    }
    dropping = false
  }

  function move(dx, dy, surfaces) {
    requireFinite('delta', dx, dy)
    const {solids, slopes} = readSurfaces(surfaces)
    const prevSupport = support
    const prevY = cy

    if (support != null) {
      const carrier = findById(solids, support) || findById(slopes, support)
      if (carrier) {
        cx += surfDx(carrier)
        cy += surfDy(carrier)
      }
    }

    grounded = false
    support = null

    if (Math.abs(dx) > EPS) {
      const hit = earliestSolid(cx, cy, cw, ch, dx, 0, solids, dropping)
      if (hit && hit.nx !== 0) {
        const s = findById(solids, hit.id)
        const p = parkOnHit(cx, cy, cw, ch, hit, s)
        cx = p.x
      } else cx += dx
    }

    if (Math.abs(dy) > EPS) {
      const hit = earliestSolid(cx, cy, cw, ch, 0, dy, solids, dropping)
      if (hit) {
        const s = findById(solids, hit.id)
        if (hit.ny !== 0) {
          const p = parkOnHit(cx, cy, cw, ch, hit, s)
          cy = p.y
          if (hit.ny === -1) {
            grounded = true
            support = hit.id
          }
        }
      } else cy += dy
    }

    if (slopes.length) applySlope(slopes, prevY, dy, prevSupport)

    if (!grounded && dy >= -EPS) {
      const feet = cy + ch
      for (const s of solids) {
        if (s.oneWay && dropping) continue
        if (!overlapsX(cx, cw, s.x, s.w)) continue
        if (Math.abs(feet - s.y) <= 0.5 + EPS) {
          cy = s.y - ch
          grounded = true
          support = s.id
          break
        }
      }
    }

    clearDrop(solids)
    return {x: cx, y: cy, grounded, support}
  }

  function dropThrough() {
    dropping = true
    grounded = false
    support = null
  }

  return {move, dropThrough}
}

function polyCross(ax, ay, bx, by) {
  return ax * by - ay * bx
}

function requirePose(pose, label) {
  if (!pose || typeof pose !== 'object') throw TypeError('Expected ' + label + ' pose')
  if (
    typeof pose.x !== 'number' ||
    typeof pose.y !== 'number' ||
    typeof pose.angle !== 'number'
  ) {
    throw TypeError('Expected ' + label + ' pose')
  }
  requireFinite(label + ' pose', pose.x, pose.y, pose.angle)
  return pose
}

/** CCW convex hull in local space; reject reflex and colinear vertices. */
function validateConvexHull(points) {
  if (!Array.isArray(points) || points.length < 3)
    throw new RangeError('Expected at least three hull points')
  let totalTurn = 0
  const n = points.length
  for (let i = 0; i < n; i++) {
    const prev = points[(i + n - 1) % n]
    const curr = points[i]
    const next = points[(i + 1) % n]
    if (!Array.isArray(prev) || prev.length < 2 || !Array.isArray(curr) || curr.length < 2)
      throw new TypeError('Expected hull vertices as [x,y]')
    requireFinite('hull point', prev[0], prev[1], curr[0], curr[1], next[0], next[1])
    const e1x = curr[0] - prev[0]
    const e1y = curr[1] - prev[1]
    const e2x = next[0] - curr[0]
    const e2y = next[1] - curr[1]
    const len1 = Math.hypot(e1x, e1y)
    const len2 = Math.hypot(e2x, e2y)
    if (len1 <= EPS || len2 <= EPS)
      throw new RangeError('Convex hull has a degenerate edge')
    const c = polyCross(e1x, e1y, e2x, e2y)
    const d = e1x * e2x + e1y * e2y
    const tol = EPS * len1 * len2
    // Strict left turns only (Y+ down CCW). Colinear counts as non-convex.
    if (c <= tol) throw new RangeError('Convex hull must be convex')
    totalTurn += Math.atan2(c, d)
  }
  if (Math.abs(totalTurn - 2 * Math.PI) > 1e-4)
    throw new RangeError('Convex hull must be a simple convex polygon')
  return Object.freeze(points.map(p => Object.freeze([p[0], p[1]])))
}

/** pose.x/y place local origin; rotate about local anchor (ax, ay). Y+ down. */
function localToWorldXY(lx, ly, pose, ax, ay) {
  const cos = Math.cos(pose.angle)
  const sin = Math.sin(pose.angle)
  const rx = lx - ax
  const ry = ly - ay
  return [
    pose.x + ax + cos * rx - sin * ry,
    pose.y + ay + sin * rx + cos * ry,
  ]
}

function worldToLocalXY(wx, wy, pose, ax, ay) {
  const cos = Math.cos(pose.angle)
  const sin = Math.sin(pose.angle)
  const dx = wx - (pose.x + ax)
  const dy = wy - (pose.y + ay)
  return [ax + cos * dx + sin * dy, ay - sin * dx + cos * dy]
}

function outwardNormal(ax, ay, bx, by) {
  const ex = bx - ax
  const ey = by - ay
  const len = Math.hypot(ex, ey) || 1
  return [ey / len, -ex / len]
}

function slopeAllows(nx, ny, maxSlope) {
  const dot = nx * 0 + ny * -1
  return dot >= Math.cos(maxSlope) - EPS
}

function projectOnSegment(px, py, ax, ay, bx, by) {
  const ex = bx - ax
  const ey = by - ay
  const len2 = ex * ex + ey * ey
  if (len2 <= EPS * EPS) return {u: 0, x: ax, y: ay, dist: Math.hypot(px - ax, py - ay)}
  let u = ((px - ax) * ex + (py - ay) * ey) / len2
  u = Math.min(1, Math.max(0, u))
  const x = ax + ex * u
  const y = ay + ey * u
  return {u, x, y, dist: Math.hypot(px - x, py - y)}
}

function findWalkableSupport(wx, wy, pose, hull, ax, ay, maxSlope, contactTol, piece = 0) {
  let best = null
  const n = hull.length
  for (let i = 0; i < n; i++) {
    const aL = hull[i]
    const bL = hull[(i + 1) % n]
    const aW = localToWorldXY(aL[0], aL[1], pose, ax, ay)
    const bW = localToWorldXY(bL[0], bL[1], pose, ax, ay)
    const [nx, ny] = outwardNormal(aW[0], aW[1], bW[0], bW[1])
    if (!slopeAllows(nx, ny, maxSlope)) continue
    const proj = projectOnSegment(wx, wy, aW[0], aW[1], bW[0], bW[1])
    if (proj.dist > contactTol) continue
    const side = polyCross(bW[0] - aW[0], bW[1] - aW[1], wx - aW[0], wy - aW[1])
    if (side > contactTol) continue
    const rank = proj.y * 1e6 + proj.x * 1e3 + piece * 1e2 + i
    if (!best || rank < best.rank) {
      const local = worldToLocalXY(proj.x, proj.y, pose, ax, ay)
      best = {
        rank,
        piece,
        edge: i,
        u: proj.u,
        footX: proj.x,
        footY: proj.y,
        localFootX: local[0],
        localFootY: local[1],
        nx,
        ny,
      }
    }
  }
  return best
}

function findWalkableSupportCompound(wx, wy, pose, hulls, ax, ay, maxSlope, contactTol) {
  let best = null
  for (let p = 0; p < hulls.length; p++) {
    const hit = findWalkableSupport(wx, wy, pose, hulls[p], ax, ay, maxSlope, contactTol, p)
    if (hit && (!best || hit.rank < best.rank)) best = hit
  }
  return best
}

function resolveHullOptions({hull, hulls} = {}) {
  const hasHull = hull !== undefined && hull !== null
  const hasHulls = hulls !== undefined && hulls !== null
  if (hasHull && hasHulls) {
    throw new TypeError('Expected hull or hulls, not both')
  }
  if (!hasHull && !hasHulls) {
    throw new TypeError('Expected hull or hulls')
  }
  let list
  if (hasHulls) {
    if (!Array.isArray(hulls) || hulls.length === 0)
      throw new RangeError('Expected nonempty hulls array')
    list = hulls.map((h, i) => {
      if (!Array.isArray(h)) throw new TypeError('Expected hulls[' + i + '] array')
      return validateConvexHull(h)
    })
  } else {
    list = [validateConvexHull(hull)]
  }
  return {hulls: list}
}

/**
 * Opt-in rider on a rigid convex polygon platform: store foot contact, apply
 * translation/rotation about a local anchor between prev/next poses, honor slope
 * limits, jump detach, revision stale, and teleport (detach without ride; snap
 * reacquisition is a distinct later step).
 */
export function createPolygonMovingSupport({
  hull,
  hulls,
  anchorX = 0,
  anchorY = 0,
  maxSlope = Math.PI / 3,
  contactTol = 0.75,
  teleportDist = 512,
  teleportAngle = Math.PI,
} = {}) {
  const {hulls: hullParts} = resolveHullOptions({hull, hulls})
  const points = hullParts[0]
  requireFinite('anchor', anchorX, anchorY)
  if (!(maxSlope >= 0 && maxSlope <= Math.PI / 2)) throw RangeError('Expected maxSlope in [0, π/2]')
  requireFinite('contactTol', contactTol)
  if (!(contactTol >= 0)) throw RangeError('Expected non-negative contactTol')
  requireFinite('teleportDist', teleportDist)
  if (!(teleportDist >= 0)) throw RangeError('Expected non-negative teleportDist')
  requireFinite('teleportAngle', teleportAngle)
  if (!(teleportAngle >= 0)) throw RangeError('Expected non-negative teleportAngle')
  const ax = anchorX
  const ay = anchorY

  function walkableAt(wx, wy, pose) {
    return findWalkableSupportCompound(wx, wy, pose, hullParts, ax, ay, maxSlope, contactTol)
  }

  return {
    hull: points,
    hulls: hullParts,
    anchorX: ax,
    anchorY: ay,
    createRiderState(revision = 0) {
      if (!Number.isInteger(revision) || revision < 0)
        throw RangeError('Expected non-negative integer revision')
      return {
        revision,
        attached: false,
        piece: 0,
        edge: -1,
        u: 0,
        localFootX: 0,
        localFootY: 0,
      }
    },
    /**
     * @param {object} state mutable rider state from createRiderState
     * @param {{prev:object,next:object,revision?:number}} platform rigid poses
     * @param {{footX:number,footY:number,jump?:boolean,dropThrough?:boolean}} contact world foot
     * @param {{snap?:boolean}} [opts] snap to walkable surface when detached
     */
    step(state, platform, contact, opts = {}) {
      if (!state || typeof state !== 'object') throw TypeError('Expected rider state')
      if (!platform || typeof platform !== 'object') throw TypeError('Expected platform poses')
      const prev = requirePose(platform.prev, 'prev')
      const next = requirePose(platform.next, 'next')
      if (!contact || typeof contact !== 'object') throw TypeError('Expected foot contact')
      requireFinite('foot', contact.footX, contact.footY)
      const platformRevision =
        platform.revision == null ? state.revision : platform.revision
      if (!Number.isInteger(platformRevision) || platformRevision < 0)
        throw RangeError('Expected non-negative integer platform revision')

      let footX = contact.footX
      let footY = contact.footY
      const result = {
        footX,
        footY,
        attached: false,
        stale: false,
        teleported: false,
        jumped: false,
        droppedThrough: false,
      }

      if (contact.jump === true) {
        state.attached = false
        state.piece = 0
        state.edge = -1
        result.jumped = true
        return result
      }

      // Optional one-frame drop signal: detach and skip bind/snap this step.
      // Feet stay at contact; no ride displacement. Jump/revision/teleport unchanged.
      if (contact.dropThrough === true) {
        state.attached = false
        state.piece = 0
        state.edge = -1
        result.droppedThrough = true
        result.footX = footX
        result.footY = footY
        result.attached = false
        return result
      }

      const poseJump = Math.hypot(next.x - prev.x, next.y - prev.y)
      const angleJump = Math.atan2(
        Math.sin(next.angle - prev.angle),
        Math.cos(next.angle - prev.angle),
      )
      if (poseJump > teleportDist || Math.abs(angleJump) > teleportAngle)
        result.teleported = true

      if (
        state.attached &&
        platform.revision != null &&
        platform.revision !== state.revision
      ) {
        state.attached = false
        state.piece = 0
        state.edge = -1
        result.stale = true
        result.footX = footX
        result.footY = footY
        result.attached = false
        return result
      }

      // Teleport clears attachment without applying next-pose ride displacement.
      // Reacquisition (snap/bind) must happen on a later step, not this one.
      if (result.teleported) {
        state.attached = false
        state.piece = 0
        state.edge = -1
        result.attached = false
        result.footX = footX
        result.footY = footY
        return result
      }

      if (state.attached) {
        const [prevWx, prevWy] = localToWorldXY(
          state.localFootX,
          state.localFootY,
          prev,
          ax,
          ay,
        )
        const atPrevContact =
          Math.hypot(contact.footX - prevWx, contact.footY - prevWy) <= EPS
        let hit
        if (atPrevContact) {
          const [rwx, rwy] = localToWorldXY(
            state.localFootX,
            state.localFootY,
            next,
            ax,
            ay,
          )
          hit = walkableAt(rwx, rwy, next)
        } else {
          hit = walkableAt(contact.footX, contact.footY, next)
        }
        if (!hit) {
          state.attached = false
          state.piece = 0
          state.edge = -1
          footX = contact.footX
          footY = contact.footY
        } else {
          footX = hit.footX
          footY = hit.footY
          state.piece = hit.piece
          state.edge = hit.edge
          state.u = hit.u
          state.localFootX = hit.localFootX
          state.localFootY = hit.localFootY
          state.revision = platformRevision
          state.attached = true
          result.attached = true
        }
      } else if (opts.snap === true) {
        const snap = walkableAt(footX, footY, next)
        if (snap) {
          footX = snap.footX
          footY = snap.footY
          state.attached = true
          state.piece = snap.piece
          state.edge = snap.edge
          state.u = snap.u
          state.localFootX = snap.localFootX
          state.localFootY = snap.localFootY
          state.revision = platformRevision
          result.attached = true
        }
      } else {
        const bind = walkableAt(footX, footY, prev)
        if (bind) {
          state.attached = true
          state.piece = bind.piece
          state.edge = bind.edge
          state.u = bind.u
          state.localFootX = bind.localFootX
          state.localFootY = bind.localFootY
          state.revision = platformRevision
          const [rwx, rwy] = localToWorldXY(
            state.localFootX,
            state.localFootY,
            next,
            ax,
            ay,
          )
          const hold = walkableAt(rwx, rwy, next)
          if (hold) {
            footX = hold.footX
            footY = hold.footY
            state.piece = hold.piece
            state.edge = hold.edge
            state.u = hold.u
            state.localFootX = hold.localFootX
            state.localFootY = hold.localFootY
            result.attached = true
          } else {
            state.attached = false
            state.piece = 0
            result.attached = false
          }
        }
      }

      result.footX = footX
      result.footY = footY
      result.attached = state.attached
      return result
    },
  }
}
