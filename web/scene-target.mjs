// Projected hit circles and ballistic arcs. Screen px / world units only.

export function hitTarget(targets, x, y, touch = false) {
  const minR = touch ? 22 : 10
  let best = null, bestDist = Infinity, bestDepth = Infinity
  for (const t of targets) {
    const r = Math.max(t.r ?? 0, minR)
    const dist = Math.hypot(t.x - x, t.y - y)
    if (dist > r) continue
    const depth = t.depth ?? Infinity
    if (dist < bestDist || (dist === bestDist && depth < bestDepth)) {
      best = t
      bestDist = dist
      bestDepth = depth
    }
  }
  return best
}

export function throwArc(origin, velocity, gravity, ground, step = .05) {
  const [ox, oy, oz] = origin, [vx, vy, vz] = velocity
  const path = [], maxT = 3
  if (!Number.isFinite(step) || step < .001) return []
  let prev = null, prevH = 0
  for (let i = 0, t = 0; ; i++, t = Math.min(i * step, maxT)) {
    const x = ox + vx * t
    const y = oy + vy * t - .5 * gravity * t * t
    const z = oz + vz * t
    const gy = ground(x, z)
    const h = y - gy
    if (h <= 0) {
      if (!prev) {
        path.push([x, gy, z])
        return path
      }
      const a = prevH / (prevH - h)
      const ix = prev[0] + (x - prev[0]) * a
      const iy = prev[1] + (y - prev[1]) * a
      const iz = prev[2] + (z - prev[2]) * a
      path.push([ix, iy, iz])
      return path
    }
    const p = [x, y, z]
    path.push(p)
    prev = p
    prevH = h
    if (t >= maxT) return path
  }
}
