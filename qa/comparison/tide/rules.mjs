/** Deterministic 8×8 weighted Dijkstra. Cell index y*8+x. */

export function jsRules(terrain) {
  const map = new Uint8Array(64)
  map.set(terrain.subarray(0, 64))
  const out = new Uint8Array(129)
  const parent = new Uint8Array(64)
  const neighbors = new Uint8Array(4)
  const settled = new Uint8Array(64)

  return function solve(start, goal) {
    out.fill(0)
    out.fill(255, 0, 64)
    settled.fill(0)

    if (map[start] === 0) return out

    out[start] = 0
    parent[start] = start

    for (let step = 0; step < 64; step++) {
      let bestI = 64
      let bestD = 255
      for (let i = 0; i < 64; i++) {
        if (settled[i] !== 0) continue
        const d = out[i]
        if (d < bestD) {
          bestD = d
          bestI = i
        }
      }
      if (bestD === 255) break
      settled[bestI] = 1

      const x = bestI % 8
      const y = (bestI / 8) | 0
      neighbors[0] = y > 0 ? bestI - 8 : 64
      neighbors[1] = x < 7 ? bestI + 1 : 64
      neighbors[2] = y < 7 ? bestI + 8 : 64
      neighbors[3] = x > 0 ? bestI - 1 : 64
      for (let k = 0; k < 4; k++) {
        const n = neighbors[k]
        if (n === 64) continue
        const enter = map[n]
        if (enter === 0) continue
        const nd = bestD + enter
        if (nd >= 255) continue
        if (nd < out[n]) {
          out[n] = nd
          parent[n] = bestI
        }
      }
    }

    if (out[goal] === 255) return out

    let len = 0
    let cur = goal
    for (;;) {
      len++
      if (cur === start) break
      cur = parent[cur]
    }
    out[64] = len

    cur = goal
    let i = len
    while (i > 0) {
      i--
      out[65 + i] = cur
      if (cur === start) break
      cur = parent[cur]
    }

    return out
  }
}
