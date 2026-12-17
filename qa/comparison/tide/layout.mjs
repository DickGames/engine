/** Packed sprite commands. Triples [frameId, x, y] top-left. No per-frame alloc. */

export function jsLayout(board, path, list) {
  return function compose(t, mode, progress) {
    let n = 0
    const push = (f, x, y) => {
      const o = n * 3
      list[o] = f
      list[o + 1] = x
      list[o + 2] = y
      n++
    }

    if (mode === 3) {
      const period = 512
      const camX = cam1d(t, period, 200)
      const camY = cam1d(t + 192, period, 120)
      // Ground pass
      for (let sum = 0; sum <= 126; sum++) {
        for (let col = 0; col < 64; col++) {
          const row = sum - col
          if (row < 0 || row > 63) continue
          const cx = 480 + (col - row) * 54 - camX
          const cy = 320 + (col + row - 64) * 28 - camY
          const x = cx - 56
          const y = cy - 84
          if (x >= 960 || x + 112 <= 0 || y >= 640 || y + 128 <= 0) continue
          push((col ^ row) & 3, x, y)
        }
      }
      // Sparse props on top, frames 4..7
      for (let sum = 0; sum <= 126; sum++) {
        for (let col = 0; col < 64; col++) {
          const row = sum - col
          if (row < 0 || row > 63) continue
          if ((col * 17 + row * 29) % 7 !== 0) continue
          const cx = 480 + (col - row) * 54 - camX
          const cy = 320 + (col + row - 64) * 28 - camY
          const x = cx - 56
          const y = cy - 84
          if (x >= 960 || x + 112 <= 0 || y >= 640 || y + 128 <= 0) continue
          push(4 + ((col + row) & 3), x, y)
        }
      }
      return n
    }

    const cellCenter = (i) => {
      const col = i % 8
      const row = (i / 8) | 0
      return [480 + (col - row) * 54, 123 + (col + row) * 28]
    }

    for (let i = 0; i < 64; i++) {
      const [cx, cy] = cellCenter(i)
      push(board[i] & 3, cx - 56, cy - 84)
    }

    const len = path[64] | 0
    if (len > 0) {
      for (let k = 0; k < len; k++) {
        const i = path[65 + k] | 0
        const [cx, cy] = cellCenter(i)
        const frame = k === len - 1 ? 10 : 9
        push(frame, cx - 56, cy - 84)
      }
    }

    for (let sum = 0; sum <= 14; sum++) {
      for (let col = 0; col < 8; col++) {
        const row = sum - col
        if (row < 0 || row > 7) continue
        const i = row * 8 + col
        const obj = board[i] >> 2
        if (obj === 0) continue
        const [cx, cy] = cellCenter(i)
        push(obj, cx - 56, cy - 84)
      }
    }

    if (len > 0) {
      let cx
      let cy
      if (len === 1) {
        ;[cx, cy] = cellCenter(path[65] | 0)
      } else {
        const maxP = (len - 1) * 1000
        let p = progress | 0
        if (p < 0) p = 0
        if (p >= maxP) {
          ;[cx, cy] = cellCenter(path[65 + len - 1] | 0)
        } else {
          const seg = (p / 1000) | 0
          const frac = p - seg * 1000
          const [x0, y0] = cellCenter(path[65 + seg] | 0)
          const [x1, y1] = cellCenter(path[65 + seg + 1] | 0)
          cx = x0 + Math.trunc(((x1 - x0) * frac) / 1000)
          cy = y0 + Math.trunc(((y1 - y0) * frac) / 1000)
        }
      }
      const bob = triBob(t)
      push(8, cx - 56, cy - 84 - bob)
    }

    if (mode === 1 || mode === 2) {
      const count = mode === 1 ? 1000 : 5000
      for (let i = 0; i < count; i++) {
        const x = (i * 67 + t * 3) % 960
        const y = (i * 41 + t * 2) % 640
        push(16 + (i % 3), x, y)
      }
    }

    return n
  }
}

function triBob(t) {
  const c = Math.floor(t / 12) % 6
  return c <= 3 ? c : 6 - c
}

function cam1d(t, period, amp) {
  const p2 = period * 2
  let u = t % p2
  if (u < 0) u += p2
  const v = u <= period ? u : p2 - u
  const s = Math.trunc((Math.trunc((v * v) / period) * (3 * period - 2 * v)) / period)
  return Math.trunc((2 * amp * s) / period) - amp
}
