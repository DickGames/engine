// Grid A* on [x,z] metres. passable(x,z) owns clearance; no game imports.

function clear(a, b, passable, sample = .1) {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const len = Math.hypot(dx, dz)
  if (len === 0) return passable(a[0], a[1])
  const n = Math.max(1, Math.ceil(len / sample))
  if(n>4096)return false
  for (let i = 1; i <= n; i++) {
    const t = i / n
    if (!passable(a[0] + dx * t, a[1] + dz * t)) return false
  }
  return true
}

function smooth(path, passable) {
  if (path.length < 3) return path
  const out = [path[0]]
  for (let i = 0; i < path.length - 1;) {
    let j = path.length - 1
    while (j > i + 1 && !clear(path[i], path[j], passable)) j--
    out.push(path[j])
    i = j
  }
  return out
}

const DIRS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
]

/** Waypoints [x,z] after start, [] if already there, null if unreachable. */
export function pointRoute(from, to, passable, { step = .32, radius = .2, limit = 3000 } = {}) {
  const [fx, fz] = from, [tx, tz] = to
  if (![fx, fz, tx, tz, step, radius, limit].every(Number.isFinite) || step <= 0 || radius < 0 || limit < 1)
    return null

  const goalDist = (x, z) => Math.hypot(tx - x, tz - z)
  const heur = (x, z) => Math.max(0, goalDist(x, z) - radius)
  if (goalDist(fx, fz) <= radius) return []

  if (radius<=step && passable(tx, tz) && clear(from, to, passable)) return [to]

  const d0 = goalDist(fx, fz)
  if (d0 > radius) {
    const t = (d0 - radius) / d0
    const approach = [fx + (tx - fx) * t, fz + (tz - fz) * t]
    if (passable(approach[0], approach[1]) && clear(from, approach, passable)) return [approach]
  }

  const ix0 = Math.round(fx / step), iz0 = Math.round(fz / step)
  const key = (ix, iz) => ix + ',' + iz
  const world = (ix, iz) => [ix * step, iz * step]

  const gScore = new Map([[key(ix0, iz0), 0]])
  const parent = new Map()
  const open = [{ ix: ix0, iz: iz0, g: 0, f: heur(ix0 * step, iz0 * step) }]

  let expanded = 0
  let best = null

  while (open.length) {
    let bestI = 0
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bestI].f) bestI = i
    const cur = open[bestI]
    open[bestI] = open[open.length - 1]
    open.pop()

    const ck = key(cur.ix, cur.iz)
    if (cur.g > (gScore.get(ck) ?? Infinity)) continue
    if (++expanded > limit) return null

    const [cx, cz] = world(cur.ix, cur.iz)
    if (goalDist(cx, cz) <= radius) {
      best = ck
      break
    }

    for (const [dx, dz, w] of DIRS) {
      const nix = cur.ix + dx, niz = cur.iz + dz
      const [nx, nz] = world(nix, niz)
      if (!passable(nx, nz)) continue
      if (dx && dz) {
        const sideA = world(cur.ix + dx, cur.iz)
        const sideB = world(cur.ix, cur.iz + dz)
        if (!passable(sideA[0], sideA[1]) || !passable(sideB[0], sideB[1])) continue
      }
      if(!clear(cur.g===0?from:[cx,cz],[nx,nz],passable))continue
      const nk = key(nix, niz)
      const ng = cur.g + w * step
      if (ng >= (gScore.get(nk) ?? Infinity)) continue
      gScore.set(nk, ng)
      parent.set(nk, ck)
      open.push({ ix: nix, iz: niz, g: ng, f: ng + heur(nx, nz) })
    }
  }

  if (!best) return null

  const cells = []
  for (let k = best; ; k = parent.get(k)) {
    const [ix, iz] = k.split(',').map(Number)
    cells.push(world(ix, iz))
    if (k === key(ix0, iz0)) break
  }
  cells.reverse()

  if (cells.length === 1) {
    let end = cells[0]
    if (radius<=step && passable(tx, tz) && clear(from, to, passable)) end = to
    if (end[0] === fx && end[1] === fz) return []
    return clear(from, end, passable) ? [end] : null
  }

  cells[0] = from
  const last = cells[cells.length - 1]
  if (radius<=step && passable(tx, tz) && clear(last, to, passable) && (last[0] !== tx || last[1] !== tz))
    cells.push(to)

  return smooth(cells, passable).slice(1)
}
