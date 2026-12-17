// Optional standalone mutable terrain id grid with neighbor masks, dirty chunks,
// and odd-r pointy hex projection. No imports.

const SQRT3 = Math.sqrt(3)

const SQUARE = Object.freeze([
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
])

const HEX_EVEN = Object.freeze([
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
])

const HEX_ODD = Object.freeze([
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
])

function requirePositiveInt(name, value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError('Expected positive integer ' + name)
  }
  return value
}

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('Expected finite ' + name)
  }
  return value
}

function axialRound(q, r) {
  const s = -q - r
  let rq = Math.round(q)
  let rr = Math.round(r)
  let rs = Math.round(s)
  const qd = Math.abs(rq - q)
  const rd = Math.abs(rr - r)
  const sd = Math.abs(rs - s)
  if (qd > rd && qd > sd) rq = -rr - rs
  else if (rd > sd) rr = -rq - rs
  return [rq, rr]
}

/** Odd-row pointy-top hex center in pixel space. */
export function hexCenter(col, row, size) {
  requireFinite('col', col)
  requireFinite('row', row)
  requireFinite('size', size)
  if (!(size > 0)) throw new RangeError('Expected positive size')
  const c = Math.trunc(col)
  const r = Math.trunc(row)
  return {
    x: size * SQRT3 * (c + 0.5 * (r & 1)),
    y: size * 1.5 * r,
  }
}

/** Pixel to odd-row pointy-top hex cell (handles negatives). */
export function hexCell(x, y, size) {
  requireFinite('x', x)
  requireFinite('y', y)
  requireFinite('size', size)
  if (!(size > 0)) throw new RangeError('Expected positive size')
  const q = ((SQRT3 / 3) * x - (1 / 3) * y) / size
  const r = ((2 / 3) * y) / size
  const [aq, ar] = axialRound(q, r)
  return {
    col: aq + (ar - (ar & 1)) / 2,
    row: ar,
  }
}

export function createTerrain(width, height, cells, {hex = false, chunkSize = 16} = {}) {
  const w = requirePositiveInt('width', width)
  const h = requirePositiveInt('height', height)
  const cs = requirePositiveInt('chunkSize', chunkSize)
  if (typeof hex !== 'boolean') throw new TypeError('Expected boolean hex')
  const n = w * h
  if (cells == null || typeof cells.length !== 'number') {
    throw new TypeError('Expected cells array')
  }
  if (cells.length !== n) throw new RangeError('Expected cells length ' + n)

  const ids = new Array(n)
  const original = new Array(n)
  for (let i = 0; i < n; i++) {
    ids[i] = cells[i]
    original[i] = cells[i]
  }

  const masks = new Uint8Array(n)
  const chunksX = Math.ceil(w / cs)
  const chunksY = Math.ceil(h / cs)
  const dirty = new Set()
  let revision = 0

  function inBounds(x, y) {
    return x >= 0 && y >= 0 && x < w && y < h
  }

  function requireXY(x, y) {
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) {
      throw new TypeError('Expected integer coordinates')
    }
    if (!inBounds(x, y)) throw new RangeError('Coordinates out of range')
    return y * w + x
  }

  function dirs(y) {
    if (!hex) return SQUARE
    return y & 1 ? HEX_ODD : HEX_EVEN
  }

  function computeMask(x, y) {
    const id = ids[y * w + x]
    const d = dirs(y)
    let m = 0
    for (let b = 0; b < d.length; b++) {
      const nx = x + d[b][0]
      const ny = y + d[b][1]
      if (inBounds(nx, ny) && ids[ny * w + nx] === id) m |= 1 << b
    }
    return m
  }

  function markChunk(x, y) {
    dirty.add(((y / cs) | 0) * chunksX + ((x / cs) | 0))
  }

  function refreshMask(x, y, out) {
    const i = y * w + x
    const next = computeMask(x, y)
    if (masks[i] !== next) {
      masks[i] = next
      markChunk(x, y)
    }
    if (out) out.add(i)
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) masks[y * w + x] = computeMask(x, y)
  }

  function applyAt(i, id, affected) {
    if (ids[i] === id) return false
    const x = i % w
    const y = (i / w) | 0
    ids[i] = id
    markChunk(x, y)
    refreshMask(x, y, affected)
    const d = dirs(y)
    for (let b = 0; b < d.length; b++) {
      const nx = x + d[b][0]
      const ny = y + d[b][1]
      if (inBounds(nx, ny)) refreshMask(nx, ny, affected)
    }
    return true
  }

  return {
    width: w,
    height: h,
    hex,
    chunkSize: cs,
    chunksX,
    chunksY,
    get revision() {
      return revision
    },
    get(x, y) {
      return ids[requireXY(x, y)]
    },
    mask(x, y) {
      return masks[requireXY(x, y)]
    },
    set(x, y, id) {
      const i = requireXY(x, y)
      const affected = new Set()
      if (!applyAt(i, id, affected)) return []
      revision++
      return [...affected].sort((a, b) => a - b)
    },
    takeDirty() {
      const out = [...dirty].sort((a, b) => a - b)
      dirty.clear()
      return out
    },
    changes() {
      const out = []
      for (let i = 0; i < n; i++) {
        if (ids[i] !== original[i]) out.push([i, ids[i]])
      }
      return out
    },
    restore(changes) {
      if (!Array.isArray(changes)) throw new TypeError('Expected changes array')
      const target = original.slice()
      for (let c = 0; c < changes.length; c++) {
        const entry = changes[c]
        if (!Array.isArray(entry) || entry.length < 2) {
          throw new TypeError('Expected [index, id] change')
        }
        const index = entry[0]
        if (!Number.isSafeInteger(index) || index < 0 || index >= n) {
          throw new RangeError('Change index out of range')
        }
        target[index] = entry[1]
      }
      const affected = new Set()
      for (let i = 0; i < n; i++) {
        if (ids[i] === target[i]) continue
        ids[i] = target[i]
        const x = i % w
        const y = (i / w) | 0
        markChunk(x, y)
        affected.add(i)
        const d = dirs(y)
        for (let b = 0; b < d.length; b++) {
          const nx = x + d[b][0]
          const ny = y + d[b][1]
          if (inBounds(nx, ny)) affected.add(ny * w + nx)
        }
      }
      if (!affected.size) return []
      for (const i of affected) {
        const x = i % w
        const y = (i / w) | 0
        const next = computeMask(x, y)
        if (masks[i] !== next) {
          masks[i] = next
          markChunk(x, y)
        }
      }
      revision++
      return [...affected].sort((a, b) => a - b)
    },
  }
}
