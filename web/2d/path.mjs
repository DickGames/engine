// Deterministic orthogonal grid navigation. Zero dependencies.
// costs: Uint8Array — 0 blocked, 1–255 enter cost. Neighbors: up, left, right, down.
// Dijkstra/A* ties: lowest linear index; equal g keeps first parent. Work arrays reused.

const UNREACHABLE = 0xffffffff

function requireSize(n, label) {
  if (!Number.isInteger(n) || n <= 0) throw new RangeError('Expected positive integer ' + label)
  return n
}

function requireCell(i, cells, label) {
  if (!Number.isInteger(i)) throw new TypeError('Expected integer ' + label)
  if (i < 0 || i >= cells) throw new RangeError(label + ' out of range')
  return i
}

function requireCosts(costs, cells) {
  if (!(costs instanceof Uint8Array)) throw new TypeError('Expected Uint8Array costs')
  if (costs.length !== cells) throw new RangeError('Expected costs length ' + cells)
  return costs
}

/** Supercover-style orthogonal/diagonal steps via Bresenham; blockers are cost 0. */
function lineClear(width, from, to, costs) {
  let x0 = from % width
  let y0 = (from / width) | 0
  const x1 = to % width
  const y1 = (to / width) | 0
  const dx = Math.abs(x1 - x0)
  const dy = Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx - dy
  for (;;) {
    if (x0 === x1 && y0 === y1) return true
    const e2 = err << 1
    let stepped = false
    if (e2 > -dy) {
      err -= dy
      x0 += sx
      stepped = true
    }
    if (e2 < dx) {
      err += dx
      y0 += sy
      stepped = true
    }
    if (!stepped) return true
    if (x0 === x1 && y0 === y1) return true
    if (costs[y0 * width + x0] === 0) return false
  }
}

export function createGrid(width, height) {
  const w = requireSize(width, 'width')
  const h = requireSize(height, 'height')
  const cells = w * h
  const dist = new Uint32Array(cells)
  const parent = new Int32Array(cells)
  const settled = new Uint8Array(cells)
  const open = new Uint8Array(cells)

  function neighbors(i, visit) {
    const x = i % w
    const y = (i / w) | 0
    if (y > 0) visit(i - w)
    if (x > 0) visit(i - 1)
    if (x + 1 < w) visit(i + 1)
    if (y + 1 < h) visit(i + w)
  }

  function clearSearch() {
    dist.fill(UNREACHABLE)
    settled.fill(0)
    open.fill(0)
  }

  /** Dijkstra flood. Returns reused dist buffer. */
  function dijkstra(from, costs) {
    clearSearch()
    if (costs[from] === 0) return dist
    dist[from] = 0
    parent[from] = from
    for (let step = 0; step < cells; step++) {
      let bestI = -1
      let bestD = UNREACHABLE
      for (let i = 0; i < cells; i++) {
        if (settled[i] !== 0) continue
        const d = dist[i]
        if (d < bestD) {
          bestD = d
          bestI = i
        }
      }
      if (bestI < 0) break
      settled[bestI] = 1
      neighbors(bestI, n => {
        const enter = costs[n]
        if (enter === 0) return
        const nd = (bestD + enter) >>> 0
        if (nd < bestD) return // overflow
        if (nd < dist[n]) {
          dist[n] = nd
          parent[n] = bestI
        }
      })
    }
    return dist
  }

  /**
   * A* to a single goal. Same g-relax / first-parent rules; pick lowest f,
   * then lowest index. Early exit when goal is settled.
   */
  function astar(from, to, costs) {
    clearSearch()
    if (costs[from] === 0) return false
    const tx = to % w
    const ty = (to / w) | 0
    const heur = i => {
      const x = i % w
      const y = (i / w) | 0
      return Math.abs(x - tx) + Math.abs(y - ty)
    }
    dist[from] = 0
    parent[from] = from
    open[from] = 1
    for (let step = 0; step < cells; step++) {
      let bestI = -1
      let bestF = UNREACHABLE
      for (let i = 0; i < cells; i++) {
        if (open[i] === 0 || settled[i] !== 0) continue
        const g = dist[i]
        const f = (g + heur(i)) >>> 0
        if (f < bestF || (f === bestF && (bestI < 0 || i < bestI))) {
          bestF = f
          bestI = i
        }
      }
      if (bestI < 0) return false
      open[bestI] = 0
      settled[bestI] = 1
      if (bestI === to) return true
      const bestD = dist[bestI]
      neighbors(bestI, n => {
        const enter = costs[n]
        if (enter === 0) return
        const nd = (bestD + enter) >>> 0
        if (nd < bestD) return
        if (nd < dist[n]) {
          dist[n] = nd
          parent[n] = bestI
          open[n] = 1
        }
      })
    }
    return settled[to] !== 0
  }

  function rebuildPath(from, to) {
    if (dist[to] === UNREACHABLE) return []
    let len = 0
    let cur = to
    for (;;) {
      len++
      if (cur === from) break
      cur = parent[cur]
    }
    const out = new Array(len)
    cur = to
    for (let i = len - 1; i >= 0; i--) {
      out[i] = cur
      if (cur === from) break
      cur = parent[cur]
    }
    return out
  }

  return {
    width: w,
    height: h,
    cells,

    /** Shortest path cell indices including endpoints, or [] if unreachable. */
    path(from, to, costs) {
      const a = requireCell(from, cells, 'from')
      const b = requireCell(to, cells, 'to')
      const map = requireCosts(costs, cells)
      if (a === b) return map[a] === 0 ? [] : [a]
      if (!astar(a, b, map)) return []
      return rebuildPath(a, b)
    },

    /** Cell distances from `from`; 0xffffffff = unreachable. Reused buffer. */
    field(from, costs) {
      const a = requireCell(from, cells, 'from')
      const map = requireCosts(costs, cells)
      return dijkstra(a, map)
    },

    /** Reachable cell indices with distance <= maxCost (ascending). */
    range(from, maxCost, costs) {
      if (!Number.isInteger(maxCost) || maxCost < 0)
        throw new RangeError('Expected non-negative integer maxCost')
      const a = requireCell(from, cells, 'from')
      const map = requireCosts(costs, cells)
      dijkstra(a, map)
      const out = []
      for (let i = 0; i < cells; i++) {
        const d = dist[i]
        if (d !== UNREACHABLE && d <= maxCost) out.push(i)
      }
      return out
    },

    /** True when no cost-0 cell lies strictly between from and to. */
    los(from, to, costs) {
      const a = requireCell(from, cells, 'from')
      const b = requireCell(to, cells, 'to')
      const map = requireCosts(costs, cells)
      if (a === b) return true
      return lineClear(w, a, b, map)
    },
  }
}

export {UNREACHABLE}
