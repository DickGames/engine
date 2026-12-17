// Optional deterministic multiagent formation paths on a rectangular grid.
// Obstacle costs: Uint8Array — 0 blocked, 1–255 enter cost. Orthogonal moves + wait.
// Per-tick cell reservations; no shared cell and no head-on edge swap. Zero imports.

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

function packEdge(t, a, b) {
  return t+':'+a+':'+b
}

export function createFormation(width, height) {
  const w = requireSize(width, 'width')
  const h = requireSize(height, 'height')
  const cells = w * h
  let revision = 0

  function neighbors(i, visit) {
    const x = i % w
    const y = (i / w) | 0
    if (y > 0) visit(i - w)
    if (x > 0) visit(i - 1)
    if (x + 1 < w) visit(i + 1)
    if (y + 1 < h) visit(i + w)
  }

  function manhattan(a, b) {
    return Math.abs((a % w) - (b % w)) + Math.abs(((a / w) | 0) - ((b / w) | 0))
  }

  /**
   * Prioritized space-time A*. Agents planned in index order.
   * options: {signal?, maxTicks?, expectedRevision?}
   * Returns {revision, paths, unreachable, cancelled}.
   * paths[i] is cell-per-tick including start, or null if unreachable.
   */
  function plan(agents, costs, options = {}) {
    if (!Array.isArray(agents)) throw new TypeError('Expected agents array')
    const map = requireCosts(costs, cells)
    const signal = options.signal
    const expected = options.expectedRevision
    if (expected !== undefined && expected !== revision) {
      return {revision, paths: [], unreachable: [], cancelled: true}
    }
    const rev = revision
    const n = agents.length
    const maxTicks =
      options.maxTicks !== undefined
        ? requireSize(options.maxTicks, 'maxTicks')
        : cells * 2 + n * 4

    function stale() {
      return (signal && signal.aborted) || revision !== rev
    }

    if (stale()) return {revision: rev, paths: [], unreachable: [], cancelled: true}

    const starts = new Int32Array(n)
    const goals = new Int32Array(n)
    const seenStart = new Uint8Array(cells)
    const seenGoal = new Uint8Array(cells)
    for (let i = 0; i < n; i++) {
      const a = agents[i]
      if (!a || typeof a !== 'object') throw new TypeError('Expected agent {from,to}')
      starts[i] = requireCell(a.from, cells, 'from')
      goals[i] = requireCell(a.to, cells, 'to')
      if (seenStart[starts[i]]) throw new RangeError('Duplicate agent start')
      if (seenGoal[goals[i]]) throw new RangeError('Duplicate agent goal')
      seenStart[starts[i]] = 1
      seenGoal[goals[i]] = 1
    }

    const vertex = new Set()
    const edge = new Set()
    const lastVisit = new Map()

    function occupied(cell, t) {
      return vertex.has(t * cells + cell)
    }

    function reservePath(path) {
      const last = path.length - 1
      for (let t = 0; t < path.length; t++) {
        vertex.add(t * cells + path[t])
        lastVisit.set(path[t],Math.max(t,lastVisit.get(path[t])??-1))
        if (t < last) edge.add(packEdge(t, path[t], path[t + 1]))
      }
      const hold = path[last]
      lastVisit.set(hold,maxTicks)
      for (let t = path.length; t <= maxTicks; t++) vertex.add(t * cells + hold)
    }

    function search(from, to) {
      if (map[from] === 0 || map[to] === 0) return null
      // state key: t * cells + cell
      const gScore = new Map()
      const parent = new Map()
      const closed = new Set()
      const open = []
      const startKey = from
      gScore.set(startKey, 0)
      parent.set(startKey, -1)
      open.push(startKey)

      while (open.length) {
        if (stale()) return undefined
        let bestI = -1
        let bestKey = -1
        let bestF = 0x7fffffff
        let bestG = 0x7fffffff
        for (let i = 0; i < open.length; i++) {
          const k = open[i]
          if (closed.has(k)) continue
          const cell = k % cells
          const g = gScore.get(k)
          const f = g + manhattan(cell, to)
          if (
            f < bestF ||
            (f === bestF && (g < bestG || (g === bestG && (bestKey < 0 || k < bestKey))))
          ) {
            bestF = f
            bestG = g
            bestI = i
            bestKey = k
          }
        }
        if (bestI < 0) break
        open[bestI] = open[open.length - 1]
        open.pop()
        if (closed.has(bestKey)) continue
        closed.add(bestKey)
        const cell = bestKey % cells
        const t = (bestKey / cells) | 0
        const g = gScore.get(bestKey)
        if (cell === to && t > (lastVisit.get(to)??-1)) {
          const path = []
          let cur = bestKey
          while (cur >= 0) {
            path.push(cur % cells)
            cur = parent.get(cur)
          }
          path.reverse()
          return path
        }
        if (t >= maxTicks) continue

        const tryMove = (next, stepCost) => {
          const nt = t + 1
          if (occupied(next, nt)) return
          if (next !== cell && edge.has(packEdge(t, next, cell))) return
          const nk = nt * cells + next
          if (closed.has(nk)) return
          const ng = g + stepCost
          if (gScore.has(nk) && gScore.get(nk) <= ng) return
          gScore.set(nk, ng)
          parent.set(nk, bestKey)
          open.push(nk)
        }

        tryMove(cell, 1)
        neighbors(cell, ncell => {
          const enter = map[ncell]
          if (enter === 0) return
          tryMove(ncell, enter)
        })
      }
      return null
    }

    const paths = new Array(n)
    const unreachable = []
    for (let i = 0; i < n; i++) {
      if (stale()) return {revision: rev, paths: [], unreachable: [], cancelled: true}
      const path = search(starts[i], goals[i])
      if (path === undefined)
        return {revision: rev, paths: [], unreachable: [], cancelled: true}
      if (path == null) {
        paths[i] = null
        unreachable.push(i)
        continue
      }
      paths[i] = path
      reservePath(path)
    }

    // Unrouted actors remain at their starts. Withdraw routes that would
    // walk through them, including cascades. Never return a colliding plan.
    const stopped = new Set(unreachable.map(i=>starts[i]))
    let changed = true
    while(changed && stopped.size){
      changed=false
      for(let i=0;i<n;i++) if(paths[i]?.some(cell=>stopped.has(cell))){
        stopped.add(starts[i])
        paths[i]=null
        unreachable.push(i)
        changed=true
      }
    }
    unreachable.sort((a,b)=>a-b)
    return {revision: rev, paths, unreachable, cancelled: false}
  }

  return {
    width: w,
    height: h,
    cells,
    get revision() {
      return revision
    },
    /** Invalidate outstanding plans (map change or cancel). */
    cancel() {
      revision++
    },
    plan,
  }
}
